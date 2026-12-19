import {
  Agent,
  type AgentEvent,
  type AgentMessage,
} from '@mariozechner/pi-agent-core';
import type { AssistantMessage, Model, Usage } from '@mariozechner/pi-ai';
import { sanitizeChatText } from '../../src/shared/chatUtils';
import { sanitizeTableForPlayer } from '../../src/shared/pokerEngine';
import type {
  AgentStatus,
  AgentTrigger,
  ChatMessage,
  ClientTableView,
  PlayerAction,
  TableState,
} from '../../src/shared/types';
import {
  type AgentBotConfig,
  type FailedAgentRuntime,
  type ResolvedAgentRuntime,
} from './agentConfig';
import { trimAgentContext } from './agentContext';
import { AgentDebugStore, type AgentTraceHandle } from './agentDebugStore';
import {
  buildAgentPrompt,
  buildSystemPrompt,
  buildTurnReminderPrompt,
  chatMentionsHoleCards,
  formatCards,
  formatHoleCardsKey,
  formatHandSummary,
  getPositionInfo,
  type AgentHandNote,
} from './agentPrompt';
import {
  createAgentTools,
  createChatLimiter,
  validateAgentPokerAction,
  type AgentActionParams,
  type ChatLimiter,
  type LogicalAgentAction,
} from './agentTools';

export type AgentRuntimeResult = ResolvedAgentRuntime | FailedAgentRuntime;
export type AgentRuntimeProvider = () => AgentRuntimeResult;

export interface AgentPlayerOptions {
  roomId: string;
  botId: string;
  botName: string;
  getState: () => TableState;
  runtimeProvider: AgentRuntimeProvider;
  debugStore?: AgentDebugStore | null;
  applyAction: (
    botId: string,
    action: PlayerAction,
  ) => { ok: boolean; error?: string; label?: string };
  sendChat: (botId: string, text: string) => ChatMessage;
  onStatusChange?: () => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  reactionCooldownMs?: number;
  reactionStaleMs?: number;
  chatMinIntervalMs?: number;
  chatMaxPerActivation?: number;
  maxNoActionReminders?: number;
  maxAssistantMessagesPerPrompt?: number;
}

interface TurnTask {
  kind: 'turn';
  trigger: 'turn' | 'retry';
  turnKey: string;
  enqueuedAt: number;
}

interface ReactionTask {
  kind: 'reaction';
  trigger: 'mention' | 'nudge' | 'showdown';
  detail?: string;
  enqueuedAt: number;
  valid?: () => boolean;
}

type QueuedTask = TurnTask | ReactionTask;

export function computeAgentTurnKey(state: TableState, botId: string): string {
  return [
    state.handNumber,
    state.currentTurnPlayerId ?? 'none',
    state.currentHandActions.length,
    state.communityCards.length,
    botId,
  ].join(':');
}

function summarizeToolResult(result: unknown): unknown {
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
    content: contentText ? contentText.slice(0, 1000) : undefined,
    details: detailsValue,
  };
}

function actionLabel(
  logical: LogicalAgentAction,
  action: PlayerAction,
): string {
  if (logical === 'fold') return '弃牌';
  if (logical === 'check') return '让牌';
  if (logical === 'all_in') return '全下';
  if (action.type === 'raise' && typeof action.amount === 'number') {
    return logical === 'bet'
      ? `下注 ${action.amount}`
      : `加注至 ${action.amount}`;
  }
  if (logical === 'call') return '跟注';
  return '已行动';
}

export class AgentPlayer {
  readonly roomId: string;
  readonly botId: string;
  private readonly botName: string;
  private readonly deps: AgentPlayerOptions;
  private readonly systemPrompt: string;
  private readonly now: () => number;
  private readonly reactionCooldownMs: number;
  private readonly reactionStaleMs: number;
  private readonly maxNoActionReminders: number;
  private readonly maxAssistantMessagesPerPrompt: number;
  private readonly chatLimiter: ChatLimiter;

  private runtime: AgentRuntimeResult;
  private config: AgentBotConfig;
  private agent: Agent | null = null;
  private unsubscribeAgent: (() => void) | null = null;
  private carryOverMessages: AgentMessage[] = [];

  private disposed = false;
  private error: string | null = null;

  private queue: QueuedTask[] = [];
  private running = false;
  private currentTask: QueuedTask | null = null;
  private queuedTurnKey: string | null = null;
  private lastCompletedTurnKey: string | null = null;
  private lastReactionActivationAt = 0;

  private lastPromptHandNumber: number | null = null;
  private pendingEvents: Array<{ handNumber: number; text: string }> = [];
  private handNotes = new Map<number, AgentHandNote>();
  private handSummaries = new Map<number, string>();

  private activationKind: 'turn' | 'reaction' | null = null;
  private activationHandNumber: number | null = null;
  private actionSubmitted = false;
  private finalAction: PlayerAction | undefined;
  private activeTrace: AgentTraceHandle | null = null;
  private lastRunError: string | null = null;
  private runAssistantMessageCount = 0;
  private currentMessageSawText = false;
  private currentMessageSawThinking = false;
  private lastAssistantText = '';

  private idleWaiters: Array<() => void> = [];

  constructor(options: AgentPlayerOptions) {
    this.deps = options;
    this.roomId = options.roomId;
    this.botId = options.botId;
    this.botName = options.botName;
    this.now = options.now ?? (() => Date.now());
    this.reactionCooldownMs = options.reactionCooldownMs ?? 4000;
    this.reactionStaleMs = options.reactionStaleMs ?? 10_000;
    this.maxNoActionReminders = options.maxNoActionReminders ?? 3;
    this.maxAssistantMessagesPerPrompt =
      options.maxAssistantMessagesPerPrompt ?? 100;
    this.systemPrompt = buildSystemPrompt(options.botName);
    this.runtime = options.runtimeProvider();
    this.config = this.runtime.config;
    this.chatLimiter = createChatLimiter({
      maxPerActivation:
        options.chatMaxPerActivation ?? Number.POSITIVE_INFINITY,
      minIntervalMs: options.chatMinIntervalMs ?? 0,
      now: this.now,
      sleep: options.sleep,
    });
  }

  get isErrorState(): boolean {
    return this.error !== null;
  }

  getConfig(): AgentBotConfig {
    return this.config;
  }

  getSummaryForHand(handNumber: number): string | undefined {
    return this.handSummaries.get(handNumber);
  }

  pushEvent(handNumber: number, text: string): void {
    if (this.disposed || !text) return;
    this.pendingEvents.push({ handNumber, text });
    if (this.pendingEvents.length > 400) {
      this.pendingEvents.splice(0, this.pendingEvents.length - 400);
    }
  }

  noteHandStart(
    handNumber: number,
    holeCardsKey: string,
    positionAbbr: string,
  ): void {
    const existing = this.handNotes.get(handNumber);
    if (existing) {
      if (!existing.holeCardsKey || existing.holeCardsKey === '未知') {
        existing.holeCardsKey = holeCardsKey;
      }
      if (!existing.positionAbbr || existing.positionAbbr === '-') {
        existing.positionAbbr = positionAbbr;
      }
      return;
    }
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
      note = {
        handNumber,
        holeCardsKey: '未知',
        positionAbbr: '-',
        actions: [],
      };
      this.handNotes.set(handNumber, note);
    }
    if (note.actions.length < 12) {
      note.actions.push(label);
    }
  }

  finalizeHand(
    handNumber: number,
    outcome: { resultText?: string; netChips?: number },
  ): void {
    let note = this.handNotes.get(handNumber);
    if (!note) {
      note = {
        handNumber,
        holeCardsKey: '未知',
        positionAbbr: '-',
        actions: [],
      };
      this.handNotes.set(handNumber, note);
    }
    note.resultText = outcome.resultText;
    note.netChips = outcome.netChips;
    this.handSummaries.set(handNumber, formatHandSummary(note));
  }

  onTurn(turnKey: string): void {
    if (this.disposed || this.error) return;
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player || !player.isAgent) return;
    if (state.currentTurnPlayerId !== this.botId) return;
    if (player.agentStatus === 'error') return;
    if (this.lastCompletedTurnKey === turnKey) return;
    if (this.queuedTurnKey === turnKey) return;
    if (this.currentTask?.kind === 'turn' && this.currentTask.turnKey === turnKey) {
      return;
    }
    // Turn work preempts queued small talk.
    this.queue = this.queue.filter((task) => task.kind !== 'reaction');
    const task: TurnTask = {
      kind: 'turn',
      trigger: 'turn',
      turnKey,
      enqueuedAt: this.now(),
    };
    this.queuedTurnKey = turnKey;
    this.queue.push(task);
    this.setPlayerStatus('thinking', null);
    void this.pump();
  }

  enqueueReaction(
    trigger: ReactionTask['trigger'],
    detail: string | undefined,
    options: { valid?: () => boolean; handNumber?: number } = {},
  ): void {
    if (this.disposed || this.error) return;
    if (
      this.queue.some((task) => task.kind === 'turn') ||
      (this.currentTask?.kind === 'turn' && !this.actionSubmitted)
    ) {
      return;
    }
    const now = this.now();
    if (
      this.lastReactionActivationAt > 0 &&
      now - this.lastReactionActivationAt < this.reactionCooldownMs
    ) {
      return;
    }
    const valid = options.valid;
    this.queue.push({
      kind: 'reaction',
      trigger,
      detail,
      enqueuedAt: now,
      valid,
    });
    void this.pump();
  }

  retry(): { ok: boolean; error?: string } {
    if (this.disposed) return { ok: false, error: 'Agent 已销毁' };
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player || !player.isAgent) {
      return { ok: false, error: '该座位不是 Agent 牌手' };
    }
    if (!this.error && player.agentStatus !== 'error') {
      return { ok: false, error: '该 Agent 当前没有需要重试的错误' };
    }
    if (state.currentTurnPlayerId !== this.botId) {
      return { ok: false, error: '当前不是该 Agent 的行动回合' };
    }

    const runtime = this.deps.runtimeProvider();
    this.runtime = runtime;
    this.config = runtime.config;
    if (!runtime.ok) {
      this.setBlockingError(runtime.error);
      return { ok: false, error: runtime.error };
    }
    if (this.agent) {
      this.applyRuntimeToAgent(runtime);
    }
    this.error = null;
    this.queue = [];
    this.queuedTurnKey = null;
    this.lastCompletedTurnKey = null;
    const turnKey = computeAgentTurnKey(state, this.botId);
    const task: TurnTask = {
      kind: 'turn',
      trigger: 'retry',
      turnKey,
      enqueuedAt: this.now(),
    };
    this.queuedTurnKey = turnKey;
    this.queue.push(task);
    this.setPlayerStatus('thinking', null);
    void this.pump();
    return { ok: true };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue = [];
    this.queuedTurnKey = null;
    this.currentTask = null;
    this.pendingEvents = [];
    this.chatLimiter.reset();
    try {
      this.agent?.abort();
    } catch {
      // Ignore abort failures
    }
    this.unsubscribeAgent?.();
    this.unsubscribeAgent = null;
    this.agent = null;
    this.activeTrace?.abort('Agent 已销毁');
    this.activeTrace = null;
    this.resolveIdleWaiters();
  }

  waitForIdle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.idleWaiters.push(resolve);
    return promise;
  }

  private resolveIdleWaiters(): void {
    if (this.running || this.queue.length > 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private setPlayerStatus(
    status: AgentStatus,
    errorMessage: string | null,
  ): void {
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player) return;
    const changed =
      player.agentStatus !== status ||
      (player.agentError ?? null) !== errorMessage;
    player.agentStatus = status;
    player.agentError = errorMessage;
    if (changed) {
      this.deps.onStatusChange?.();
    }
  }

  private applyRuntimeToAgent(runtime: ResolvedAgentRuntime): void {
    if (!this.agent) return;
    this.agent.state.model = runtime.model as Model<any>;
    this.agent.state.thinkingLevel = runtime.thinkingLevel;
  }

  private ensureAgent(): string | null {
    if (this.agent) return null;
    const runtime = this.deps.runtimeProvider();
    this.runtime = runtime;
    this.config = runtime.config;
    if (!runtime.ok) return runtime.error;
    const tools = createAgentTools({
      submitAction: (params) => this.handleSubmitAction(params),
      sendChat: (text, signal) => this.handleSendChat(text, signal),
    });
    const restoredMessages = this.carryOverMessages;
    this.carryOverMessages = [];
    const agent = new Agent({
      initialState: {
        systemPrompt: this.systemPrompt,
        model: runtime.model,
        thinkingLevel: runtime.thinkingLevel,
        tools,
        ...(restoredMessages.length > 0 ? { messages: restoredMessages } : {}),
      },
      transformContext: async (messages) => {
        const trimmed = trimAgentContext(messages, {
          contextHands: this.config.contextHands,
          summaryForHand: (handNumber) => this.getSummaryForHand(handNumber),
          now: this.now,
        });
        this.activeTrace?.setLlmContext(trimmed);
        return trimmed;
      },
      getApiKey: () => {
        return this.runtime.ok ? this.runtime.apiKey : undefined;
      },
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
      const assistantEvent = event.assistantMessageEvent;
      if (assistantEvent.type === 'thinking_delta') {
        this.currentMessageSawThinking = true;
        trace?.stream('thinking', assistantEvent.delta);
      } else if (assistantEvent.type === 'text_delta') {
        this.currentMessageSawText = true;
        trace?.stream('text', assistantEvent.delta);
      }
      return;
    }
    if (event.type === 'message_end') {
      if (event.message.role !== 'assistant') return;
      const message = event.message as AssistantMessage;
      const fullText = message.content
        .filter((block) => block.type === 'text')
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      if (fullText) this.lastAssistantText = fullText;
      if (!this.currentMessageSawText && fullText) {
        trace?.stream('text', fullText);
      }
      if (!this.currentMessageSawThinking) {
        const thinking = message.content
          .filter((block) => block.type === 'thinking')
          .map((block) => (block.type === 'thinking' ? block.thinking : ''))
          .join('');
        if (thinking) trace?.stream('thinking', thinking);
      }
      if (message.usage) {
        const usage: Usage = message.usage;
        trace?.addUsage({
          input: usage.input ?? 0,
          output: usage.output ?? 0,
          cacheRead: usage.cacheRead ?? 0,
          costUsd: usage.cost?.total ?? 0,
        });
      }
      if (message.stopReason === 'error' || message.stopReason === 'aborted') {
        this.lastRunError =
          message.errorMessage ||
          (message.stopReason === 'aborted' ? '请求被中止' : '模型调用失败');
      }
      this.runAssistantMessageCount += 1;
      if (
        this.runAssistantMessageCount > this.maxAssistantMessagesPerPrompt &&
        !this.lastRunError
      ) {
        this.lastRunError = '单次激活的模型调用轮次过多，已中止';
        try {
          this.agent?.abort();
        } catch {
          // Ignore abort failures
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
        result: summarizeToolResult(event.result),
      });
      return;
    }
    if (event.type === 'agent_end') {
      if (this.agent?.state.errorMessage && !this.lastRunError) {
        this.lastRunError = this.agent.state.errorMessage;
      }
      return;
    }
    if (event.type === 'turn_end') {
      if (
        event.message.role === 'assistant' &&
        event.message.errorMessage &&
        !this.lastRunError
      ) {
        this.lastRunError = event.message.errorMessage;
      }
    }
  }

  private async pump(): Promise<void> {
    if (this.running || this.disposed) return;
    let task: QueuedTask | undefined;
    const turnIndex = this.queue.findIndex((item) => item.kind === 'turn');
    if (turnIndex >= 0) {
      task = this.queue.splice(turnIndex, 1)[0];
    } else {
      while (this.queue.length > 0) {
        const candidate = this.queue.shift()!;
        if (candidate.kind !== 'reaction') continue;
        const now = this.now();
        if (now - candidate.enqueuedAt > this.reactionStaleMs) continue;
        if (candidate.valid && !candidate.valid()) continue;
        if (
          this.lastReactionActivationAt > 0 &&
          now - this.lastReactionActivationAt < this.reactionCooldownMs
        ) {
          continue;
        }
        task = candidate;
        break;
      }
    }
    if (!task) {
      this.resolveIdleWaiters();
      return;
    }
    this.running = true;
    this.currentTask = task;
    if (task.kind === 'turn') {
      this.queuedTurnKey = null;
    } else {
      this.lastReactionActivationAt = this.now();
    }
    try {
      if (task.kind === 'turn') {
        await this.executeTurn(task);
      } else {
        await this.executeReaction(task);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (task.kind === 'turn') {
        this.setBlockingError(message);
      } else {
        this.activeTrace?.push('error', { message });
        this.activeTrace?.finish({ error: message });
        this.activeTrace = null;
        this.resetReactionStatus();
      }
    } finally {
      this.running = false;
      this.currentTask = null;
      this.activationKind = null;
      if (!this.disposed && this.queue.length > 0) {
        void this.pump();
      } else {
        this.resolveIdleWaiters();
      }
    }
  }

  private beginTrace(
    trigger: AgentTrigger,
    state: TableState,
  ): AgentTraceHandle | null {
    const store: AgentDebugStore | null | undefined = this.deps.debugStore;
    if (!store || !this.config.debug) return null;
    const view = sanitizeTableForPlayer(state, this.botId);
    const own = view.players.find((p) => p.id === this.botId);
    const holeCards =
      own?.holeCards && own.holeCards.length === 2
        ? formatCards(own.holeCards)
        : undefined;
    return store.beginTrace({
      botId: this.botId,
      botName: own?.name ?? this.botName,
      trigger,
      handNumber: state.handNumber,
      street: state.phase,
      systemPrompt: this.systemPrompt,
      observation: '',
      holeCards,
    });
  }

  private consumePendingEvents(): string[] {
    const events = this.pendingEvents.map((item) => item.text);
    this.pendingEvents = [];
    return events;
  }

  private ensureHandNoteFromView(
    view: ClientTableView,
    handNumber: number,
  ): void {
    if (this.handNotes.has(handNumber)) return;
    const own = view.players.find((p) => p.id === this.botId);
    if (!own) return;
    const holeCardsKey =
      own.holeCards && own.holeCards.length === 2
        ? formatHoleCardsKey(own.holeCards)
        : '未知';
    const positionAbbr = getPositionInfo(view, this.botId).abbr;
    this.noteHandStart(handNumber, holeCardsKey, positionAbbr);
  }

  private buildPromptMessage(params: {
    isTurn: boolean;
    trigger: AgentTrigger;
    triggerDetail?: string;
  }): { prompt: string; holeCards?: string } {
    const state = this.deps.getState();
    const view = sanitizeTableForPlayer(state, this.botId);
    const currentHand = state.handNumber;
    this.ensureHandNoteFromView(view, currentHand);
    const includeMarker =
      currentHand > 0 && this.lastPromptHandNumber !== currentHand;
    const events = this.consumePendingEvents();
    const prompt = buildAgentPrompt({
      view,
      botId: this.botId,
      events,
      trigger: params.trigger,
      triggerDetail: params.triggerDetail,
      includeHandMarker: includeMarker,
      isTurn: params.isTurn,
    });
    if (currentHand > 0) this.lastPromptHandNumber = currentHand;
    const own = view.players.find((p) => p.id === this.botId);
    const holeCards =
      own?.holeCards && own.holeCards.length === 2
        ? formatCards(own.holeCards)
        : undefined;
    return { prompt, holeCards };
  }

  private async runPrompt(text: string): Promise<{ error?: string }> {
    if (!this.agent) return { error: 'Agent 未初始化' };
    this.lastRunError = null;
    this.runAssistantMessageCount = 0;
    this.currentMessageSawText = false;
    this.currentMessageSawThinking = false;
    const promptState = this.deps.getState();
    this.activeTrace?.push('prompt', {
      trigger: this.activationKind,
      text: text.slice(0, 4000),
      botName: this.botName,
      handNumber: promptState.handNumber,
      street: promptState.phase,
    });
    const timeoutMs = this.config.maxThinkMs;
    let timedOut = false;
    const promptPromise = this.agent.prompt(text);
    let timer: NodeJS.Timeout | null = null;
    const clearThinkTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    try {
      if (timeoutMs > 0) {
        const raced = Promise.withResolvers<'done' | 'timeout'>();
        let settled = false;
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          timedOut = true;
          try {
            this.agent?.abort();
          } catch {
            // Ignore abort failure
          }
          raced.resolve('timeout');
        }, timeoutMs);
        timer.unref?.();
        promptPromise.then(
          () => {
            if (settled) return;
            settled = true;
            clearThinkTimer();
            raced.resolve('done');
          },
          () => {
            if (settled) return;
            settled = true;
            clearThinkTimer();
            raced.resolve('done');
          },
        );
        const outcome = await raced.promise;
        if (outcome === 'timeout') {
          // Give the provider a short grace period to settle after abort. If it
          // stays stuck, detach the agent so retry/next activation can rebuild
          // from the preserved transcript instead of queueing forever.
          const grace = Promise.withResolvers<boolean>();
          const graceTimer = setTimeout(() => grace.resolve(false), 1000);
          graceTimer.unref?.();
          promptPromise.then(
            () => {
              clearTimeout(graceTimer);
              grace.resolve(true);
            },
            () => {
              clearTimeout(graceTimer);
              grace.resolve(true);
            },
          );
          const settledInTime = await grace.promise;
          if (!settledInTime && this.agent) {
            this.carryOverMessages = this.agent.state.messages.slice();
            this.unsubscribeAgent?.();
            this.unsubscribeAgent = null;
            this.agent = null;
          }
        } else {
          try {
            await promptPromise;
          } catch {
            // Error already surfaced through events
          }
        }
      } else {
        await promptPromise;
      }
    } catch (err) {
      this.lastRunError =
        err instanceof Error ? err.message : String(err);
    } finally {
      clearThinkTimer();
    }
    if (timedOut) {
      return { error: `思考超时（超过 ${timeoutMs} ms）` };
    }
    if (this.lastRunError) return { error: this.lastRunError };
    if (this.agent?.state.errorMessage) {
      return { error: this.agent.state.errorMessage };
    }
    return {};
  }

  private async executeTurn(task: TurnTask): Promise<void> {
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player || !player.isAgent) return;
    if (state.currentTurnPlayerId !== this.botId) return;

    this.activationKind = 'turn';
    this.activationHandNumber = state.handNumber;
    this.actionSubmitted = false;
    this.finalAction = undefined;
    this.lastAssistantText = '';
    this.chatLimiter.reset();
    this.setPlayerStatus('thinking', null);

    const trace = this.beginTrace(task.trigger, state);
    this.activeTrace = trace;

    const runtimeError = this.ensureAgent();
    if (runtimeError) {
      this.setBlockingError(runtimeError);
      return;
    }

    const built = this.buildPromptMessage({
      isTurn: true,
      trigger: task.trigger,
    });
    trace?.setObservation(built.prompt);
    trace?.setHoleCards(built.holeCards);
    const first = await this.runPrompt(built.prompt);
    if (this.disposed) {
      trace?.abort('Agent 已销毁');
      this.activeTrace = null;
      return;
    }
    if (this.actionSubmitted) {
      // The action is already applied and the turn has advanced. If the
      // post-action final reply failed, record it on the trace but do not
      // pause the table on a stale seat.
      if (first.error) trace?.push('error', { message: first.error });
      this.completeTurn(task, trace);
      return;
    }
    if (first.error) {
      this.setBlockingError(first.error);
      return;
    }

    for (let reminder = 1; reminder <= this.maxNoActionReminders; reminder++) {
      const view = sanitizeTableForPlayer(this.deps.getState(), this.botId);
      const reminderPrompt = buildTurnReminderPrompt(
        reminder,
        this.maxNoActionReminders,
        view,
      );
      const result = await this.runPrompt(reminderPrompt);
      if (this.disposed) {
        trace?.abort('Agent 已销毁');
        this.activeTrace = null;
        return;
      }
      if (this.actionSubmitted) {
        if (result.error) trace?.push('error', { message: result.error });
        this.completeTurn(task, trace);
        return;
      }
      if (result.error) {
        this.setBlockingError(result.error);
        return;
      }
    }
    this.setBlockingError(
      `连续 ${this.maxNoActionReminders} 次提醒后仍未成功调用 poker_action 出牌`,
    );
  }

  private completeTurn(
    task: TurnTask,
    trace: AgentTraceHandle | null,
  ): void {
    this.lastCompletedTurnKey = task.turnKey;
    const changed = this.updateIdleWithoutPush();
    trace?.finish({
      finalAction: this.finalAction,
      finalText: this.lastAssistantText || undefined,
    });
    this.activeTrace = null;
    if (changed) this.deps.onStatusChange?.();
  }

  private updateIdleWithoutPush(): boolean {
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player) return false;
    const changed =
      player.agentStatus !== 'idle' || (player.agentError ?? null) !== null;
    player.agentStatus = 'idle';
    player.agentError = null;
    return changed;
  }

  private setBlockingError(message: string): void {
    this.error = message;
    this.queue = [];
    this.queuedTurnKey = null;
    const trace = this.activeTrace;
    if (trace) {
      trace.push('error', { message });
      trace.finish({ error: message });
      this.activeTrace = null;
    }
    this.setPlayerStatus('error', message);
  }

  private async executeReaction(task: ReactionTask): Promise<void> {
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    if (!player || !player.isAgent) return;
    if (this.error) return;

    this.activationKind = 'reaction';
    this.activationHandNumber = state.handNumber;
    this.actionSubmitted = false;
    this.finalAction = undefined;
    this.lastAssistantText = '';
    this.chatLimiter.reset();
    this.setPlayerStatus('thinking', null);

    const trace = this.beginTrace(task.trigger, state);
    this.activeTrace = trace;

    const runtimeError = this.ensureAgent();
    if (runtimeError) {
      trace?.push('error', { message: runtimeError });
      trace?.finish({ error: runtimeError });
      this.activeTrace = null;
      this.resetReactionStatus();
      return;
    }

    const built = this.buildPromptMessage({
      isTurn: false,
      trigger: task.trigger,
      triggerDetail: task.detail,
    });
    trace?.setObservation(built.prompt);
    trace?.setHoleCards(built.holeCards);
    const result = await this.runPrompt(built.prompt);
    if (this.disposed) {
      trace?.abort('Agent 已销毁');
      this.activeTrace = null;
      return;
    }
    if (result.error) {
      trace?.push('error', { message: result.error });
      trace?.finish({ error: result.error });
      this.activeTrace = null;
      this.resetReactionStatus();
      return;
    }
    trace?.finish({ finalText: this.lastAssistantText || undefined });
    this.activeTrace = null;
    this.resetReactionStatus();
  }

  private resetReactionStatus(): void {
    if (this.disposed) return;
    if (this.queue.some((task) => task.kind === 'turn')) return;
    this.setPlayerStatus('idle', null);
  }

  private handleSubmitAction(
    params: AgentActionParams,
  ):
    | { ok: true; label: string; appliedAction: PlayerAction }
    | { ok: false; error: string } {
    if (this.disposed) return { ok: false, error: 'Agent 已销毁' };
    if (this.activationKind !== 'turn') {
      return {
        ok: false,
        error: '当前不是你的行动回合，只能使用 table_chat 发言',
      };
    }
    if (this.actionSubmitted) {
      return { ok: false, error: '本轮动作已经提交，请等待下一轮' };
    }
    const state = this.deps.getState();
    const validated = validateAgentPokerAction(state, this.botId, params, {
      activationHandNumber: this.activationHandNumber ?? undefined,
    });
    if (!validated.ok) return { ok: false, error: validated.error };
    const player = state.players.find((p) => p.id === this.botId);
    if (!player) return { ok: false, error: '你的座位已不存在' };

    const previousStatus = player.agentStatus ?? 'thinking';
    this.actionSubmitted = true;
    // Keep the seat in 'thinking' until the model's final reply completes:
    // poker_action applies immediately but does not end the activation.
    const result = this.deps.applyAction(this.botId, validated.action);
    if (!result.ok) {
      this.actionSubmitted = false;
      player.agentStatus = previousStatus;
      return { ok: false, error: result.error ?? '动作执行失败' };
    }
    const label =
      result.label ??
      actionLabel(validated.logicalAction, validated.action);
    this.finalAction = validated.action;
    this.activeTrace?.recordAction(validated.action, label);
    return { ok: true, label, appliedAction: validated.action };
  }

  private async handleSendChat(
    text: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (this.disposed) return { ok: false, error: 'Agent 已销毁' };
    const clean = sanitizeChatText(text);
    if (!clean) {
      return { ok: false, error: '聊天内容为空或无效，请控制在 40 字以内' };
    }
    const state = this.deps.getState();
    const player = state.players.find((p) => p.id === this.botId);
    const handInProgress =
      state.phase !== 'waiting' && state.phase !== 'showdown';
    if (
      handInProgress &&
      chatMentionsHoleCards(clean, player?.holeCards ?? [])
    ) {
      return {
        ok: false,
        error:
          '牌局进行中，聊天内容不能提及自己的底牌、手牌、牌型、点数或花色。请换一句与手牌无关的短话，或只发表情，也可以保持沉默。',
      };
    }
    const permit = await this.chatLimiter.acquire(signal);
    if (!permit.ok) return permit;
    if (this.disposed) return { ok: false, error: 'Agent 已销毁' };
    this.deps.sendChat(this.botId, clean);
    return { ok: true, text: clean };
  }
}
