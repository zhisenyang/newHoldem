import { getAvailableActions } from '../src/shared/pokerEngine';
import type {
  GtoCoachAdvice,
  GtoCoachOption,
  GtoCoachSizing,
  TableState,
} from '../src/shared/types';
import { resolveGtoPosition } from './botAi';
import { evaluateGtoSpot } from './gtoCoach';

function hashSpotKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resolveRecommendedAction(
  reportAction: 'raise' | 'call' | 'check' | 'fold',
  available: NonNullable<ReturnType<typeof getAvailableActions>>,
): GtoCoachOption['action'] {
  if (reportAction === 'raise') {
    if (available.canRaise) return available.isOpeningBet ? 'bet' : 'raise';
    if (available.canCall) return 'call';
    if (available.canCheck) return 'check';
    return 'fold';
  }
  if (reportAction === 'call') {
    if (available.canCall) return 'call';
    if (available.canCheck) return 'check';
    return 'fold';
  }
  if (reportAction === 'check') {
    if (available.canCheck) return 'check';
    if (available.canCall) return 'call';
    return 'fold';
  }
  return 'fold';
}

/**
 * Computes the current GTO recommendation for a specific player.
 * Only returns advice when coach mode is on, the hand is active and it is
 * that player's turn. Uses only the player's own hole cards + public state.
 */
export function computeGtoCoachAdvice(
  state: TableState,
  playerId: string,
): GtoCoachAdvice | null {
  if (!state.coachMode) return null;
  if (
    state.phase === 'waiting' ||
    state.phase === 'showdown' ||
    state.allInRunout
  ) {
    return null;
  }
  if (state.currentTurnPlayerId !== playerId) return null;
  const player = state.players.find((p) => p.id === playerId);
  if (
    !player ||
    player.isBot ||
    !player.inHand ||
    player.folded ||
    player.holeCards.length !== 2
  ) {
    return null;
  }
  const available = getAvailableActions(state, playerId);
  if (!available) return null;

  const opponents = state.players.filter(
    (p) => p.inHand && !p.folded && p.id !== playerId,
  );
  const opponentStacks = opponents.map((p) => p.chips + p.currentBet);
  const heroTotal = player.chips + player.currentBet;
  const effectiveStack = Math.max(
    state.bigBlind,
    Math.min(
      heroTotal,
      opponentStacks.length > 0 ? Math.max(...opponentStacks) : heroTotal,
    ),
  );
  const toCall = Math.max(0, state.currentBet - player.currentBet);
  const streetRaiseActions = state.currentHandActions.filter(
    (a) =>
      a.street === state.phase &&
      (a.actionType === 'raise' ||
        a.actionType === 'bet' ||
        a.actionType === 'allin'),
  ).length;
  const facingRaises =
    state.phase === 'preflop'
      ? state.currentBet > state.bigBlind
        ? Math.max(1, streetRaiseActions)
        : 0
      : Math.max(0, streetRaiseActions);

  const rngKey = [
    state.handNumber,
    state.phase,
    state.pot,
    state.currentBet,
    state.currentHandActions.length,
    playerId,
    heroTotal,
    player.holeCards.map((c) => `${c.rank}${c.suit}`).join(','),
    state.communityCards.map((c) => `${c.rank}${c.suit}`).join(','),
  ].join('|');

  const report = evaluateGtoSpot({
    holeCards: player.holeCards,
    communityCards: state.communityCards,
    position: resolveGtoPosition(state, player.seatIndex),
    pot: Math.max(state.pot, state.bigBlind),
    toCall,
    effectiveStack,
    bigBlind: state.bigBlind,
    opponents: Math.max(1, opponents.length),
    facingRaises,
    rng: mulberry32(hashSpotKey(rngKey)),
  });
  if (!report.ok) return null;

  const canRaise = available.canRaise;
  const suggestedRaw =
    report.recommendedSizeBB != null
      ? Math.round(report.recommendedSizeBB * state.bigBlind)
      : null;
  const suggestedTo =
    canRaise && suggestedRaw != null
      ? Math.max(
          available.minRaiseTo,
          Math.min(available.maxRaiseTo, suggestedRaw),
        )
      : undefined;

  const raiseVerb = available.isOpeningBet ? '下注' : '加注至';
  const raiseLabel =
    suggestedTo !== undefined
      ? `${raiseVerb} ${suggestedTo}`
      : available.isOpeningBet
        ? '下注'
        : '加注';
  const raiseActionType: 'bet' | 'raise' = available.isOpeningBet
    ? 'bet'
    : 'raise';
  const recAction = resolveRecommendedAction(
    report.recommendedAction,
    available,
  );
  const sizing: GtoCoachSizing | null = canRaise
    ? {
        minRaiseTo: available.minRaiseTo,
        maxRaiseTo: available.maxRaiseTo,
        ...(suggestedTo !== undefined ? { suggestedTo } : {}),
      }
    : null;

  const options: GtoCoachOption[] = [];
  if (report.street === 'preflop' && report.preflopMix) {
    const mix = report.preflopMix;
    const pct = (value: number) => Math.max(0, Math.round(value * 100));
    if (available.canCheck) {
      options.push({
        action: 'check',
        label: '过牌',
        frequencyPct: pct(mix.call),
        recommended: recAction === 'check',
      });
    } else if (available.canCall) {
      options.push({
        action: 'call',
        label:
          available.callAmount > 0
            ? `跟注 ${available.callAmount}`
            : '跟注',
        frequencyPct: pct(mix.call),
        recommended: recAction === 'call',
      });
    }
    if (canRaise) {
      options.push({
        action: raiseActionType,
        label: raiseLabel,
        frequencyPct: pct(mix.raise),
        recommended: recAction === 'raise' || recAction === 'bet',
        ...(suggestedTo !== undefined ? { sizingTo: suggestedTo } : {}),
      });
    }
    if (available.canFold) {
      options.push({
        action: 'fold',
        label: '弃牌',
        frequencyPct: pct(mix.fold),
        recommended: recAction === 'fold',
      });
    }
  } else {
    if (available.canCheck) {
      options.push({
        action: 'check',
        label: '过牌',
        frequencyPct: null,
        recommended: recAction === 'check',
      });
    } else if (available.canCall) {
      options.push({
        action: 'call',
        label:
          available.callAmount > 0
            ? `跟注 ${available.callAmount}`
            : '跟注',
        frequencyPct: null,
        recommended: recAction === 'call',
      });
    }
    if (canRaise) {
      options.push({
        action: raiseActionType,
        label: raiseLabel,
        frequencyPct: null,
        recommended: recAction === 'raise' || recAction === 'bet',
        ...(suggestedTo !== undefined ? { sizingTo: suggestedTo } : {}),
      });
    }
    if (available.canFold) {
      options.push({
        action: 'fold',
        label: '弃牌',
        frequencyPct: null,
        recommended: recAction === 'fold',
      });
    }
  }

  if (options.length === 0) return null;
  // Put the recommended option first for quick scanning.
  options.sort(
    (a, b) => Number(b.recommended) - Number(a.recommended),
  );
  const recommendedOption =
    options.find((o) => o.recommended) ?? options[0];

  return {
    street: report.street,
    position: report.position,
    canonicalHand: report.canonicalHand,
    recommendedAction: recommendedOption.action,
    recommendedLabel: recommendedOption.label,
    options,
    effectiveStackBB: report.effectiveStackBB,
    potOddsPct: Number((report.potOdds * 100).toFixed(1)),
    equityPct:
      report.equity != null
        ? Number((report.equity * 100).toFixed(1))
        : null,
    rationale: report.rationale,
    sizing,
  };
}
