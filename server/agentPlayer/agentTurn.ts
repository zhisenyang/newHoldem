import type { TableState } from '../../src/shared/types';

export function getCurrentTurnPlayer(state: TableState) {
  if (!state.currentTurnPlayerId) return null;
  return (
    state.players.find((p) => p.id === state.currentTurnPlayerId) ?? null
  );
}

export function isAgentCurrentTurn(state: TableState): boolean {
  const player = getCurrentTurnPlayer(state);
  return Boolean(player?.isAgent);
}

/**
 * Agent turns have no turn timer. The engine still arms a deadline when it
 * advances the turn, so every state broadcast normalizes it away before the
 * client or watchdog can observe it.
 */
export function normalizeAgentTurnDeadline(state: TableState): void {
  if (isAgentCurrentTurn(state)) {
    state.turnDeadline = null;
  }
}

/**
 * Single predicate shared by the server watchdog. Agent players never time out
 * automatically; only human seats (and legacy GTO bots) are eligible.
 */
export function shouldTurnWatchdogAct(
  state: TableState,
  now: number,
): boolean {
  if (state.phase === 'waiting' || state.phase === 'showdown') return false;
  if (!state.currentTurnPlayerId || !state.turnDeadline) return false;
  if (now < state.turnDeadline) return false;
  const turnPlayer = getCurrentTurnPlayer(state);
  if (!turnPlayer) return false;
  if (turnPlayer.isAgent) return false;
  return true;
}
