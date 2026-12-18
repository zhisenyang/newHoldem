import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPlayerToTable,
  advanceTournamentLevel,
  createTableState,
  startNewHand,
} from './pokerEngine';
import {
  getNextTournamentLevel,
  getTournamentLevel,
  listTournamentLevels,
  TOURNAMENT_STARTING_CHIPS,
} from './tournament';

test('tournament level durations scale with configurable base time', () => {
  const base = 10 * 60;
  const expected = [
    [1, 600],
    [2, 600],
    [3, 480],
    [4, 480],
    [5, 360],
    [6, 360],
    [7, 300],
    [8, 240],
    [10, 240],
  ] as const;
  for (const [level, duration] of expected) {
    assert.equal(getTournamentLevel(level, base).durationSec, duration);
  }
});

test('tournament hand start uses configured base duration for the first level clock', () => {
  const state = createTableState(
    'TOURNEY_BASE10',
    100,
    200,
    TOURNAMENT_STARTING_CHIPS,
    30,
    false,
    false,
    'tournament',
    { tournamentBaseDurationSec: 10 * 60 },
  );
  addPlayerToTable(state, { id: 'a', name: '甲' });
  addPlayerToTable(state, { id: 'b', name: '乙' });
  const t0 = 9_000_000;
  assert.equal(startNewHand(state, () => 0.5, t0, { stepAllIn: true }).ok, true);
  assert.equal(state.tournamentLevelEndsAt, t0 + 10 * 60 * 1000);
  const adv = advanceTournamentLevel(state, t0 + 10 * 60 * 1000);
  assert.equal(adv.ok, true);
  assert.equal(
    state.tournamentLevelEndsAt,
    t0 + 20 * 60 * 1000,
  );
});

test('tournament blind structure follows anchors and doubles after level 7', () => {
  const expected = [
    [1, 100, 200, 25 * 60],
    [2, 200, 400, 25 * 60],
    [3, 400, 800, 20 * 60],
    [4, 1000, 2000, 20 * 60],
    [5, 2000, 4000, 15 * 60],
    [6, 4000, 8000, 15 * 60],
    [7, 10000, 20000, 12 * 60],
    [8, 20000, 40000, 10 * 60],
    [9, 40000, 80000, 10 * 60],
    [10, 80000, 160000, 10 * 60],
  ] as const;
  for (const [level, sb, bb, dur] of expected) {
    const info = getTournamentLevel(level);
    assert.deepEqual(
      [info.level, info.smallBlind, info.bigBlind, info.durationSec],
      [level, sb, bb, dur],
    );
  }
  assert.deepEqual(getNextTournamentLevel(7), getTournamentLevel(8));
  assert.equal(listTournamentLevels(10).length, 10);
});

test('tournament hand start starts the level clock and advance queues blinds mid-hand', () => {
  const state = createTableState(
    'TOURNEY_TEST',
    100,
    200,
    TOURNAMENT_STARTING_CHIPS,
    30,
    false,
    false,
    'tournament',
  );
  addPlayerToTable(state, { id: 'p1', name: '甲' });
  addPlayerToTable(state, { id: 'p2', name: '乙' });
  assert.equal(state.gameMode, 'tournament');
  assert.equal(state.tournamentLevel, 1);
  assert.equal(state.tournamentLevelEndsAt, null);

  const t0 = 5_000_000;
  const started = startNewHand(state, () => 0.5, t0, { stepAllIn: true });
  assert.equal(started.ok, true);
  assert.equal(state.phase, 'preflop');
  assert.equal(state.tournamentLevelStartedAt, t0);
  assert.equal(state.tournamentLevelEndsAt, t0 + 25 * 60 * 1000);

  // Level 1 ends mid-hand: next level is queued for the next hand only.
  const advanced = advanceTournamentLevel(state, t0 + 25 * 60 * 1000);
  assert.equal(advanced.ok, true);
  assert.equal(state.tournamentLevel, 2);
  assert.equal(state.smallBlind, 100);
  assert.equal(state.bigBlind, 200);
  assert.deepEqual(state.pendingBlinds, { smallBlind: 200, bigBlind: 400 });
  assert.equal(
    state.tournamentLevelEndsAt,
    t0 + 50 * 60 * 1000,
  );

  // Finish hand, then next hand applies the queued level blinds.
  state.phase = 'showdown';
  state.currentTurnPlayerId = null;
  const next = startNewHand(state, () => 0.5, t0 + 30 * 60 * 1000, {
    stepAllIn: true,
  });
  assert.equal(next.ok, true);
  assert.equal(state.smallBlind, 200);
  assert.equal(state.bigBlind, 400);
  assert.equal(state.pendingBlinds, null);
  // Clock was already running, so starting the next hand keeps its deadline.
  assert.equal(state.tournamentLevelEndsAt, t0 + 50 * 60 * 1000);

  // Advancing between hands applies immediately.
  state.phase = 'showdown';
  const between = advanceTournamentLevel(state, t0 + 50 * 60 * 1000);
  assert.equal(between.ok, true);
  assert.equal(state.tournamentLevel, 3);
  assert.equal(state.smallBlind, 400);
  assert.equal(state.bigBlind, 800);
  assert.equal(state.pendingBlinds, null);
});

test('advanceTournamentLevel is a no-op for cash rooms', () => {
  const state = createTableState('CASH_TEST', 10, 20, 2000);
  const res = advanceTournamentLevel(state, 1000);
  assert.equal(res.ok, false);
  assert.equal(state.tournamentLevel, 1);
});
