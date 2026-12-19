import { sanitizeTableForPlayer } from '../../src/shared/pokerEngine';
import type {
  AgentCoachView,
  ServerWsMessage,
  TablePlayer,
  TableState,
} from '../../src/shared/types';
import {
  loadAgentBotConfig,
  resolveAgentRuntime,
} from '../agentPlayer/agentConfig';
import { AgentDebugStore } from '../agentPlayer/agentDebugStore';
import type { AgentRuntimeProvider } from '../agentPlayer/agentPlayer';
import {
  formatCards,
  formatHoleCardsKey,
  getPositionInfo,
} from '../agentPlayer/agentPrompt';
import { PlayerCoachAgent } from './playerCoachAgent';

export interface PlayerCoachManagerOptions {
  roomId: string;
  getState: () => TableState;
  onUpdate: (playerId: string, coach: AgentCoachView | null) => void;
  onTextDelta: (playerId: string, requestId: string, delta: string) => void;
  runtimeProvider?: AgentRuntimeProvider;
  /** Shared per-room debug store (owned by room, not disposed here). */
  debugStore?: AgentDebugStore | null;
  debugEnabled?: boolean;
  debugEmit?: (message: ServerWsMessage) => void;
  dataDir?: string | null;
  storeOptions?: { maxTraces?: number; streamFlushMs?: number };
  now?: () => number;
}

interface CoachSyncSnapshot {
  handNumber: number;
  actionCount: number;
  communityCount: number;
  showdownLogged: boolean;
}

export function computePlayerCoachTurnKey(
  state: TableState,
  playerId: string,
): string {
  return `${state.handNumber}:${playerId}:${state.currentHandActions.length}:${state.communityCards.length}`;
}

export class PlayerCoachManager {
  private readonly options: PlayerCoachManagerOptions;
  private readonly getState: () => TableState;
  private readonly runtimeProvider: AgentRuntimeProvider;
  private readonly now: () => number;
  private readonly players = new Map<string, PlayerCoachAgent>();
  private readonly snapshot: CoachSyncSnapshot;
  private readonly debugStore: AgentDebugStore | null;
  private readonly ownsDebugStore: boolean;
  private disposed = false;

  constructor(options: PlayerCoachManagerOptions) {
    this.options = options;
    this.getState = options.getState;
    this.now = options.now ?? (() => Date.now());
    this.runtimeProvider =
      options.runtimeProvider ??
      (() => resolveAgentRuntime(loadAgentBotConfig()));
    this.ownsDebugStore = !options.debugStore && Boolean(options.debugEnabled);
    this.debugStore =
      options.debugStore ??
      (options.debugEnabled
        ? new AgentDebugStore({
            roomId: this.options.roomId,
            dataDir: options.dataDir ?? null,
            now: this.now,
            maxTraces: options.storeOptions?.maxTraces,
            streamFlushMs: options.storeOptions?.streamFlushMs,
            liveEmit: (message) => {
              if (!this.disposed) options.debugEmit?.(message);
            },
          })
        : null);
    const initial = this.getState();
    this.snapshot = {
      handNumber: initial.handNumber,
      actionCount: initial.currentHandActions.length,
      communityCount: initial.communityCards.length,
      showdownLogged: initial.phase === 'showdown',
    };
  }

  getView(playerId: string): AgentCoachView | null {
    return this.players.get(playerId)?.getView() ?? null;
  }

  isDebugEnabled(): boolean {
    return this.debugStore !== null;
  }

  getDebugTraces() {
    return this.debugStore?.getTraces() ?? [];
  }

  requestManual(playerId: string): { ok: boolean; error?: string } {
    if (this.disposed) return { ok: false, error: '灵魂搭档服务已关闭' };
    const state = this.getState();
    if (!state.agentCoachMode) {
      return { ok: false, error: '当前牌桌未开启灵魂搭档模式' };
    }
    if (state.currentTurnPlayerId !== playerId) {
      return { ok: false, error: '只有轮到你行动时才能让灵魂搭档分析' };
    }
    if (
      state.phase === 'waiting' ||
      state.phase === 'showdown' ||
      state.allInRunout
    ) {
      return { ok: false, error: '当前牌局状态无法分析' };
    }
    const player = state.players.find((p) => p.id === playerId);
    if (!player || player.isBot) {
      return { ok: false, error: '仅真人玩家可使用灵魂搭档' };
    }
    let agent: PlayerCoachAgent | null = this.players.get(playerId) ?? null;
    if (!agent) {
      agent = this.registerPlayer(player);
    }
    if (!agent) return { ok: false, error: '无法创建灵魂搭档' };
    if (agent.isRunning) {
      return { ok: false, error: '灵魂搭档正在分析中，请稍候' };
    }
    const view = agent.getView();
    const trigger = view?.status === 'error' ? 'retry' : 'manual';
    if (!agent.requestManual(trigger)) {
      return { ok: false, error: '当前无法重新分析，请稍后再试' };
    }
    return { ok: true };
  }

  syncTableState(state: TableState): void {
    if (this.disposed) return;
    if (!state.agentCoachMode) {
      this.snapshot.handNumber = state.handNumber;
      this.snapshot.actionCount = state.currentHandActions.length;
      this.snapshot.communityCount = state.communityCards.length;
      this.snapshot.showdownLogged = state.phase === 'showdown';
      return;
    }

    const humanIds = new Set(
      state.players.filter((p) => !p.isBot).map((p) => p.id),
    );
    for (const [id, agent] of [...this.players.entries()]) {
      if (!humanIds.has(id)) {
        agent.dispose();
        this.players.delete(id);
        this.options.onUpdate(id, null);
      }
    }
    for (const p of state.players) {
      if (!p.isBot && !this.players.has(p.id)) {
        this.registerPlayer(p);
      }
    }

    if (state.handNumber !== this.snapshot.handNumber) {
      this.snapshot.handNumber = state.handNumber;
      this.snapshot.actionCount = 0;
      this.snapshot.communityCount = 0;
      this.snapshot.showdownLogged = false;
      const dealer = state.players.find(
        (p) => p.seatIndex === state.dealerSeatIndex,
      );
      this.pushEventToAll(
        `【第 ${state.handNumber} 手开始】（盲注 ${state.smallBlind}/${state.bigBlind}，庄位 ${dealer?.name ?? '无'}）`,
      );
      for (const [botId, agent] of this.players) {
        const p = state.players.find((pl) => pl.id === botId);
        if (!p) continue;
        const view = sanitizeTableForPlayer(state, botId);
        const holeKey =
          p.holeCards.length === 2 ? formatHoleCardsKey(p.holeCards) : '未知';
        agent.noteHandStart(
          state.handNumber,
          holeKey,
          getPositionInfo(view, botId).abbr,
        );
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
          `发出${label}：${formatCards(added)}（当前公共牌：${formatCards(total)}）`,
        );
        this.snapshot.communityCount = total.length;
      }

      if (state.phase === 'showdown' && !this.snapshot.showdownLogged) {
        this.snapshot.showdownLogged = true;
        this.handleShowdownEvents(state);
      }
    }

    // Cancel stale runs / start the active human turn's coach.
    const activeId = state.currentTurnPlayerId;
    const activePlayer = activeId
      ? state.players.find((p) => p.id === activeId)
      : null;
    const isActiveHuman = Boolean(
      activePlayer &&
        !activePlayer.isBot &&
        state.phase !== 'waiting' &&
        state.phase !== 'showdown' &&
        !state.allInRunout,
    );
    const activeKey =
      isActiveHuman && activeId
        ? computePlayerCoachTurnKey(state, activeId)
        : null;

    for (const [id, agent] of this.players) {
      if (!isActiveHuman || id !== activeId || !activeKey) {
        if (agent.getView() || agent.isRunning) {
          agent.clearView();
        }
        continue;
      }
      const view = agent.getView();
      if (view && view.turnKey !== activeKey) {
        agent.clearView();
      }
      agent.startForTurn(activeKey);
    }
  }

  disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    const entries = [...this.players.entries()];
    this.players.clear();
    for (const [id, agent] of entries) {
      agent.dispose();
      this.options.onUpdate(id, null);
    }
    if (this.ownsDebugStore) {
      this.debugStore?.dispose();
    }
  }

  waitForIdle(): Promise<void> {
    return Promise.all(
      [...this.players.values()].map((agent) => agent.waitForIdle()),
    ).then(() => undefined);
  }

  private registerPlayer(player: TablePlayer): PlayerCoachAgent | null {
    if (this.disposed) return null;
    const agent = new PlayerCoachAgent({
      roomId: this.options.roomId,
      playerId: player.id,
      playerName: player.name,
      getState: this.getState,
      runtimeProvider: this.runtimeProvider,
      onUpdate: (view) => this.options.onUpdate(player.id, view),
      onTextDelta: (requestId, delta) =>
        this.options.onTextDelta(player.id, requestId, delta),
      debugStore: this.debugStore,
      now: this.now,
    });
    this.players.set(player.id, agent);
    return agent;
  }

  private handleShowdownEvents(state: TableState): void {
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
        lines.push(
          `摊牌亮牌 ${contender.name}：${formatCards(contender.holeCards)}`,
        );
      }
    }
    for (const line of lines) this.pushEventToAll(line);

    for (const [playerId, agent] of this.players) {
      const p = state.players.find((pl) => pl.id === playerId);
      if (!p) continue;
      const winner = winners.find((w) => w.playerId === playerId);
      if (!p.inHand) {
        agent.finalizeHand(state.handNumber, { resultText: '未参与' });
      } else if (winner) {
        agent.finalizeHand(state.handNumber, {
          resultText: `赢得底池 ${winner.amount}`,
          netChips: winner.netChange,
        });
      } else if (p.folded) {
        agent.finalizeHand(state.handNumber, {
          resultText: '弃牌',
          netChips: -p.totalContributed,
        });
      } else {
        agent.finalizeHand(state.handNumber, {
          resultText: '输掉',
          netChips: -p.totalContributed,
        });
      }
    }
  }

  private pushEventToAll(text: string): void {
    for (const agent of this.players.values()) {
      agent.pushEvent(text);
    }
  }
}
