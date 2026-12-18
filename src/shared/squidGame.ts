import type {
  SquidBubbleContext,
  SquidCountPreset,
  SquidGameConfig,
  SquidGameMode,
  SquidGameState,
  SquidMultiplierRule,
  SquidPlayerPayoutDetail,
  SquidSettlementRecord,
  SquidSevenTwoAward,
  SquidSplitPotRule,
  SquidTransferItem,
  TablePlayer,
  TableState,
  WinnerInfo,
} from './types';

export interface SquidApplyHandResult {
  awardedPlayerIds: string[];
  settlement: SquidSettlementRecord | null;
  sevenTwoAward: SquidSevenTwoAward | null;
  netDeltaByPlayerId: Record<string, number>;
  bubbleContext: SquidBubbleContext | null;
}

export interface SquidPlayerContext {
  enabled: boolean;
  isActiveRound: boolean;
  playerSquids: number;
  weightedUnits: number;
  nextSquidMarginalUnits: number;
  zeroSquidCount: number;
  remainingSquids: number;
  totalParticipants: number;
  isBubble: boolean;
  potentialLossChips: number;
  impliedBountyChips: number;
  expectedSquidEvChips: number;
  desperation: number;
  hunterDrive: number;
  hasDesperateOpponentInHand: boolean;
}

const VALID_MODES = new Set<SquidGameMode>(['progressive', 'classic', 'standup']);
const VALID_MULTIPLIERS = new Set<SquidMultiplierRule>(['flat', 'linear', 'double']);
const VALID_PRESETS = new Set<SquidCountPreset>(['n_plus_1', 'n_plus_3', 'double_n', 'custom']);
const VALID_SPLIT_RULES = new Set<SquidSplitPotRule>(['main_winner', 'all_winners', 'none']);
const MAX_SETTLEMENT_HISTORY = 20;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Builds the default multi-dimensional Squid Game configuration scaled to the table big blind.
 */
export function createDefaultSquidConfig(
  bigBlind: number,
  overrides?: Partial<SquidGameConfig>
): SquidGameConfig {
  const safeBb = Math.max(2, Math.floor(Number(bigBlind) || 20));
  const base: SquidGameConfig = {
    enabled: false,
    mode: 'progressive',
    bountyPerSquid: Math.max(1, safeBb * 2),
    squidCountPreset: 'n_plus_3',
    customSquidCount: 9,
    multiplierRule: 'double',
    maxMultiplier: 8,
    endOnSingleZero: true,
    autoRestartRound: true,
    splitPotRule: 'main_winner',
    allowMultiplePerPlayer: true,
    sevenTwoBonus: 0,
  };
  return overrides ? sanitizeSquidConfig(overrides, safeBb, base) : base;
}

/**
 * Sanitizes a partial or full Squid Game config, enforcing safe integer bounds and mode invariants.
 */
export function sanitizeSquidConfig(
  raw: Partial<SquidGameConfig> | undefined,
  bigBlind: number,
  base?: SquidGameConfig
): SquidGameConfig {
  const safeBb = Math.max(2, Math.floor(Number(bigBlind) || 20));
  const prev = base ?? createDefaultSquidConfig(safeBb);
  const src = raw ?? {};

  const mode: SquidGameMode =
    src.mode && VALID_MODES.has(src.mode) ? src.mode : prev.mode;

  const bountyPerSquid = clampInt(
    src.bountyPerSquid,
    prev.bountyPerSquid > 0 ? prev.bountyPerSquid : safeBb * 2,
    1,
    100_000
  );

  const squidCountPreset: SquidCountPreset =
    src.squidCountPreset && VALID_PRESETS.has(src.squidCountPreset)
      ? src.squidCountPreset
      : prev.squidCountPreset;

  const customSquidCount = clampInt(src.customSquidCount, prev.customSquidCount, 2, 30);
  const maxMultiplier = clampInt(src.maxMultiplier, prev.maxMultiplier, 2, 16);
  const sevenTwoBonus = clampInt(src.sevenTwoBonus, prev.sevenTwoBonus, 0, 100_000);

  let multiplierRule: SquidMultiplierRule =
    src.multiplierRule && VALID_MULTIPLIERS.has(src.multiplierRule)
      ? src.multiplierRule
      : prev.multiplierRule;

  let allowMultiplePerPlayer =
    typeof src.allowMultiplePerPlayer === 'boolean'
      ? src.allowMultiplePerPlayer
      : prev.allowMultiplePerPlayer;

  let endOnSingleZero =
    typeof src.endOnSingleZero === 'boolean'
      ? src.endOnSingleZero
      : prev.endOnSingleZero;

  const autoRestartRound =
    typeof src.autoRestartRound === 'boolean'
      ? src.autoRestartRound
      : prev.autoRestartRound;

  const splitPotRule: SquidSplitPotRule =
    src.splitPotRule && VALID_SPLIT_RULES.has(src.splitPotRule)
      ? src.splitPotRule
      : prev.splitPotRule;

  if (mode === 'standup') {
    allowMultiplePerPlayer = false;
    multiplierRule = 'flat';
    endOnSingleZero = true;
  } else if (mode === 'classic') {
    if (src.mode === 'classic' && src.allowMultiplePerPlayer === undefined) {
      allowMultiplePerPlayer = true;
    }
    if (src.mode === 'classic' && src.multiplierRule === undefined) {
      multiplierRule = 'flat';
    }
  } else if (mode === 'progressive') {
    if (src.mode === 'progressive' && src.allowMultiplePerPlayer === undefined) {
      allowMultiplePerPlayer = true;
    }
    if (src.mode === 'progressive' && src.multiplierRule === undefined && prev.mode === 'standup') {
      multiplierRule = 'double';
    }
  }

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : prev.enabled,
    mode,
    bountyPerSquid,
    squidCountPreset,
    customSquidCount,
    multiplierRule,
    maxMultiplier,
    endOnSingleZero,
    autoRestartRound,
    splitPotRule,
    allowMultiplePerPlayer,
    sevenTwoBonus,
  };
}

export function createInitialSquidState(
  bigBlind: number,
  overrides?: Partial<SquidGameConfig>
): SquidGameState {
  return {
    config: createDefaultSquidConfig(bigBlind, overrides),
    configVersion: 1,
    handConfigSnapshot: null,
    pendingConfig: null,
    pendingResetRound: false,
    roundNumber: 0,
    totalSquidsInRound: 0,
    remainingSquids: 0,
    playerSquids: {},
    activeParticipantIds: [],
    roundStartParticipantCount: 0,
    lastAwardedPlayerIds: [],
    lastAwardedHandNumber: 0,
    lastProcessedHandNumber: 0,
    settledRoundNumbers: [],
    lastSevenTwoWinner: null,
    lastSettlement: null,
    settlementHistory: [],
  };
}

/**
 * Computes effective payout units for `count` squids under flat, linear, or exponential doubling rules.
 */
export function computeWeightedSquidUnits(
  count: number,
  rule: SquidMultiplierRule,
  maxMultiplier: number = 8
): number {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return 0;
  if (rule === 'flat') return n;

  const cap = Math.max(1, Math.floor(maxMultiplier));
  let total = 0;
  for (let i = 1; i <= n; i++) {
    const unitWeight = rule === 'linear' ? i : Math.pow(2, i - 1);
    total += Math.min(cap, unitWeight);
  }
  return total;
}

/**
 * Computes marginal weighted units gained by winning one additional squid.
 */
export function computeNextSquidMarginalUnits(
  currentCount: number,
  rule: SquidMultiplierRule,
  maxMultiplier: number = 8
): number {
  const c = Math.max(0, Math.floor(currentCount));
  return (
    computeWeightedSquidUnits(c + 1, rule, maxMultiplier) -
    computeWeightedSquidUnits(c, rule, maxMultiplier)
  );
}

/**
 * Determines total squids placed in the center pool at the start of a round.
 */
export function computeRoundSquidPool(
  config: SquidGameConfig,
  participantCount: number
): number {
  const n = Math.max(2, Math.floor(participantCount));
  if (config.mode === 'standup') {
    return Math.max(1, n - 1);
  }
  switch (config.squidCountPreset) {
    case 'n_plus_1':
      return n + 1;
    case 'double_n':
      return n * 2;
    case 'custom':
      return Math.max(2, Math.min(30, Math.floor(config.customSquidCount)));
    case 'n_plus_3':
    default:
      return n + 3;
  }
}

function appendSquidLog(state: TableState, message: string): void {
  state.actionLog.unshift(message);
  if (state.actionLog.length > 24) {
    state.actionLog.length = 24;
  }
}

function pushSettlementHistory(sq: SquidGameState, settlement: SquidSettlementRecord): void {
  sq.lastSettlement = settlement;
  sq.settlementHistory = [settlement, ...sq.settlementHistory].slice(0, MAX_SETTLEMENT_HISTORY);
}

function sortClockwiseBySeat<T extends { seatIndex: number }>(
  items: T[],
  dealerSeatIndex: number,
  allSeats: Array<{ seatIndex: number }>
): T[] {
  const seatSpan = Math.max(
    1,
    dealerSeatIndex + 1,
    ...allSeats.map((p) => p.seatIndex + 1),
    ...items.map((p) => p.seatIndex + 1)
  );
  return [...items].sort((a, b) => {
    const da = (((a.seatIndex - dealerSeatIndex - 1) % seatSpan) + seatSpan) % seatSpan;
    const db = (((b.seatIndex - dealerSeatIndex - 1) % seatSpan) + seatSpan) % seatSpan;
    return da - db;
  });
}

export interface SettlementParticipantLike {
  id: string;
  name: string;
  chips: number;
  seatIndex: number;
}

/**
 * Deterministic, strictly zero-sum Hamilton largest-remainder integer transfer engine.
 * Shared verbatim by live settlement, leave-forfeit settlement, and UI preview.
 */
export function computeProRataZeroSumTransfers(params: {
  payers: SettlementParticipantLike[];
  receivers: SettlementParticipantLike[];
  squidCounts: Record<string, number>;
  config: SquidGameConfig;
  dealerSeatIndex: number;
  allSeats: Array<{ seatIndex: number }>;
  kind?: SquidTransferItem['kind'];
}): {
  transfers: SquidTransferItem[];
  netByPlayerId: Map<string, number>;
  cappedPayers: Set<string>;
  totalTransferred: number;
  zeroSumVerified: boolean;
} {
  const {
    payers,
    receivers,
    squidCounts,
    config,
    dealerSeatIndex,
    allSeats,
    kind = 'squid',
  } = params;

  const orderedReceivers = sortClockwiseBySeat(receivers, dealerSeatIndex, allSeats);
  const transfers: SquidTransferItem[] = [];
  const netByPlayerId = new Map<string, number>();
  const cappedPayers = new Set<string>();
  let totalTransferred = 0;

  const addNet = (id: string, delta: number) => {
    netByPlayerId.set(id, (netByPlayerId.get(id) ?? 0) + delta);
  };

  for (const payer of payers) {
    const obligations = orderedReceivers
      .map((receiver, clockwiseOrder) => {
        const squids = Math.max(0, Math.floor(squidCounts[receiver.id] ?? 0));
        const weightedUnits = computeWeightedSquidUnits(
          squids,
          config.multiplierRule,
          config.maxMultiplier
        );
        const rawAmount = weightedUnits * config.bountyPerSquid;
        return {
          receiver,
          clockwiseOrder,
          squids,
          weightedUnits,
          rawAmount,
        };
      })
      .filter((item) => item.rawAmount > 0);

    const totalRawOwed = obligations.reduce((acc, item) => acc + item.rawAmount, 0);
    if (totalRawOwed <= 0) continue;

    const availableChips = Math.max(0, Math.floor(payer.chips));
    if (availableChips >= totalRawOwed) {
      addNet(payer.id, -totalRawOwed);
      totalTransferred += totalRawOwed;
      for (const item of obligations) {
        addNet(item.receiver.id, item.rawAmount);
        transfers.push({
          fromPlayerId: payer.id,
          fromPlayerName: payer.name,
          toPlayerId: item.receiver.id,
          toPlayerName: item.receiver.name,
          kind,
          rawAmount: item.rawAmount,
          cappedAmount: item.rawAmount,
          roundingDelta: 0,
          finalAmount: item.rawAmount,
          receiverSquids: item.squids,
          receiverWeightedUnits: item.weightedUnits,
        });
      }
      continue;
    }

    cappedPayers.add(payer.id);
    const payTotal = availableChips;
    addNet(payer.id, -payTotal);
    totalTransferred += payTotal;

    if (payTotal === 0) {
      for (const item of obligations) {
        transfers.push({
          fromPlayerId: payer.id,
          fromPlayerName: payer.name,
          toPlayerId: item.receiver.id,
          toPlayerName: item.receiver.name,
          kind,
          rawAmount: item.rawAmount,
          cappedAmount: 0,
          roundingDelta: 0,
          finalAmount: 0,
          receiverSquids: item.squids,
          receiverWeightedUnits: item.weightedUnits,
        });
      }
      continue;
    }

    // Hamilton largest-remainder method with deterministic clockwise tie-break
    const allocations = obligations.map((item) => {
      const exactNumerator = payTotal * item.rawAmount;
      const base = Math.floor(exactNumerator / totalRawOwed);
      const remainderNumerator = exactNumerator % totalRawOwed;
      return {
        ...item,
        base,
        remainderNumerator,
        roundingDelta: 0,
        finalAmount: base,
      };
    });

    let remainingChips = payTotal - allocations.reduce((acc, a) => acc + a.base, 0);
    const byLargestRemainder = [...allocations].sort((a, b) => {
      if (b.remainderNumerator !== a.remainderNumerator) {
        return b.remainderNumerator - a.remainderNumerator;
      }
      return a.clockwiseOrder - b.clockwiseOrder;
    });

    for (const alloc of byLargestRemainder) {
      if (remainingChips <= 0) break;
      alloc.roundingDelta = 1;
      alloc.finalAmount += 1;
      remainingChips -= 1;
    }

    for (const alloc of allocations) {
      addNet(alloc.receiver.id, alloc.finalAmount);
      transfers.push({
        fromPlayerId: payer.id,
        fromPlayerName: payer.name,
        toPlayerId: alloc.receiver.id,
        toPlayerName: alloc.receiver.name,
        kind,
        rawAmount: alloc.rawAmount,
        cappedAmount: alloc.base,
        roundingDelta: alloc.roundingDelta,
        finalAmount: alloc.finalAmount,
        receiverSquids: alloc.squids,
        receiverWeightedUnits: alloc.weightedUnits,
      });
    }
  }

  let netSum = 0;
  for (const v of netByPlayerId.values()) netSum += v;
  const transfersSum = transfers.reduce((acc, t) => acc + t.finalAmount, 0);
  const zeroSumVerified = netSum === 0 && transfersSum === totalTransferred;

  return {
    transfers,
    netByPlayerId,
    cappedPayers,
    totalTransferred,
    zeroSumVerified,
  };
}

function startNewSquidRound(state: TableState, participants: TablePlayer[]): void {
  const sq = state.squidGame;
  if (sq.pendingConfig) {
    sq.config = sq.pendingConfig;
    sq.pendingConfig = null;
    sq.pendingResetRound = false;
    sq.configVersion += 1;
  }
  if (!sq.config.enabled || participants.length < 2) {
    sq.remainingSquids = 0;
    sq.totalSquidsInRound = 0;
    sq.playerSquids = {};
    sq.activeParticipantIds = [];
    sq.roundStartParticipantCount = 0;
    return;
  }

  sq.roundNumber += 1;
  sq.activeParticipantIds = participants.map((p) => p.id);
  sq.roundStartParticipantCount = participants.length;
  sq.playerSquids = {};
  for (const p of participants) {
    sq.playerSquids[p.id] = 0;
  }
  sq.totalSquidsInRound = computeRoundSquidPool(sq.config, participants.length);
  sq.remainingSquids = sq.totalSquidsInRound;
  sq.lastAwardedPlayerIds = [];

  const modeLabel =
    sq.config.mode === 'standup'
      ? '站立模式'
      : sq.config.mode === 'classic'
        ? '经典多鱿鱼'
        : '多鱿鱼累进';
  const multLabel =
    sq.config.multiplierRule === 'double'
      ? ' · 翻倍递增'
      : sq.config.multiplierRule === 'linear'
        ? ' · 阶梯递增'
        : '';
  appendSquidLog(
    state,
    `🦑 鱿鱼局第 ${sq.roundNumber} 轮开始（v${sq.configVersion} · ${modeLabel}${multLabel} · 共 ${sq.totalSquidsInRound} 只 · 单价 ${sq.config.bountyPerSquid}）`
  );
}

/**
 * Updates Squid Game settings for a table.
 * Never mutates the active hand's rules mid-hand: active hands always use `handConfigSnapshot`.
 */
export function updateTableSquidConfig(
  state: TableState,
  partial: Partial<SquidGameConfig>,
  options: { resetCurrentRound?: boolean } = {}
): { ok: true } | { ok: false; error: string } {
  const sq = state.squidGame;
  const baseForSanitize = sq.pendingConfig ?? sq.config;
  const nextConfig = sanitizeSquidConfig(partial, state.bigBlind, baseForSanitize);
  const isHandActive = state.phase !== 'waiting' && state.phase !== 'showdown';

  if (isHandActive) {
    sq.pendingConfig = nextConfig;
    sq.pendingResetRound = Boolean(options.resetCurrentRound);
    appendSquidLog(
      state,
      options.resetCurrentRound
        ? '🦑 新鱿鱼配置已锁定，将在本手结束后重开新轮并生效'
        : '🦑 新鱿鱼配置已锁定，将在下轮鱿鱼开始时生效'
    );
    return { ok: true };
  }

  const shouldApplyImmediately =
    Boolean(options.resetCurrentRound) ||
    !sq.config.enabled ||
    !nextConfig.enabled ||
    sq.roundNumber === 0 ||
    sq.remainingSquids <= 0;

  if (!shouldApplyImmediately) {
    sq.pendingConfig = nextConfig;
    sq.pendingResetRound = false;
    appendSquidLog(state, '🦑 鱿鱼局新规则已保存，将在下轮鱿鱼开始时生效');
    return { ok: true };
  }

  sq.config = nextConfig;
  sq.configVersion += 1;
  sq.pendingConfig = null;
  sq.pendingResetRound = false;
  sq.lastAwardedPlayerIds = [];

  if (!nextConfig.enabled) {
    sq.totalSquidsInRound = 0;
    sq.remainingSquids = 0;
    sq.playerSquids = {};
    sq.activeParticipantIds = [];
    sq.roundStartParticipantCount = 0;
    appendSquidLog(state, '🦑 本桌已关闭鱿鱼游戏模式');
    return { ok: true };
  }

  if (options.resetCurrentRound || sq.roundNumber > 0) {
    sq.totalSquidsInRound = 0;
    sq.remainingSquids = 0;
    sq.playerSquids = {};
    sq.activeParticipantIds = [];
    sq.roundStartParticipantCount = 0;
    appendSquidLog(
      state,
      `🦑 鱿鱼局新规则已生效（v${sq.configVersion} · 单价 ${nextConfig.bountyPerSquid}），下一手发牌自动开轮`
    );
  } else {
    appendSquidLog(
      state,
      `🦑 鱿鱼局已开启（v${sq.configVersion} · 单价 ${nextConfig.bountyPerSquid}），开局即进入第 1 轮`
    );
  }

  return { ok: true };
}

/**
 * Synchronizes Squid Game round state and freezes `handConfigSnapshot` when a new hand starts.
 */
export function syncSquidRoundOnHandStart(state: TableState): void {
  const sq = state.squidGame;
  sq.lastAwardedPlayerIds = [];
  sq.lastSevenTwoWinner = null;

  if (!sq.config.enabled && !sq.pendingConfig) {
    sq.handConfigSnapshot = null;
    return;
  }

  const participants = [...state.players]
    .filter((p) => p.inHand)
    .sort((a, b) => a.seatIndex - b.seatIndex);

  if (participants.length < 2) {
    sq.handConfigSnapshot = null;
    return;
  }

  // Apply queued mid-hand disable/reset cleanly at the boundary of the new hand
  if (sq.pendingConfig && (sq.pendingResetRound || !sq.pendingConfig.enabled || !sq.config.enabled)) {
    sq.config = sq.pendingConfig;
    sq.pendingConfig = null;
    sq.pendingResetRound = false;
    sq.configVersion += 1;
    sq.totalSquidsInRound = 0;
    sq.remainingSquids = 0;
    sq.playerSquids = {};
    sq.activeParticipantIds = [];
    sq.roundStartParticipantCount = 0;
  }

  if (!sq.config.enabled) {
    sq.handConfigSnapshot = null;
    return;
  }

  const roundAlreadySettled =
    sq.roundNumber > 0 &&
    sq.remainingSquids <= 0 &&
    sq.settledRoundNumbers.includes(sq.roundNumber);
  const roundWasCleared =
    sq.roundNumber === 0 ||
    sq.totalSquidsInRound === 0 ||
    sq.activeParticipantIds.length < 2;
  const noSquidsEarnedYet = Object.values(sq.playerSquids).every((cnt) => cnt === 0);
  const singleCap = sq.config.mode === 'standup' || !sq.config.allowMultiplePerPlayer;
  const canAnyInHandEarnSquid = participants.some(
    (p) =>
      sq.activeParticipantIds.includes(p.id) &&
      (!singleCap || (sq.playerSquids[p.id] ?? 0) < 1)
  );

  // If the current round already has earned squids but literally no in-hand player
  // can earn another squid (e.g. all original participants busted leaving newcomers,
  // or standup mode with 1 safe participant + newcomers), settle zero-sum first so
  // the round neither wipes earned value silently nor deadlocks forever.
  if (
    !roundAlreadySettled &&
    !roundWasCleared &&
    sq.remainingSquids > 0 &&
    !noSquidsEarnedYet &&
    !canAnyInHandEarnSquid &&
    !sq.settledRoundNumbers.includes(sq.roundNumber)
  ) {
    const participantsNow = state.players.filter((p) =>
      sq.activeParticipantIds.includes(p.id)
    );
    const zeroPlayers = participantsNow.filter((p) => (sq.playerSquids[p.id] ?? 0) === 0);
    const receivers = participantsNow.filter((p) => (sq.playerSquids[p.id] ?? 0) > 0);
    const cfg = sq.config;
    const transferResult =
      zeroPlayers.length > 0 && receivers.length > 0
        ? computeProRataZeroSumTransfers({
            payers: zeroPlayers,
            receivers,
            squidCounts: sq.playerSquids,
            config: cfg,
            dealerSeatIndex: state.dealerSeatIndex,
            allSeats: state.players,
            kind: 'squid',
          })
        : {
            transfers: [],
            netByPlayerId: new Map<string, number>(),
            cappedPayers: new Set<string>(),
            totalTransferred: 0,
            zeroSumVerified: true,
          };

    for (const [pid, delta] of transferResult.netByPlayerId.entries()) {
      const player = state.players.find((p) => p.id === pid);
      if (player && delta !== 0) {
        player.chips = Math.max(0, player.chips + delta);
      }
      if (state.playerStats[pid] && delta !== 0) {
        state.playerStats[pid].sessionNetChips =
          (state.playerStats[pid].sessionNetChips ?? 0) + delta;
      }
    }

    const details: SquidPlayerPayoutDetail[] = participantsNow
      .map((p) => {
        const cnt = sq.playerSquids[p.id] ?? 0;
        return {
          playerId: p.id,
          playerName: p.name,
          squids: cnt,
          weightedUnits: computeWeightedSquidUnits(cnt, cfg.multiplierRule, cfg.maxMultiplier),
          netChange: transferResult.netByPlayerId.get(p.id) ?? 0,
          isLoser: zeroPlayers.length > 0 && cnt === 0,
          cappedByStack: transferResult.cappedPayers.has(p.id) || undefined,
        };
      })
      .sort((a, b) => b.netChange - a.netChange);

    const deadlockSettlement: SquidSettlementRecord = {
      roundNumber: sq.roundNumber,
      handNumber: state.handNumber,
      timestamp: Date.now(),
      configVersion: sq.configVersion,
      triggerReason: 'manual_settle',
      bountyPerSquid: cfg.bountyPerSquid,
      mode: cfg.mode,
      multiplierRule: cfg.multiplierRule,
      totalTransferred: transferResult.totalTransferred,
      loserIds: zeroPlayers.map((p) => p.id),
      details,
      transfers: transferResult.transfers,
      zeroSumVerified: transferResult.zeroSumVerified,
    };
    sq.remainingSquids = 0;
    sq.settledRoundNumbers = [...sq.settledRoundNumbers, sq.roundNumber].slice(-50);
    pushSettlementHistory(sq, deadlockSettlement);
    appendSquidLog(
      state,
      `🦑 第 ${sq.roundNumber} 轮无有效参赛者可继续争夺鱿鱼，已按当前持仓零和结清`
    );
  }

  const roundAlreadySettledNow =
    sq.roundNumber > 0 &&
    sq.remainingSquids <= 0 &&
    sq.settledRoundNumbers.includes(sq.roundNumber);
  const activeInHandCount = participants.filter((p) =>
    sq.activeParticipantIds.includes(p.id)
  ).length;
  const roundBecameUnplayable =
    !roundAlreadySettledNow &&
    sq.remainingSquids > 0 &&
    activeInHandCount < 2 &&
    noSquidsEarnedYet;
  const needsNewRound =
    roundWasCleared ||
    roundBecameUnplayable ||
    (roundAlreadySettledNow && sq.config.autoRestartRound);

  if (needsNewRound) {
    startNewSquidRound(state, participants);
  } else if (
    !roundAlreadySettledNow &&
    sq.remainingSquids > 0 &&
    sq.remainingSquids === sq.totalSquidsInRound &&
    noSquidsEarnedYet
  ) {
    let addedAny = false;
    for (const p of participants) {
      if (!sq.activeParticipantIds.includes(p.id)) {
        sq.activeParticipantIds.push(p.id);
        sq.playerSquids[p.id] = 0;
        addedAny = true;
      }
    }
    if (addedAny) {
      sq.roundStartParticipantCount = sq.activeParticipantIds.length;
      const nextPool = computeRoundSquidPool(sq.config, sq.activeParticipantIds.length);
      sq.totalSquidsInRound = nextPool;
      sq.remainingSquids = nextPool;
    }
  }

  // Freeze immutable config snapshot for the entire duration of this hand (F-01)
  sq.handConfigSnapshot = { ...sq.config };
}

function isSevenTwoHoldings(holeCards: TablePlayer['holeCards']): boolean {
  if (holeCards.length !== 2) return false;
  const r1 = Number(holeCards[0].rank);
  const r2 = Number(holeCards[1].rank);
  return (r1 === 7 && r2 === 2) || (r1 === 2 && r2 === 7);
}

function selectSquidRecipients(
  state: TableState,
  cfg: SquidGameConfig,
  eligibleIds: Set<string>
): WinnerInfo[] {
  if (state.winners.length === 0) return [];
  const winnerById = new Map(state.winners.map((w) => [w.playerId, w]));
  const rawMainIds =
    state.mainPotWinnerIds && state.mainPotWinnerIds.length > 0
      ? state.mainPotWinnerIds
      : state.winners.map((w) => w.playerId);

  const mainPotWinners = rawMainIds
    .map((id) => winnerById.get(id))
    .filter((w): w is WinnerInfo => Boolean(w) && eligibleIds.has(w!.playerId));

  if (mainPotWinners.length === 0) {
    return [];
  }
  if (mainPotWinners.length === 1) {
    return mainPotWinners;
  }

  // True split Main Pot
  if (cfg.splitPotRule === 'none') {
    return [];
  }
  const seatMap = new Map(state.players.map((p) => [p.id, p.seatIndex]));
  const seatSpan = Math.max(
    1,
    state.dealerSeatIndex + 1,
    ...state.players.map((p) => p.seatIndex + 1)
  );
  const clockwise = [...mainPotWinners].sort((a, b) => {
    const sa = seatMap.get(a.playerId) ?? 0;
    const sb = seatMap.get(b.playerId) ?? 0;
    const da = (((sa - state.dealerSeatIndex - 1) % seatSpan) + seatSpan) % seatSpan;
    const db = (((sb - state.dealerSeatIndex - 1) % seatSpan) + seatSpan) % seatSpan;
    return da - db;
  });

  if (cfg.splitPotRule === 'all_winners') {
    return clockwise;
  }
  return clockwise[0] ? [clockwise[0]] : [];
}

/**
 * Resolves post-hand 7-2 side bonus, squid allocation, and end-of-round zero-sum settlement.
 * Idempotent per handNumber and roundNumber, using strictly the hand-start `handConfigSnapshot`.
 */
export function applySquidAfterHand(
  state: TableState,
  now: number = Date.now()
): SquidApplyHandResult {
  const sq = state.squidGame;
  const netDeltaByPlayerId: Record<string, number> = {};
  const addDelta = (pid: string, delta: number) => {
    netDeltaByPlayerId[pid] = (netDeltaByPlayerId[pid] ?? 0) + delta;
  };

  if (state.handNumber > 0 && state.handNumber <= sq.lastProcessedHandNumber) {
    return {
      awardedPlayerIds: [],
      settlement: null,
      sevenTwoAward: null,
      netDeltaByPlayerId,
      bubbleContext: null,
    };
  }

  const cfg = sq.handConfigSnapshot ?? (sq.config.enabled ? sq.config : null);
  if (!cfg || !cfg.enabled) {
    return {
      awardedPlayerIds: [],
      settlement: null,
      sevenTwoAward: null,
      netDeltaByPlayerId,
      bubbleContext: null,
    };
  }

  if (state.handNumber > 0) {
    sq.lastProcessedHandNumber = state.handNumber;
  }

  const seatedParticipants = state.players.filter((p) =>
    sq.activeParticipantIds.includes(p.id)
  );
  const preZeroCount = seatedParticipants.filter(
    (p) => (sq.playerSquids[p.id] ?? 0) === 0
  ).length;
  const ctxBefore = computeSquidPlayerContext(
    state,
    state.winners[0]?.playerId ?? seatedParticipants[0]?.id ?? ''
  );
  const bubbleContext: SquidBubbleContext = {
    isBubble:
      sq.remainingSquids > 0 &&
      (preZeroCount <= 2 || sq.remainingSquids <= 2),
    zeroSquidCount: preZeroCount,
    remainingSquids: sq.remainingSquids,
    bountyPerSquid: cfg.bountyPerSquid,
    expectedSquidEvChips: ctxBefore.expectedSquidEvChips,
  };

  // 1. Optional 7-2 Side Bonus (only sole Main Pot winner holding 7-2, auto-reveals cards)
  let sevenTwoAward: SquidSevenTwoAward | null = null;
  const mainIds =
    state.mainPotWinnerIds && state.mainPotWinnerIds.length > 0
      ? state.mainPotWinnerIds
      : state.winners.map((w) => w.playerId);
  if (cfg.sevenTwoBonus > 0 && mainIds.length === 1) {
    const soleMainWinner = state.players.find((p) => p.id === mainIds[0]);
    if (soleMainWinner && isSevenTwoHoldings(soleMainWinner.holeCards)) {
      let collected = 0;
      for (const opp of state.players) {
        if (!opp.inHand || opp.id === soleMainWinner.id) continue;
        const paid = Math.min(Math.max(0, opp.chips), cfg.sevenTwoBonus);
        if (paid > 0) {
          opp.chips -= paid;
          soleMainWinner.chips += paid;
          collected += paid;
          addDelta(opp.id, -paid);
          addDelta(soleMainWinner.id, paid);
        }
      }
      if (collected > 0) {
        soleMainWinner.revealed = true;
        sevenTwoAward = {
          handNumber: state.handNumber,
          playerId: soleMainWinner.id,
          playerName: soleMainWinner.name,
          totalBonus: collected,
        };
        sq.lastSevenTwoWinner = sevenTwoAward;
        appendSquidLog(
          state,
          `🃏 7-2 彩头！${soleMainWinner.name} 亮出 7-2 独赢主池，收取全桌彩头 +${collected}`
        );
      }
    }
  }

  // 2. Award Squids from center pool (strictly to active participants per Main Pot truth table)
  const awardedPlayerIds: string[] = [];
  if (sq.remainingSquids > 0 && state.winners.length > 0) {
    const eligibleSet = new Set(sq.activeParticipantIds);
    const recipients = selectSquidRecipients(state, cfg, eligibleSet);
    const singleCap = cfg.mode === 'standup' || !cfg.allowMultiplePerPlayer;

    for (const w of recipients) {
      if (sq.remainingSquids <= 0) break;
      const curCount = sq.playerSquids[w.playerId] ?? 0;
      if (singleCap && curCount >= 1) continue;

      const nextCount = curCount + 1;
      sq.playerSquids[w.playerId] = nextCount;
      sq.remainingSquids -= 1;
      awardedPlayerIds.push(w.playerId);

      const units = computeWeightedSquidUnits(
        nextCount,
        cfg.multiplierRule,
        cfg.maxMultiplier
      );
      appendSquidLog(
        state,
        `🦑 ${w.playerName} 收获第 ${nextCount} 只鱿鱼（折算 ${units}× · 池余 ${sq.remainingSquids} 只）`
      );
    }

    if (awardedPlayerIds.length === 0) {
      if (recipients.length === 0) {
        const excludedWinners = state.winners.filter(
          (w) => mainIds.includes(w.playerId) && !eligibleSet.has(w.playerId)
        );
        if (excludedWinners.length > 0) {
          appendSquidLog(
            state,
            `🦑 ${excludedWinners.map((w) => w.playerName).join('、')} 本轮中途入座，下轮起参与鱿鱼争夺`
          );
        } else if (mainIds.length > 1 && cfg.splitPotRule === 'none') {
          appendSquidLog(
            state,
            `🦑 主池平分（规则设为平分不发），池余 ${sq.remainingSquids} 只`
          );
        }
      } else if (singleCap) {
        appendSquidLog(
          state,
          `🦑 ${recipients.map((w) => w.playerName).join('、')} 已安全上岸（当前模式每人限 1 只），池余 ${sq.remainingSquids} 只`
        );
      }
    }
  }

  sq.lastAwardedPlayerIds = awardedPlayerIds;
  sq.lastAwardedHandNumber = awardedPlayerIds.length > 0 ? state.handNumber : sq.lastAwardedHandNumber;

  // 3. Check Settlement Trigger & Idempotency
  const participantsNow = state.players.filter((p) =>
    sq.activeParticipantIds.includes(p.id)
  );
  const zeroPlayers = participantsNow.filter((p) => (sq.playerSquids[p.id] ?? 0) === 0);
  const receivers = participantsNow.filter((p) => (sq.playerSquids[p.id] ?? 0) > 0);

  let triggerReason: SquidSettlementRecord['triggerReason'] | null = null;
  if (sq.remainingSquids <= 0) {
    triggerReason = 'pool_exhausted';
  } else if (
    // Heads-up exception keys off the round's STARTING roster, not the current
    // seated count: a round opened 3-handed keeps its single-zero trigger even
    // after mid-round attrition drops participantsNow to 2.
    (cfg.mode === 'standup' || (cfg.endOnSingleZero && sq.roundStartParticipantCount >= 3)) &&
    participantsNow.length >= 2 &&
    zeroPlayers.length === 1
  ) {
    triggerReason = 'single_zero';
  }

  if (!triggerReason || sq.settledRoundNumbers.includes(sq.roundNumber)) {
    return {
      awardedPlayerIds,
      settlement: null,
      sevenTwoAward,
      netDeltaByPlayerId,
      bubbleContext,
    };
  }

  // Mark round settled idempotently
  sq.remainingSquids = 0;
  sq.settledRoundNumbers = [...sq.settledRoundNumbers, sq.roundNumber].slice(-50);

  if (zeroPlayers.length === 0 || receivers.length === 0) {
    const safeDetails: SquidPlayerPayoutDetail[] = participantsNow.map((p) => {
      const cnt = sq.playerSquids[p.id] ?? 0;
      return {
        playerId: p.id,
        playerName: p.name,
        squids: cnt,
        weightedUnits: computeWeightedSquidUnits(cnt, cfg.multiplierRule, cfg.maxMultiplier),
        netChange: 0,
        isLoser: false,
      };
    });
    const settlement: SquidSettlementRecord = {
      roundNumber: sq.roundNumber,
      handNumber: state.handNumber,
      timestamp: now,
      configVersion: sq.configVersion,
      triggerReason,
      bountyPerSquid: cfg.bountyPerSquid,
      mode: cfg.mode,
      multiplierRule: cfg.multiplierRule,
      totalTransferred: 0,
      loserIds: [],
      details: safeDetails,
      transfers: [],
      zeroSumVerified: true,
    };
    pushSettlementHistory(sq, settlement);
    appendSquidLog(state, `🦑 第 ${sq.roundNumber} 轮结束：全员均有鱿鱼，安全上岸免罚！`);
    return {
      awardedPlayerIds,
      settlement,
      sevenTwoAward,
      netDeltaByPlayerId,
      bubbleContext,
    };
  }

  const transferResult = computeProRataZeroSumTransfers({
    payers: zeroPlayers,
    receivers,
    squidCounts: sq.playerSquids,
    config: cfg,
    dealerSeatIndex: state.dealerSeatIndex,
    allSeats: state.players,
    kind: 'squid',
  });

  for (const [pid, delta] of transferResult.netByPlayerId.entries()) {
    const player = state.players.find((p) => p.id === pid);
    if (player && delta !== 0) {
      player.chips = Math.max(0, player.chips + delta);
      addDelta(pid, delta);
    }
  }

  const details: SquidPlayerPayoutDetail[] = participantsNow
    .map((p) => {
      const cnt = sq.playerSquids[p.id] ?? 0;
      return {
        playerId: p.id,
        playerName: p.name,
        squids: cnt,
        weightedUnits: computeWeightedSquidUnits(cnt, cfg.multiplierRule, cfg.maxMultiplier),
        netChange: transferResult.netByPlayerId.get(p.id) ?? 0,
        isLoser: cnt === 0,
        cappedByStack: transferResult.cappedPayers.has(p.id) || undefined,
      };
    })
    .sort((a, b) => b.netChange - a.netChange);

  const settlement: SquidSettlementRecord = {
    roundNumber: sq.roundNumber,
    handNumber: state.handNumber,
    timestamp: now,
    configVersion: sq.configVersion,
    triggerReason,
    bountyPerSquid: cfg.bountyPerSquid,
    mode: cfg.mode,
    multiplierRule: cfg.multiplierRule,
    totalTransferred: transferResult.totalTransferred,
    loserIds: zeroPlayers.map((p) => p.id),
    details,
    transfers: transferResult.transfers,
    zeroSumVerified: transferResult.zeroSumVerified,
  };
  pushSettlementHistory(sq, settlement);

  const loserSummary = details
    .filter((d) => d.isLoser)
    .map((d) => `${d.playerName} (${d.netChange})`)
    .join('、');
  appendSquidLog(
    state,
    `🦑 第 ${sq.roundNumber} 轮鱿鱼结算：${loserSummary} 买单，共赔付 ${transferResult.totalTransferred}`
  );

  return {
    awardedPlayerIds,
    settlement,
    sevenTwoAward,
    netDeltaByPlayerId,
    bubbleContext,
  };
}

/**
 * Handles participant removal cleanly: if an active 0-squid participant leaves mid-round,
 * settles their exit obligation zero-sum against current squid holders before removing them.
 */
export function handleSquidPlayerLeave(
  state: TableState,
  playerId: string,
  now: number = Date.now()
): SquidSettlementRecord | null {
  const sq = state.squidGame;
  const wasParticipant = sq.activeParticipantIds.includes(playerId);
  if (!wasParticipant) {
    delete sq.playerSquids[playerId];
    return null;
  }

  let leaveSettlement: SquidSettlementRecord | null = null;
  const leaver = state.players.find((p) => p.id === playerId);
  const leaverSquids = sq.playerSquids[playerId] ?? 0;

  if (sq.config.enabled && sq.remainingSquids > 0 && leaver && leaverSquids === 0) {
    const receivers = state.players.filter(
      (p) =>
        p.id !== playerId &&
        sq.activeParticipantIds.includes(p.id) &&
        (sq.playerSquids[p.id] ?? 0) > 0
    );
    if (receivers.length > 0) {
      const cfg = sq.handConfigSnapshot ?? sq.config;
      const transferResult = computeProRataZeroSumTransfers({
        payers: [leaver],
        receivers,
        squidCounts: sq.playerSquids,
        config: cfg,
        dealerSeatIndex: state.dealerSeatIndex,
        allSeats: state.players,
        kind: 'leave_forfeit',
      });
      for (const [pid, delta] of transferResult.netByPlayerId.entries()) {
        const target = state.players.find((p) => p.id === pid);
        if (target && delta !== 0) {
          target.chips = Math.max(0, target.chips + delta);
        }
        if (state.playerStats[pid] && delta !== 0) {
          state.playerStats[pid].sessionNetChips =
            (state.playerStats[pid].sessionNetChips ?? 0) + delta;
        }
      }
      const participantsForDetail = [leaver, ...receivers];
      leaveSettlement = {
        roundNumber: sq.roundNumber,
        handNumber: state.handNumber,
        timestamp: now,
        configVersion: sq.configVersion,
        triggerReason: 'player_leave',
        bountyPerSquid: cfg.bountyPerSquid,
        mode: cfg.mode,
        multiplierRule: cfg.multiplierRule,
        totalTransferred: transferResult.totalTransferred,
        loserIds: [leaver.id],
        details: participantsForDetail.map((p) => {
          const cnt = sq.playerSquids[p.id] ?? 0;
          return {
            playerId: p.id,
            playerName: p.name,
            squids: cnt,
            weightedUnits: computeWeightedSquidUnits(cnt, cfg.multiplierRule, cfg.maxMultiplier),
            netChange: transferResult.netByPlayerId.get(p.id) ?? 0,
            isLoser: p.id === leaver.id,
            cappedByStack: transferResult.cappedPayers.has(p.id) || undefined,
          };
        }),
        transfers: transferResult.transfers,
        zeroSumVerified: transferResult.zeroSumVerified,
      };
      pushSettlementHistory(sq, leaveSettlement);
      appendSquidLog(
        state,
        `🦑 ${leaver.name} 中途离桌，已结清当前 0 鱿鱼义务 ${transferResult.totalTransferred}`
      );
    }
  }

  sq.activeParticipantIds = sq.activeParticipantIds.filter((id) => id !== playerId);
  delete sq.playerSquids[playerId];
  return leaveSettlement;
}

export function handleSquidPlayerRebind(
  state: TableState,
  oldId: string,
  newId: string
): void {
  const sq = state.squidGame;
  sq.activeParticipantIds = sq.activeParticipantIds.map((id) =>
    id === oldId ? newId : id
  );
  if (sq.playerSquids[oldId] !== undefined) {
    sq.playerSquids[newId] = sq.playerSquids[oldId];
    delete sq.playerSquids[oldId];
  }
  sq.lastAwardedPlayerIds = sq.lastAwardedPlayerIds.map((id) =>
    id === oldId ? newId : id
  );
}

/**
 * Generates an exact settlement preview using the identical server zero-sum engine,
 * bound to real seated players & stacks (or synthetic N-player preview when in lobby).
 */
export function simulateSquidSettlementPreview(params: {
  config: SquidGameConfig;
  players: SettlementParticipantLike[];
  currentSquids?: Record<string, number>;
  roundStartParticipantCount?: number;
  dealerSeatIndex?: number;
  configVersion?: number;
  roundNumber?: number;
}): SquidSettlementRecord {
  const {
    config,
    players,
    currentSquids,
    roundStartParticipantCount,
    dealerSeatIndex = 0,
    configVersion = 1,
    roundNumber = 1,
  } = params;

  const sorted = [...players].sort((a, b) => a.seatIndex - b.seatIndex);
  const effectiveStartCount =
    typeof roundStartParticipantCount === 'number' && roundStartParticipantCount >= 2
      ? Math.floor(roundStartParticipantCount)
      : sorted.length;
  // Mirror the engine's settlement trigger (applySquidAfterHand): heads-up rounds
  // (2 or fewer at round start) with non-standup modes only settle on pool exhaustion.
  const previewTriggerReason: SquidSettlementRecord['triggerReason'] =
    config.mode === 'standup' || (config.endOnSingleZero && effectiveStartCount >= 3)
      ? 'single_zero'
      : 'pool_exhausted';
  if (sorted.length < 2) {
    return {
      roundNumber,
      handNumber: 0,
      timestamp: 0,
      configVersion,
      triggerReason: previewTriggerReason,
      bountyPerSquid: config.bountyPerSquid,
      mode: config.mode,
      multiplierRule: config.multiplierRule,
      totalTransferred: 0,
      loserIds: [],
      details: [],
      transfers: [],
      zeroSumVerified: true,
    };
  }

  const squidMap: Record<string, number> = {};
  const hasRealProgress =
    Boolean(currentSquids) &&
    sorted.some((p) => (currentSquids?.[p.id] ?? 0) > 0) &&
    sorted.some((p) => (currentSquids?.[p.id] ?? 0) === 0);

  if (hasRealProgress && currentSquids) {
    for (const p of sorted) {
      squidMap[p.id] = Math.max(0, Math.floor(currentSquids[p.id] ?? 0));
    }
  } else {
    // Representative single-zero preview across the actual table size
    const pool = computeRoundSquidPool(config, sorted.length);
    const singleCap = config.mode === 'standup' || !config.allowMultiplePerPlayer;
    for (const p of sorted) squidMap[p.id] = 0;

    const winners = sorted.slice(0, sorted.length - 1);
    let left = pool;
    for (const w of winners) {
      if (left <= 0) break;
      squidMap[w.id] = 1;
      left -= 1;
    }
    if (!singleCap && left > 0 && winners.length > 0) {
      let idx = 0;
      while (left > 0) {
        const w = winners[idx % winners.length];
        squidMap[w.id] += 1;
        left -= 1;
        idx += 1;
      }
    }
  }

  const payers = sorted.filter((p) => (squidMap[p.id] ?? 0) === 0);
  const receivers = sorted.filter((p) => (squidMap[p.id] ?? 0) > 0);
  const res = computeProRataZeroSumTransfers({
    payers,
    receivers,
    squidCounts: squidMap,
    config,
    dealerSeatIndex,
    allSeats: sorted,
    kind: 'squid',
  });

  const details: SquidPlayerPayoutDetail[] = sorted
    .map((p) => {
      const cnt = squidMap[p.id] ?? 0;
      return {
        playerId: p.id,
        playerName: p.name,
        squids: cnt,
        weightedUnits: computeWeightedSquidUnits(
          cnt,
          config.multiplierRule,
          config.maxMultiplier
        ),
        netChange: res.netByPlayerId.get(p.id) ?? 0,
        isLoser: cnt === 0,
        cappedByStack: res.cappedPayers.has(p.id) || undefined,
      };
    })
    .sort((a, b) => b.netChange - a.netChange);

  return {
    roundNumber,
    handNumber: 0,
    timestamp: 0,
    configVersion,
    triggerReason: previewTriggerReason,
    bountyPerSquid: config.bountyPerSquid,
    mode: config.mode,
    multiplierRule: config.multiplierRule,
    totalTransferred: res.totalTransferred,
    loserIds: payers.map((p) => p.id),
    details,
    transfers: res.transfers,
    zeroSumVerified: res.zeroSumVerified,
  };
}

/**
 * Computes Squid Game ICM / expected net bounty EV metrics for a player
 * (used by Bot AI, Chat & Hand Review).
 */
export function computeSquidPlayerContext(
  state: TableState,
  playerId: string
): SquidPlayerContext {
  const sq = state.squidGame;
  const cfg = sq?.handConfigSnapshot ?? sq?.config;
  if (!sq || !cfg || !cfg.enabled || sq.remainingSquids <= 0) {
    return {
      enabled: Boolean(cfg?.enabled),
      isActiveRound: false,
      playerSquids: sq?.playerSquids[playerId] ?? 0,
      weightedUnits: 0,
      nextSquidMarginalUnits: 0,
      zeroSquidCount: 0,
      remainingSquids: 0,
      totalParticipants: 0,
      isBubble: false,
      potentialLossChips: 0,
      impliedBountyChips: 0,
      expectedSquidEvChips: 0,
      desperation: 0,
      hunterDrive: 0,
      hasDesperateOpponentInHand: false,
    };
  }

  const participants = state.players.filter((p) =>
    sq.activeParticipantIds.includes(p.id)
  );
  const totalParticipants = participants.length;
  const zeroPlayers = participants.filter((p) => (sq.playerSquids[p.id] ?? 0) === 0);
  const zeroSquidCount = zeroPlayers.length;
  const playerSquids = sq.playerSquids[playerId] ?? 0;
  const selfPlayer = state.players.find((p) => p.id === playerId);
  const selfStack = Math.max(0, selfPlayer?.chips ?? 0);

  const weightedUnits = computeWeightedSquidUnits(
    playerSquids,
    cfg.multiplierRule,
    cfg.maxMultiplier
  );
  const nextSquidMarginalUnits = computeNextSquidMarginalUnits(
    playerSquids,
    cfg.multiplierRule,
    cfg.maxMultiplier
  );

  let totalWeightedInTable = 0;
  for (const p of participants) {
    totalWeightedInTable += computeWeightedSquidUnits(
      sq.playerSquids[p.id] ?? 0,
      cfg.multiplierRule,
      cfg.maxMultiplier
    );
  }
  const rawPotentialLoss =
    playerSquids === 0 ? totalWeightedInTable * cfg.bountyPerSquid : 0;
  const potentialLossChips = Math.min(selfStack, rawPotentialLoss);

  // Compute average opponent short-stack cap factor for realistic expected net EV
  const maxZeroOppStack = zeroPlayers
    .filter((p) => p.id !== playerId)
    .reduce((acc, p) => Math.max(acc, Math.max(0, p.chips)), 0);

  const isBubble = zeroSquidCount <= 2 || sq.remainingSquids <= 2;
  const bb = Math.max(1, state.bigBlind);
  const bountyInBB = cfg.bountyPerSquid / bb;
  const stakeScale = Math.max(0.75, Math.min(1.25, 0.8 + bountyInBB * 0.08));

  let desperation = 0;
  if (playerSquids === 0) {
    const baseDesp =
      zeroSquidCount <= 2
        ? 0.95
        : zeroSquidCount === 3
          ? 0.6
          : sq.remainingSquids <= 3
            ? 0.65
            : 0.28;
    desperation = Math.min(1, baseDesp * stakeScale);
  }

  let hunterDrive = 0;
  const canWinMore = cfg.mode !== 'standup' && cfg.allowMultiplePerPlayer;
  if (playerSquids >= 1 && canWinMore && sq.remainingSquids > 0) {
    hunterDrive = Math.min(
      1,
      (0.22 + (nextSquidMarginalUnits - 1) * 0.2 + (zeroSquidCount >= 2 ? 0.12 : 0)) *
        stakeScale
    );
  }

  // Expected Net Squid EV (accounts for probability of triggering settlement, short-stack caps, and multi-zero split)
  let impliedBountyChips = 0;
  let expectedSquidEvChips = 0;
  if (playerSquids === 0) {
    const savedLossShare = potentialLossChips / Math.max(1, zeroSquidCount);
    const marginalGain = Math.min(
      maxZeroOppStack > 0 ? maxZeroOppStack : cfg.bountyPerSquid * nextSquidMarginalUnits,
      cfg.bountyPerSquid * nextSquidMarginalUnits
    );
    const triggerProb = zeroSquidCount <= 2 ? 0.85 : 1 / Math.max(1, zeroSquidCount);
    impliedBountyChips = savedLossShare + marginalGain * Math.max(0, zeroSquidCount - 1) * 0.45;
    expectedSquidEvChips = Math.round(
      (savedLossShare + marginalGain * 0.5) * triggerProb
    );
  } else if (canWinMore && sq.remainingSquids > 0) {
    const cappedMarginal = Math.min(
      maxZeroOppStack > 0 ? maxZeroOppStack : cfg.bountyPerSquid * nextSquidMarginalUnits,
      cfg.bountyPerSquid * nextSquidMarginalUnits
    );
    const settleSurvivalProb = zeroSquidCount >= 2 ? 0.55 : 0.35;
    impliedBountyChips = cappedMarginal * Math.max(1, zeroSquidCount) * 0.55;
    expectedSquidEvChips = Math.round(cappedMarginal * settleSurvivalProb);
  }

  const hasDesperateOpponentInHand = state.players.some(
    (p) =>
      p.inHand &&
      !p.folded &&
      p.id !== playerId &&
      (sq.playerSquids[p.id] ?? 0) === 0 &&
      zeroSquidCount <= 3
  );

  return {
    enabled: true,
    isActiveRound: true,
    playerSquids,
    weightedUnits,
    nextSquidMarginalUnits,
    zeroSquidCount,
    remainingSquids: sq.remainingSquids,
    totalParticipants,
    isBubble,
    potentialLossChips,
    impliedBountyChips,
    expectedSquidEvChips,
    desperation,
    hunterDrive,
    hasDesperateOpponentInHand,
  };
}
