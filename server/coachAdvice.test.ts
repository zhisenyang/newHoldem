import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPlayerToTable,
  applyPlayerAction,
  createTableState,
  getAvailableActions,
  sanitizeTableForPlayer,
  startNewHand,
} from '../src/shared/pokerEngine';
import { computeGtoCoachAdvice } from './coachAdvice';

function setupHeadsUp() {
  const state = createTableState(
    'COACH_TEST',
    10,
    20,
    2000,
    30,
    true,
    false,
    'cash',
    { coachMode: true },
  );
  addPlayerToTable(state, { id: 'p0', name: 'Hero' });
  addPlayerToTable(state, { id: 'p1', name: 'Villain' });
  assert.equal(
    startNewHand(state, () => 0.5, 1_000_000, { stepAllIn: true }).ok,
    true,
  );
  assert.equal(state.currentTurnPlayerId, 'p0');
  const hero = state.players.find((p) => p.id === 'p0')!;
  hero.holeCards = [
    { suit: 'spades', rank: 14 },
    { suit: 'hearts', rank: 14 },
  ];
  return state;
}

test('computeGtoCoachAdvice returns exact preflop GTO options only for the acting player', () => {
  const state = setupHeadsUp();
  const advice = computeGtoCoachAdvice(state, 'p0');
  assert.ok(advice);
  assert.equal(advice!.street, 'preflop');
  assert.equal(advice!.canonicalHand, 'AA');
  assert.equal(advice!.recommendedAction, 'raise');
  assert.ok(advice!.options.length >= 2);
  assert.ok(
    advice!.options.every((opt) => typeof opt.frequencyPct === 'number'),
  );
  const raiseOpt = advice!.options.find((opt) => opt.action === 'raise');
  assert.ok(raiseOpt);
  assert.equal(raiseOpt!.recommended, true);
  assert.ok((raiseOpt!.frequencyPct ?? 0) > 0);
  assert.ok(advice!.sizing);
  const available = getAvailableActions(state, 'p0')!;
  assert.equal(advice!.sizing!.minRaiseTo, available.minRaiseTo);
  assert.equal(advice!.sizing!.maxRaiseTo, available.maxRaiseTo);
  assert.ok(advice!.sizing!.suggestedTo !== undefined);
  assert.ok(
    advice!.sizing!.suggestedTo! >= advice!.sizing!.minRaiseTo &&
      advice!.sizing!.suggestedTo! <= advice!.sizing!.maxRaiseTo,
  );

  // Not this player's turn -> no advice leak.
  assert.equal(computeGtoCoachAdvice(state, 'p1'), null);
  // Coach mode off -> no advice.
  state.coachMode = false;
  assert.equal(computeGtoCoachAdvice(state, 'p0'), null);
  state.coachMode = true;

  // Base sanitize output keeps per-viewer coach advice empty; server enriches only the viewer.
  const view = sanitizeTableForPlayer(state, 'p0');
  assert.equal(view.coachMode, true);
  assert.equal(view.myGtoCoach, null);
  assert.equal(
    view.players.find((p) => p.id === 'p1')?.holeCards,
    null,
  );
});

test('computeGtoCoachAdvice follows turn changes and is deterministic postflop', () => {
  const state = setupHeadsUp();
  assert.equal(
    applyPlayerAction(state, 'p0', { type: 'call' }, 1_000_001, {
      stepAllIn: true,
    }).ok,
    true,
  );
  assert.equal(state.currentTurnPlayerId, 'p1');
  assert.equal(computeGtoCoachAdvice(state, 'p0'), null);
  const preflopVillain = computeGtoCoachAdvice(state, 'p1');
  assert.ok(preflopVillain);
  assert.equal(preflopVillain!.street, 'preflop');

  assert.equal(
    applyPlayerAction(state, 'p1', { type: 'check' }, 1_000_002, {
      stepAllIn: true,
    }).ok,
    true,
  );
  assert.equal(state.phase, 'flop');
  assert.equal(state.currentTurnPlayerId, 'p1');

  // Deterministic strong postflop spot.
  const villain = state.players.find((p) => p.id === 'p1')!;
  villain.holeCards = [
    { suit: 'spades', rank: 14 },
    { suit: 'clubs', rank: 14 },
  ];
  state.communityCards = [
    { suit: 'clubs', rank: 2 },
    { suit: 'diamonds', rank: 7 },
    { suit: 'hearts', rank: 9 },
  ];

  const first = computeGtoCoachAdvice(state, 'p1');
  const second = computeGtoCoachAdvice(state, 'p1');
  assert.deepEqual(second, first);
  assert.ok(first);
  assert.equal(first!.street, 'flop');
  assert.equal(first!.canonicalHand, 'AA');
  assert.ok(first!.options.every((opt) => opt.frequencyPct === null));
  assert.ok(first!.options.some((opt) => opt.recommended));

  const available = getAvailableActions(state, 'p1')!;
  for (const opt of first!.options) {
    if (opt.action === 'check') assert.equal(available.canCheck, true);
    if (opt.action === 'call') assert.equal(available.canCall, true);
    if (opt.action === 'fold') assert.equal(available.canFold, true);
    if (opt.action === 'bet') {
      assert.equal(available.isOpeningBet && available.canRaise, true);
    }
    if (opt.action === 'raise') {
      assert.equal(available.canRaise, true);
    }
  }
  assert.ok(first!.sizing);
  assert.equal(first!.sizing!.minRaiseTo, available.minRaiseTo);
  assert.equal(first!.sizing!.maxRaiseTo, available.maxRaiseTo);
  if (first!.sizing!.suggestedTo !== undefined) {
    assert.ok(
      first!.sizing!.suggestedTo >= available.minRaiseTo &&
        first!.sizing!.suggestedTo <= available.maxRaiseTo,
    );
  }
});
