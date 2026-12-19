import { Agent, type AgentEvent, type AgentTool } from '@mariozechner/pi-agent-core';
import { StringEnum, Type } from '@mariozechner/pi-ai';
import { getAvailableActions, sanitizeTableForPlayer } from '../../src/shared/pokerEngine';
import type {
  AgentCoachSuggestion,
  AgentCoachTrigger,
  AgentCoachView,
  TableState,
} from '../../src/shared/types';
import { trimAgentContext } from '../agentPlayer/agentContext';
import {
  AgentDebugStore,
  type AgentTraceHandle,
} from '../agentPlayer/agentDebugStore';
import type { AgentRuntimeProvider } from '../agentPlayer/agentPlayer';
import {
  formatCards,
  formatHoleCardsKey,
  formatHandSummary,
  getPositionInfo,
  type AgentHandNote,
} from '../agentPlayer/agentPrompt';
import {
  validateAgentPokerAction,
  type AgentActionParams,
  type LogicalAgentAction,
} from '../agentPlayer/agentTools';
import {
  buildPlayerCoachPrompt,
  buildPlayerCoachSystemPrompt,
} from './playerCoachPrompt';

const SuggestActionSchema = Type.Object({
  action: StringEnum(
    ['fold', 'check', 'call', 'bet', 'raise', 'all_in'] as const,
    {
      description:
        '你建议玩家采取的动作：fold 弃牌 / check 过牌 / call 跟注 / bet 下注 / raise 加注 / all_in 全下。仅建议，不会自动执行。',
    },
  ),
  amount: Type.Optional(
    Type.Number({
      description:
        '仅 bet/raise 需要：行动后本街的累计下注总额（整数），不是本次新增筹码；必须落在当前合法范围内。',
    }),
  ),
});

export interface PlayerCoachAgentOptions {
  roomId: string;
  playerId: string;
  playerName: string;
  getState: () => TableState;
  runtimeProvider: AgentRuntimeProvider;
  onUpdate: (view: AgentCoachView | null) => void;
  onTextDelta: (requestId: string, delta: string) => void;
  /** Shared debug store; only active when AGENT_DEBUG=true. */
  debugStore?: AgentDebugStore | null;
  now?: () => number;
}

function summarizeCoachToolResult(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const contentValue = 'content' in result ? result.content : undefined;
  const detailsValue = 'details' in result ? result.details : undefined;
  let contentText: string | undefined;
  if (Array.isArray(contentValue)) {
    contentText = contentValue
      .map((block) => {
        if (
          block &&
          typeof block === 'object' &&
          'text' in block &&
          typeof block.text === 'string'
        ) {
          return block.text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return {
    content: contentText,
    details: detailsValue,
  };
}

function suggestionLabel(
  logical: LogicalAgentAction,
  amount: number | undefined,
  state: TableState,
  playerId: string,
): string {
  const available = getAvailableActions(state, playerId);
  if (logical === 'fold') return '弃牌';
  if (logical === 'check') return '过牌';
  if (logical === 'call') {
    const amt = available?.callAmount;
    return amt && amt > 0 ? `跟注 ${amt}` : '跟注';
  }
  if (logical === 'bet') return `下注 ${amount ?? ''}`.trim();
  if (logical === 'raise') return `加注至 ${amount ?? ''}`.trim();
  if (logical === 'all_in') {
    if (available?.canRaise) return `全下 ${available.maxRaiseTo}`;
    if (available?.canCall) return `跟注全下 ${available.callAmount}`;
    return '全下';
  }
  return '已建议';
}

function cloneView(view: AgentCoachView | null): AgentCoachView | null {
  return view ? JSON.parse(JSON.stringify(view)) : null;
}

/**
 * Per-player coach agent ("第二灵魂"): reads only the player's own sanitized
 * view, streams concise decision-analysis text (never raw thinking), and
 * returns a non-executing action suggestion via suggest_action.
 */
export class PlayerCoachAgent {
  readonly playerId: string;
  private readonly roomId: string;
  private readonly playerName: string;
  private readonly deps: PlayerCoachAgentOptions;
  private readonly systemPrompt: string;
  private readonly now: () => number;

  private agent: Agent | null = null;
  private unsubscribeAgent: (() => void) | null = null;
  private runtime: ReturnType<AgentRuntimeProvider> | null = null;

  private disposed = false;
  private running = false;
  private currentView: AgentCoachView | null = null;
  private activeRequestId: string | null = null;
  private activePromise: Promise<void> | null = null;
  private cancelled = false;
  private activeHandNumber: number | null = null;
  private lastAttemptTurnKey: string | null = null;

  private pendingEvents: string[] = [];
  private lastPromptHandNumber: number | null = null;
  private handNotes = new Map<number, AgentHandNote>();
  private handSummaries = new Map<number, string>();

  private pendingSuggestion: AgentCoachSuggestion | null = null;
  private currentText = '';
  private currentMessageSawText = false;
  private currentMessageSawThinking = false;
  private lastRunError: string | null = null;
  private runAssistantMessageCount = 0;
  private requestSeq = 0;
  private idleWaiters: Array<() => void> = [];
  private activeTrace: AgentTraceHandle | null = null;
  private activeRunTrigger: AgentCoachTrigger = 'turn';

  constructor(options: PlayerCoachAgentOptions) {
    this.deps = options;
    this.roomId = options.roomId;
    this.playerId = options.playerId;
    this.playerName = options.playerName;
    this.now = options.now ?? (() => Date.now());
    this.systemPrompt = buildPlayerCoachSystemPrompt(options.playerName);
  }

  getView(): AgentCoachView | null {
    return cloneView(this.currentView);
  }

  get isRunning(): boolean {
    return this.running;
  }

  getLastAttemptTurnKey(): string | null {
    return this.lastAttemptTurnKey;
  }

  pushEvent(text: string): void {
    if (this.disposed || !text) return;
    this.pendingEvents.push(text);
    if (this.pendingEvents.length > 400) {
      this.pendingEvents.splice(0, this.pendingEvents.length - 400);
    }
  }

  noteHandStart(
    handNumber: number,
    holeCardsKey: string,
    positionAbbr: string,
  ): void {
    if (this.handNotes.has(handNumber)) return;
    this.handNotes.set(handNumber, {
      handNumber,
      holeCardsKey,
      positionAbbr,
      actions: [],
    });
  }

  noteAction(handNumber: number, label: string): void {
    let note = this.handNotes.get(handNumber);
    if (!note) {
      note = { handNumber, holeCardsKey: '未知', positionAbbr: '-', actions: [] };
      this.handNotes.set(handNumber, note);
    }
    if (note.actions.length < 12) note.actions.push(label);
  }

  finalizeHand(
    handNumber: number,
    outcome: { resultText?: string; netChips?: number },
  ): void {
    let note = this.handNotes.get(handNumber);
    if (!note) {
      note = { handNumber, holeCardsKey: '未知', positionAbbr: '-', actions: [] };
      this.handNotes.set(handNumber, note);
    }
    note.resultText = outcome.resultText;
    note.netChips = outcome.netChips;
    this.handSummaries.set(handNumber, formatHandSummary(note));
  }

  startForTurn(turnKey: string): void {
    if (this.disposed || this.running) return;
    if (this.currentView && this.currentView.turnKey === turnKey) return;
    if (this.lastAttemptTurnKey === turnKey && this.currentView) return;
    void this.startRun('turn', turnKey);
  }

  requestManual(trigger: AgentCoachTrigger = 'manual'): boolean {
    if (this.disposed || this.running) return false;
    const state = this.deps.getState();
    if (!state.agentCoachMode) return false;
    if (state.currentTurnPlayerId !== this.playerId) return false;
    const turnKey = `${state.handNumber}:${this.playerId}:${state.currentHandActions.length}:${state.communityCards.length}`;
    void this.startRun(trigger, turnKey);
    return true;
  }

  clearView(): void {
    if (this.disposed) return;
    const had =
      this.currentView !== null ||
      Boolean(this.activePromise) ||
      this.running;
    if (!had) return;
    this.cancelled = true;
    this.activeRequestId = null;
    try {
      this.agent?.abort();
    } catch {
      // Ignore abort errors
    }
    this.currentView = null;
    this.pendingSuggestion = null;
    this.currentText = '';
    this.lastRunError = null;
    this.activeTrace?.abort('回合已结束或视图被清除');
    this.activeTrace = null;
    this.deps.onUpdate(null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelled = true;
    this.activeRequestId = null;
    try {
      this.agent?.abort();
    } catch {
      // Ignore abort errors
    }
    this.unsubscribeAgent?.();
    this.unsubscribeAgent = null;
    this.agent = null;
    this.activeTrace?.abort('灵魂搭档已销毁');
    this.activeTrace = null;
    this.pendingEvents = [];
    this.running = false;
    this.currentView = null;
    this.resolveIdleWaiters();
  }

  waitForIdle(): Promise<void> {
    if (!this.activePromise) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.idleWaiters.push(resolve);
    return promise;
  }

  private resolveIdleWaiters(): void {
    if (this.activePromise) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private ensureAgent(): string | null {
    if (this.agent) return null;
    const runtime = this.deps.runtimeProvider();
    this.runtime = runtime;
    if (!runtime.ok) return runtime.error;

    const suggestTool: AgentTool<typeof SuggestActionSchema> = {
      name: 'suggest_action',
      label: '建议动作',
      description:
        '给出你建议玩家本手采取的动作（仅记录建议，不会执行；最终由玩家自己决定）。动作必须符合当前合法动作与金额范围。提交后不会立刻结束本轮，请继续输出你的最终自然语言回复收尾。',
      parameters: SuggestActionSchema,
      execute: async (_toolCallId, params) => {
        if (this.cancelled || !this.activeRequestId) {
          throw new Error('本次分析已结束，请重新请求');
        }
        if (this.pendingSuggestion) {
          throw new Error('建议已经记录，请直接输出最终回复结束本轮');
        }
        const state = this.deps.getState();
        if (!state.agentCoachMode) {
          throw new Error('灵魂搭档模式已关闭');
        }
        if (state.currentTurnPlayerId !== this.playerId) {
          throw new Error('当前不是该玩家的行动回合');
        }
        const normalized: AgentActionParams = {
          action: params.action as LogicalAgentAction,
          amount: params.amount,
        };
        const validated = validateAgentPokerAction(
          state,
          this.playerId,
          normalized,
          { activationHandNumber: this.activeHandNumber ?? undefined },
        );
        if (!validated.ok) {
          throw new Error(validated.error);
        }
        const label = suggestionLabel(
          validated.logicalAction,
          validated.action.amount,
          state,
          this.playerId,
        );
        const suggestion: AgentCoachSuggestion = {
          action: validated.logicalAction,
          label,
          ...(typeof validated.action.amount === 'number'
            ? { amount: validated.action.amount }
            : {}),
        };
        this.pendingSuggestion = suggestion;
        return {
          content: [
            {
              type: 'text',
              text: `已记录建议：${label}（不会自动执行，最终由玩家决定；请继续输出最终回复收尾）`,
            },
          ],
          details: suggestion,
        };
      },
    };

    const agent = new Agent({
      initialState: {
        systemPrompt: this.systemPrompt,
        model: runtime.model,
        thinkingLevel: runtime.thinkingLevel,
        tools: [suggestTool],
      },
      transformContext: async (messages) => {
        const trimmed = trimAgentContext(messages, {
          contextHands: runtime.config.contextHands,
          summaryForHand: (handNumber) => this.handSummaries.get(handNumber),
          now: this.now,
        });
        this.activeTrace?.setLlmContext(trimmed);
        return trimmed;
      },
      getApiKey: () => (this.runtime?.ok ? this.runtime.apiKey : undefined),
      toolExecution: 'sequential',
      maxRetryDelayMs: 30_000,
    });
    this.agent = agent;
    this.unsubscribeAgent = agent.subscribe(async (event) => {
      this.onAgentEvent(event);
    });
    return null;
  }

  private onAgentEvent(event: AgentEvent): void {
    const trace = this.activeTrace;
    if (event.type === 'message_start') {
      if (event.message.role === 'assistant') {
        this.currentMessageSawText = false;
        this.currentMessageSawThinking = false;
      }
      return;
    }
    if (event.type === 'message_update') {
      const ae = event.assistantMessageEvent;
      if (ae.type === 'thinking_delta') {
        this.currentMessageSawThinking = true;
        // Debug-only: public player view never receives raw thinking.
        trace?.stream('thinking', ae.delta);
      } else if (ae.type === 'text_delta') {
        this.currentMessageSawText = true;
        trace?.stream('text', ae.delta);
        this.appendText(ae.delta);
      }
      // Deliberately ignore thinking deltas in the public UI.
      return;
    }
    if (event.type === 'message_end') {
      if (event.message.role !== 'assistant') return;
      if (!this.currentMessageSawText) {
        const fullText = event.message.content
          .filter((b) => b.type === 'text')
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('');
        if (fullText) {
          trace?.stream('text', fullText);
          this.appendText(fullText);
        }
      }
      if (!this.currentMessageSawThinking) {
        const thinking = event.message.content
          .filter((b) => b.type === 'thinking')
          .map((b) => (b.type === 'thinking' ? b.thinking : ''))
          .join('');
        if (thinking) trace?.stream('thinking', thinking);
      }
      const usage = event.message.usage as
        | {
            input?: number;
            output?: number;
            cacheRead?: number;
            cost?: { total?: number };
          }
        | undefined;
      if (usage) {
        trace?.addUsage({
          input: usage.input ?? 0,
          output: usage.output ?? 0,
          cacheRead: usage.cacheRead ?? 0,
          costUsd: usage.cost?.total ?? 0,
        });
      }
      if (
        event.message.stopReason === 'error' ||
        event.message.stopReason === 'aborted'
      ) {
        this.lastRunError =
          event.message.errorMessage ||
          (event.message.stopReason === 'aborted'
            ? '请求被中止'
            : '模型调用失败');
      }
      this.runAssistantMessageCount += 1;
      if (this.runAssistantMessageCount > 6 && !this.lastRunError) {
        this.lastRunError = '分析轮次过多，已中止';
        try {
          this.agent?.abort();
        } catch {
          // Ignore
        }
      }
      return;
    }
    if (event.type === 'tool_execution_start') {
      trace?.push('tool_call', {
        toolCallId: event.toolCallId,
        name: event.toolName,
        args: event.args,
      });
      return;
    }
    if (event.type === 'tool_execution_end') {
      trace?.push('tool_result', {
        toolCallId: event.toolCallId,
        name: event.toolName,
        isError: event.isError,
        result: summarizeCoachToolResult(event.result),
      });
      return;
    }
    if (event.type === 'agent_end') {
      if (this.agent?.state.errorMessage && !this.lastRunError) {
        this.lastRunError = this.agent.state.errorMessage;
      }
    }
  }

  private appendText(delta: string): void {
    if (this.cancelled || !this.activeRequestId || !delta) return;
    this.currentText += delta;
    if (this.currentView) {
      this.currentView.text = this.currentText;
    }
    this.deps.onTextDelta(this.activeRequestId, delta);
  }

  private beginTrace(
    trigger: AgentCoachTrigger,
    state: TableState,
    prompt: string,
  ): AgentTraceHandle | null {
    const store: AgentDebugStore | null | undefined = this.deps.debugStore;
    if (!store) return null;
    const view = sanitizeTableForPlayer(state, this.playerId);
    const own = view.players.find((p) => p.id === this.playerId);
    const holeCards =
      own?.holeCards && own.holeCards.length === 2
        ? formatCards(own.holeCards)
        : undefined;
    return store.beginTrace({
      botId: this.playerId,
      botName: own?.name ?? this.playerName,
      kind: 'playerCoach',
      trigger: trigger === 'manual' ? 'manual' : trigger,
      handNumber: state.handNumber,
      street: state.phase,
      systemPrompt: this.systemPrompt,
      observation: prompt,
      holeCards,
    });
  }

  private consumePendingEvents(): string[] {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    return events;
  }

  private buildPromptForCurrentState(
    trigger: AgentCoachTrigger,
  ): { prompt: string; handNumber: number; street: TableState['phase'] } | null {
    const state = this.deps.getState();
    if (
      !state.agentCoachMode ||
      state.currentTurnPlayerId !== this.playerId ||
      state.phase === 'waiting' ||
      state.phase === 'showdown' ||
      state.allInRunout
    ) {
      return null;
    }
    const view = sanitizeTableForPlayer(state, this.playerId);
    const own = view.players.find((p) => p.id === this.playerId);
    if (!own || !own.holeCards || own.holeCards.length !== 2) return null;
    if (!this.handNotes.has(state.handNumber)) {
      this.noteHandStart(
        state.handNumber,
        formatHoleCardsKey(own.holeCards),
        getPositionInfo(view, this.playerId).abbr,
      );
    }
    const includeMarker =
      state.handNumber > 0 && this.lastPromptHandNumber !== state.handNumber;
    const events = this.consumePendingEvents();
    const prompt = buildPlayerCoachPrompt({
      view,
      playerId: this.playerId,
      events,
      includeHandMarker: includeMarker,
      trigger: trigger === 'retry' ? 'retry' : 'turn',
    });
    if (state.handNumber > 0) this.lastPromptHandNumber = state.handNumber;
    return { prompt, handNumber: state.handNumber, street: state.phase };
  }

  private async startRun(
    trigger: AgentCoachTrigger,
    turnKey: string,
  ): Promise<void> {
    if (this.disposed || this.running) return;
    const state = this.deps.getState();
    if (
      !state.agentCoachMode ||
      state.currentTurnPlayerId !== this.playerId ||
      state.phase === 'waiting' ||
      state.phase === 'showdown' ||
      state.allInRunout
    ) {
      return;
    }
    const built = this.buildPromptForCurrentState(trigger);
    if (!built) return;

    this.activeRunTrigger = trigger;
    this.activeTrace = this.beginTrace(trigger, state, built.prompt);

    this.running = true;
    this.cancelled = false;
    this.activeRequestId = `pc_${this.now().toString(36)}_${++this.requestSeq}`;
    this.activeHandNumber = state.handNumber;
    this.lastAttemptTurnKey = turnKey;
    this.pendingSuggestion = null;
    this.currentText = '';
    this.currentMessageSawText = false;
    this.lastRunError = null;
    this.runAssistantMessageCount = 0;

    const requestId = this.activeRequestId;
    const view: AgentCoachView = {
      requestId,
      status: 'thinking',
      trigger,
      handNumber: built.handNumber,
      street: built.street,
      turnKey,
      startedAt: this.now(),
      text: '',
      suggestion: null,
      error: null,
    };
    this.currentView = view;
    this.deps.onUpdate(cloneView(view));

    const promise = (async () => {
      try {
        const runtimeError = this.ensureAgent();
        if (runtimeError) {
          this.finishError(requestId, runtimeError);
          return;
        }
        const first = await this.runPrompt(built.prompt);
        if (
          this.cancelled ||
          this.disposed ||
          this.activeRequestId !== requestId
        ) {
          return;
        }
        if (first.error) {
          this.finishError(requestId, first.error);
          return;
        }
        if (this.pendingSuggestion) {
          this.finishDone(requestId);
          return;
        }

        const second = await this.runPrompt(
          '请先用 1~4 句简短中文给出决策解析，然后必须调用 suggest_action 工具给出你建议的动作与金额。',
        );
        if (
          this.cancelled ||
          this.disposed ||
          this.activeRequestId !== requestId
        ) {
          return;
        }
        if (second.error) {
          this.finishError(requestId, second.error);
          return;
        }
        if (this.pendingSuggestion) {
          this.finishDone(requestId);
          return;
        }
        this.finishError(requestId, '未调用 suggest_action 给出建议，请重试');
      } catch (err) {
        if (
          !this.cancelled &&
          !this.disposed &&
          this.activeRequestId === requestId
        ) {
          this.finishError(
            requestId,
            err instanceof Error ? err.message : String(err),
          );
        }
      } finally {
        if (this.activeTrace) {
          this.activeTrace.abort('分析结束');
          this.activeTrace = null;
        }
        this.running = false;
        this.activePromise = null;
        this.activeHandNumber = null;
        this.resolveIdleWaiters();
      }
    })();
    this.activePromise = promise;
    await promise;
  }

  private async runPrompt(text: string): Promise<{ error?: string }> {
    if (!this.agent) return { error: 'Agent 未初始化' };
    this.lastRunError = null;
    this.currentMessageSawText = false;
    this.currentMessageSawThinking = false;
    const promptState = this.deps.getState();
    this.activeTrace?.push('prompt', {
      trigger: this.activeRunTrigger,
      text: text.slice(0, 4000),
      botName: this.playerName,
      handNumber: promptState.handNumber,
      street: promptState.phase,
      playerCoach: true,
    });
    const promptPromise = this.agent.prompt(text);
    let timer: NodeJS.Timeout | null = null;
    let timedOut = false;
    try {
      const timeoutMs = 120_000;
      const raced = Promise.withResolvers<'done' | 'timeout'>();
      let settled = false;
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        timedOut = true;
        try {
          this.agent?.abort();
        } catch {
          // Ignore
        }
        raced.resolve('timeout');
      }, timeoutMs);
      timer.unref?.();
      promptPromise.then(
        () => {
          if (settled) return;
          settled = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          raced.resolve('done');
        },
        () => {
          if (settled) return;
          settled = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          raced.resolve('done');
        },
      );
      await raced.promise;
      try {
        await promptPromise;
      } catch {
        // Handled via events
      }
    } catch (err) {
      this.lastRunError = err instanceof Error ? err.message : String(err);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (timedOut) return { error: '分析超时，请重试' };
    if (this.lastRunError) return { error: this.lastRunError };
    if (this.agent?.state.errorMessage) {
      return { error: this.agent.state.errorMessage };
    }
    return {};
  }

  private finishDone(requestId: string): void {
    if (!this.currentView || this.currentView.requestId !== requestId) return;
    const suggestion = this.pendingSuggestion;
    if (!suggestion) return;
    let analysis = this.currentText.trim();
    if (!analysis) analysis = `建议${suggestion.label}。`;
    this.currentView = {
      ...this.currentView,
      status: 'done',
      endedAt: this.now(),
      text: analysis,
      suggestion,
      error: null,
    };
    this.activeTrace?.push('action', {
      label: suggestion.label,
      suggestion,
      playerCoach: true,
    });
    this.activeTrace?.finish({
      finalLabel: suggestion.label,
      finalText: analysis,
    });
    this.activeTrace = null;
    this.activeRequestId = null;
    this.deps.onUpdate(cloneView(this.currentView));
  }

  private finishError(requestId: string, message: string): void {
    if (!this.currentView || this.currentView.requestId !== requestId) return;
    this.currentView = {
      ...this.currentView,
      status: 'error',
      endedAt: this.now(),
      text: this.currentText.trim(),
      suggestion: null,
      error: message,
    };
    this.activeTrace?.push('error', { message });
    this.activeTrace?.finish({ error: message });
    this.activeTrace = null;
    this.activeRequestId = null;
    this.deps.onUpdate(cloneView(this.currentView));
  }
}
