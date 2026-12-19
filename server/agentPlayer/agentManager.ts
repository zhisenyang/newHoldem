import { evaluateBestHand } from '../../src/shared/handEvaluator';
import { sanitizeTableForPlayer } from '../../src/shared/pokerEngine';
import type {
  ChatMessage,
  PlayerAction,
  ServerWsMessage,
  TablePlayer,
  TableState,
} from '../../src/shared/types';
import {
  type AgentBotConfig,
  loadAgentBotConfig,
  resolveAgentRuntime,
} from './agentConfig';
import { AgentDebugStore } from './agentDebugStore';
import {
  AgentPlayer,
  computeAgentTurnKey,
  type AgentRuntimeProvider,
} from './agentPlayer';
import {
  formatCards,
  formatHoleCardsKey,
  getPositionInfo,
} from './agentPrompt';

export interface AgentManagerOptions {
  roomId: string;
  getState: () => TableState;
  applyAction: (
    botId: string,
    action: PlayerAction,
  ) => { ok: boolean; error?: string; label?: string };
  sendChat: (botId: string, text: string) => ChatMessage;
  onStatusChange?: () => void;
  debugEmit?: (message: ServerWsMessage) => void;
  /** Shared per-room debug store (owned by room, not disposed here). */
  debugStore?: AgentDebugStore | null;
  dataDir?: string | null;
  runtimeProvider?: AgentRuntimeProvider;
  configOverride?: Partial<AgentBotConfig>;
  debugEnabled?: boolean;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  reactionCooldownMs?: number;
  reactionStaleMs?: number;
  chatMinIntervalMs?: number;
  chatMaxPerActivation?: number;
  maxNoActionReminders?: number;
  maxAssistantMessagesPerPrompt?: number;
  storeOptions?: { maxTraces?: number; streamFlushMs?: number };
}

interface SyncSnapshot {
  handNumber: number;
  actionCount: number;
  communityCount: number;
  showdownLogged: boolean;
}

export class AgentManager {
  private readonly options: AgentManagerOptions;
  private readonly getState: () => TableState;
  private readonly now: () => number;
  private readonly debugEnabled: boolean;
  private readonly debugStore: AgentDebugStore;
  private readonly ownsDebugStore: boolean;
  private readonly runtimeProvider: AgentRuntimeProvider;
  private readonly players = new Map<string, AgentPlayer>();
  private readonly snapshot: SyncSnapshot;
  private disposed = false;

  constructor(options: AgentManagerOptions) {
    this.options = options;
    this.getState = options.getState;
    this.now = options.now ?? (() => Date.now());
    const baseConfig = loadAgentBotConfig();
    const configOverride = options.configOverride ?? {};
    this.debugEnabled =
      options.debugEnabled ?? configOverride.debug ?? baseConfig.debug;

    if (options.runtimeProvider) {
      const customProvider = options.runtimeProvider;
      this.runtimeProvider = () => {
        const runtime = customProvider();
        if (!runtime.ok) return runtime;
        return {
          ...runtime,
          config: {
            ...runtime.config,
            ...configOverride,
            debug: this.debugEnabled,
          },
        };
      };
    } else {
      const mergedConfig: AgentBotConfig = {
        ...baseConfig,
        ...configOverride,
        debug: this.debugEnabled,
      };
      this.runtimeProvider = () => resolveAgentRuntime(mergedConfig);
    }

    this.ownsDebugStore = !options.debugStore;
    this.debugStore =
      options.debugStore ??
      new AgentDebugStore({
        roomId: options.roomId,
        dataDir: this.debugEnabled ? (options.dataDir ?? null) : null,
        now: this.now,
        maxTraces: options.storeOptions?.maxTraces,
        streamFlushMs: options.storeOptions?.streamFlushMs,
        liveEmit: (message) => {
          if (!this.disposed) options.debugEmit?.(message);
        },
      });

    const initialState = this.getState();
    this.snapshot = {
      handNumber: initialState.handNumber,
      actionCount: initialState.currentHandActions.length,
      communityCount: initialState.communityCards.length,
      showdownLogged: initialState.phase === 'showdown',
    };
  }

  isDebugEnabled(): boolean {
    return this.debugEnabled;
  }

  getDebugTraces() {
    return this.debugStore.getTraces();
  }

  registerBot(player: TablePlayer): void {
    if (this.disposed) return;
    const existing = this.players.get(player.id);
    if (existing) existing.dispose();
    const instance = new AgentPlayer({
      roomId: this.options.roomId,
      botId: player.id,
      botName: player.name,
      getState: this.getState,
      runtimeProvider: this.runtimeProvider,
      debugStore: this.debugStore,
      applyAction: this.options.applyAction,
      sendChat: (botId, text) => this.handleAgentSendChat(botId, text),
      onStatusChange: this.options.onStatusChange,
      now: this.now,
      sleep: this.options.sleep,
      reactionCooldownMs: this.options.reactionCooldownMs,
      reactionStaleMs: this.options.reactionStaleMs,
      chatMinIntervalMs: this.options.chatMinIntervalMs,
      chatMaxPerActivation: this.options.chatMaxPerActivation,
      maxNoActionReminders: this.options.maxNoActionReminders,
      maxAssistantMessagesPerPrompt:
        this.options.maxAssistantMessagesPerPrompt,
    });
    this.players.set(player.id, instance);
  }

  unregisterBot(botId: string): void {
    const player = this.players.get(botId);
    if (!player) return;
    player.dispose();
    this.players.delete(botId);
  }

  disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const player of this.players.values()) {
      player.dispose();
    }
    this.players.clear();
    if (this.ownsDebugStore) {
      this.debugStore.dispose();
    }
  }

  onTurn(botId: string): void {
    if (this.disposed) return;
    const state = this.getState();
    const player = state.players.find((p) => p.id === botId);
    if (!player || !player.isAgent) return;
    if (player.agentStatus === 'error') return;
    if (state.currentTurnPlayerId !== botId) return;
    const instance = this.players.get(botId);
    if (!instance) return;
    instance.onTurn(computeAgentTurnKey(state, botId));
  }

  retry(botId: string): { ok: boolean; error?: string } {
    if (this.disposed) return { ok: false, error: '房间 Agent 管理器已关闭' };
    const instance = this.players.get(botId);
    if (!instance) return { ok: false, error: '该座位不是 Agent 牌手' };
    return instance.retry();
  }

  onHumanChat(_playerId: string, playerName: string, text: string): void {
    if (this.disposed) return;
    const state = this.getState();
    const handNumber = state.handNumber;
    this.pushEventToAll(handNumber, `${playerName}: ${text}`);
    for (const [botId, instance] of this.players) {
      const bot = state.players.find((p) => p.id === botId);
      if (!bot) continue;
      if (!text.includes(bot.name)) continue;
      instance.enqueueReaction(
        'mention',
        `玩家「${playerName}」在牌桌聊天中提到你：「${text}」。现在不是你的行动回合，你只能用 table_chat 回应（也可以保持沉默）。`,
        {
          valid: () => {
            const current = this.getState();
            return current.players.some((p) => p.id === botId);
          },
        },
      );
    }
  }

  onNudge(fromName: string, targetBotId: string): void {
    if (this.disposed) return;
    const state = this.getState();
    const target = state.players.find((p) => p.id === targetBotId);
    if (!target || !target.isAgent) return;
    const handNumber = state.handNumber;
    this.pushEventToAll(handNumber, `${fromName} 轻敲了 ${target.name} 的头像提醒`);
    const instance = this.players.get(targetBotId);
    if (!instance) return;
    instance.enqueueReaction(
      'nudge',
      `玩家「${fromName}」敲了敲你的头像提醒你。现在不是你的行动回合，你只能用 table_chat 回应（也可以保持沉默）。`,
      {
        valid: () => {
          const current = this.getState();
          return current.players.some((p) => p.id === targetBotId);
        },
      },
    );
  }

  syncTableState(state: TableState): void {
    if (this.disposed) return;
    if (state.handNumber !== this.snapshot.handNumber) {
      this.snapshot.handNumber = state.handNumber;
      this.snapshot.actionCount = 0;
      this.snapshot.communityCount = 0;
      this.snapshot.showdownLogged = false;
      const dealer = state.players.find(
        (p) => p.seatIndex === state.dealerSeatIndex,
      );
      this.pushEventToAll(
        state.handNumber,
        `【第 ${state.handNumber} 手开始】（盲注 ${state.smallBlind}/${state.bigBlind}，庄位 ${dealer?.name ?? '无'}）`,
      );
      for (const [botId, instance] of this.players) {
        const bot = state.players.find((p) => p.id === botId);
        if (!bot) continue;
        const view = sanitizeTableForPlayer(state, botId);
        const holeKey =
          bot.holeCards.length === 2
            ? formatHoleCardsKey(bot.holeCards)
            : '未知';
        const pos = getPositionInfo(view, botId).abbr;
        instance.noteHandStart(state.handNumber, holeKey, pos);
      }
    }

    if (state.handNumber === this.snapshot.handNumber) {
      const actions = state.currentHandActions ?? [];
      if (actions.length < this.snapshot.actionCount) {
        this.snapshot.actionCount = 0;
      }
      if (actions.length > this.snapshot.actionCount) {
        const newActions = actions.slice(this.snapshot.actionCount);
        for (const action of newActions) {
          this.pushEventToAll(
            state.handNumber,
            `${action.playerName} ${action.actionLabel}`,
          );
          const agent = this.players.get(action.playerId);
          if (agent && action.actionType !== 'blind') {
            agent.noteAction(state.handNumber, action.actionLabel);
          }
        }
        this.snapshot.actionCount = actions.length;
      }

      if (state.communityCards.length > this.snapshot.communityCount) {
        const added = state.communityCards.slice(
          this.snapshot.communityCount,
        );
        const total = state.communityCards;
        const label =
          this.snapshot.communityCount === 0 && added.length === 3
            ? '翻牌'
            : total.length === 4
              ? '转牌'
              : total.length === 5
                ? '河牌'
                : '公共牌';
        this.pushEventToAll(
          state.handNumber,
          `发出${label}：${formatCards(added)}（当前公共牌：${formatCards(total)}）`,
        );
        this.snapshot.communityCount = total.length;
      }

      if (state.phase === 'showdown' && !this.snapshot.showdownLogged) {
        this.snapshot.showdownLogged = true;
        this.handleShowdown(state);
      }
    }
  }

  waitForIdle(): Promise<void> {
    return Promise.all(
      [...this.players.values()].map((player) => player.waitForIdle()),
    ).then(() => undefined);
  }

  private handleShowdown(state: TableState): void {
    const winners = state.winners;
    const nonFolded = state.players.filter((p) => p.inHand && !p.folded);
    const trueShowdown = nonFolded.length >= 2;
    const lines: string[] = [];
    if (winners.length === 0) {
      lines.push('本手结束');
    } else {
      for (const winner of winners) {
        if (winner.handName === '对手全部弃牌') {
          lines.push(
            `${winner.playerName} 赢得底池 ${winner.amount}（其余玩家弃牌）`,
          );
        } else {
          lines.push(
            `${winner.playerName} 以「${winner.handName}」赢得 ${winner.amount}`,
          );
        }
      }
    }
    if (trueShowdown) {
      for (const contender of nonFolded) {
        if (contender.holeCards.length !== 2) continue;
        const evaluation =
          state.communityCards.length === 5
            ? evaluateBestHand([
                ...contender.holeCards,
                ...state.communityCards,
              ])
            : null;
        lines.push(
          `摊牌亮牌 ${contender.name}：${formatCards(contender.holeCards)}${
            evaluation ? `（${evaluation.categoryName}）` : ''
          }`,
        );
      }
    }
    for (const line of lines) {
      this.pushEventToAll(state.handNumber, line);
    }

    for (const [botId, instance] of this.players) {
      const bot = state.players.find((p) => p.id === botId);
      if (!bot) continue;
      const winner = winners.find((w) => w.playerId === botId);
      if (!bot.inHand) {
        instance.finalizeHand(state.handNumber, { resultText: '未参与' });
      } else if (winner) {
        instance.finalizeHand(state.handNumber, {
          resultText: `赢得底池 ${winner.amount}`,
          netChips: winner.netChange,
        });
      } else if (bot.folded) {
        instance.finalizeHand(state.handNumber, {
          resultText: '弃牌',
          netChips: -bot.totalContributed,
        });
      } else {
        instance.finalizeHand(state.handNumber, {
          resultText: '输掉',
          netChips: -bot.totalContributed,
        });
      }
    }

    const winnersSummary =
      winners
        .map((w) => `${w.playerName} 赢得 ${w.amount}`)
        .join('，') || '本手结束';
    for (const [botId, instance] of this.players) {
      if (!instance.getConfig().showdownReact) continue;
      const bot = state.players.find((p) => p.id === botId);
      if (!bot || !bot.inHand || bot.folded) continue;
      if (instance.isErrorState) continue;
      const won = winners.find((w) => w.playerId === botId);
      const detail = `第 ${state.handNumber} 手摊牌结束：${winnersSummary}。${
        won ? `你赢下了 ${won.amount} 底池。` : '你输掉了本手。'
      }现在不是你的行动回合，你只能用 table_chat 发言（也可以保持沉默）。`;
      const handNumber = state.handNumber;
      instance.enqueueReaction('showdown', detail, {
        valid: () => {
          const current = this.getState();
          return (
            current.handNumber === handNumber &&
            current.phase === 'showdown' &&
            current.players.some((p) => p.id === botId)
          );
        },
      });
    }
  }

  private pushEventToAll(handNumber: number, text: string): void {
    for (const instance of this.players.values()) {
      instance.pushEvent(handNumber, text);
    }
  }

  private handleAgentSendChat(botId: string, text: string): ChatMessage {
    const message = this.options.sendChat(botId, text);
    const state = this.getState();
    for (const [otherId, instance] of this.players) {
      if (otherId === botId) continue;
      instance.pushEvent(
        state.handNumber,
        `${message.playerName}: ${message.text}`,
      );
    }
    return message;
  }
}
