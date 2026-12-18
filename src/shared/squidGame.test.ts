import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPlayerToTable,
  applyPlayerAction,
  createTableState,
  rebindPlayerIdInTable,
  removePlayerFromTable,
  startNewHand,
} from './pokerEngine';
import {
  applySquidAfterHand,
  computeProRataZeroSumTransfers,
  computeWeightedSquidUnits,
  simulateSquidSettlementPreview,
  updateTableSquidConfig,
} from './squidGame';
import type { SquidSettlementRecord } from './types';

function playFoldHandToWinner(
  state: ReturnType<typeof createTableState>,
  winnerId: string,
  nowBase: number
): void {
  const started = startNewHand(state, () => 0.4, nowBase);
  assert.equal(started.ok, true);

  let step = 0;
  while (state.phase !== 'showdown' && state.currentTurnPlayerId && step < 40) {
    const actor = state.currentTurnPlayerId;
    step += 1;
    if (actor === winnerId) {
      const res = applyPlayerAction(
        state,
        actor,
        { type: 'raise', amount: Math.max(state.currentBet + state.minRaise, state.bigBlind * 5) },
        nowBase + step * 10
      );
      if (!res.ok) {
        const chk = applyPlayerAction(state, actor, { type: 'check' }, nowBase + step * 10);
        if (!chk.ok) {
          applyPlayerAction(state, actor, { type: 'call' }, nowBase + step * 10);
        }
      }
    } else {
      const res = applyPlayerAction(
        state,
        actor,
        { type: 'fold' },
        nowBase + step * 10
      );
      assert.equal(res.ok, true);
    }
  }
  assert.equal(state.phase, 'showdown');
}

test('computeWeightedSquidUnits handles flat, linear, and capped doubling rules accurately', () => {
  assert.equal(computeWeightedSquidUnits(0, 'double', 8), 0);
  assert.equal(computeWeightedSquidUnits(3, 'flat', 8), 3);
  assert.equal(computeWeightedSquidUnits(3, 'linear', 8), 6); // 1 + 2 + 3
  assert.equal(computeWeightedSquidUnits(3, 'double', 8), 7); // 1 + 2 + 4
  assert.equal(computeWeightedSquidUnits(5, 'double', 8), 23); // 1 + 2 + 4 + 8 + 8 (capped)
});

test('progressive double-multiplier Squid Game settles zero-sum on single_zero and auto-restarts round', () => {
  const table = createTableState('SQUID_PROG', 10, 20, 5000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 50,
    multiplierRule: 'double',
    maxMultiplier: 8,
    squidCountPreset: 'n_plus_3',
    endOnSingleZero: true,
    autoRestartRound: true,
  });

  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 5000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 5000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 5000 });

  // Hand 1: p0 wins 1st squid (1 unit)
  playFoldHandToWinner(table, 'p0', 1000);
  assert.equal(table.squidGame.roundNumber, 1);
  assert.equal(table.squidGame.totalSquidsInRound, 6); // 3 + 3
  assert.equal(table.squidGame.playerSquids['p0'], 1);
  assert.equal(table.squidGame.remainingSquids, 5);
  assert.equal(table.squidGame.lastSettlement, null);

  // Hand 2: p0 wins 2nd squid (1 + 2 = 3 units)
  playFoldHandToWinner(table, 'p0', 2000);
  assert.equal(table.squidGame.playerSquids['p0'], 2);
  assert.equal(table.squidGame.remainingSquids, 4);
  assert.equal(table.squidGame.lastSettlement, null);

  // Hand 3: p1 wins 1st squid (1 unit) -> only p2 has 0 squids -> single_zero settlement!
  const chipsBeforeP0 = table.players.find((p) => p.id === 'p0')!.chips;
  const chipsBeforeP1 = table.players.find((p) => p.id === 'p1')!.chips;
  const chipsBeforeP2 = table.players.find((p) => p.id === 'p2')!.chips;
  const totalChipsBefore = chipsBeforeP0 + chipsBeforeP1 + chipsBeforeP2;

  playFoldHandToWinner(table, 'p1', 3000);
  const settlement = table.squidGame.lastSettlement as SquidSettlementRecord | null;
  if (!settlement) throw new Error('Expected single_zero settlement after p1 got first squid');
  assert.equal(settlement.triggerReason, 'single_zero');
  // p0 has 2 squids -> double units = 1 + 2 = 3 -> 3 * 50 = 150
  // p1 has 1 squid -> double units = 1 -> 1 * 50 = 50
  // p2 pays 200 total
  assert.equal(settlement.totalTransferred, 200);
  assert.deepEqual(settlement.loserIds, ['p2']);
  const p0Detail = settlement.details.find((d) => d.playerId === 'p0')!;
  const p1Detail = settlement.details.find((d) => d.playerId === 'p1')!;
  const p2Detail = settlement.details.find((d) => d.playerId === 'p2')!;
  assert.equal(p0Detail.netChange, 150);
  assert.equal(p1Detail.netChange, 50);
  assert.equal(p2Detail.netChange, -200);

  const totalChipsAfter = table.players.reduce((sum, p) => sum + p.chips, 0);
  assert.equal(totalChipsAfter, totalChipsBefore, 'Squid settlement must remain strictly zero-sum');

  // Next hand automatically starts Round 2
  playFoldHandToWinner(table, 'p2', 4000);
  assert.equal(table.squidGame.roundNumber, 2);
  assert.equal(table.squidGame.playerSquids['p2'], 1);
  assert.equal(table.squidGame.playerSquids['p0'], 0);
  assert.equal(table.squidGame.playerSquids['p1'], 0);
});

test('standup mode caps each player at 1 squid and settles when 1 zero remains', () => {
  const table = createTableState('SQUID_STANDUP', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'standup',
    bountyPerSquid: 100,
  });

  addPlayerToTable(table, { id: 'a', name: 'A', chips: 4000 });
  addPlayerToTable(table, { id: 'b', name: 'B', chips: 4000 });
  addPlayerToTable(table, { id: 'c', name: 'C', chips: 4000 });

  playFoldHandToWinner(table, 'a', 1000);
  assert.equal(table.squidGame.playerSquids['a'], 1);

  // A wins again -> cannot take a 2nd squid in standup mode
  playFoldHandToWinner(table, 'a', 2000);
  assert.equal(table.squidGame.playerSquids['a'], 1);
  assert.equal(table.squidGame.remainingSquids, 1);

  // B wins -> C is last 0-squid player -> C pays 100 to A and 100 to B
  playFoldHandToWinner(table, 'b', 3000);
  assert.ok(table.squidGame.lastSettlement);
  assert.equal(table.squidGame.lastSettlement!.totalTransferred, 200);
  assert.deepEqual(table.squidGame.lastSettlement!.loserIds, ['c']);
});

test('short-stack loser payout caps at available chips and stays strictly zero-sum', () => {
  const table = createTableState('SQUID_CAP', 10, 20, 2000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 500,
    multiplierRule: 'linear',
    squidCountPreset: 'custom',
    customSquidCount: 5,
    endOnSingleZero: true,
  });

  addPlayerToTable(table, { id: 'rich', name: 'Rich', chips: 5000 });
  addPlayerToTable(table, { id: 'mid', name: 'Mid', chips: 5000 });
  addPlayerToTable(table, { id: 'short', name: 'Short', chips: 300 });

  startNewHand(table, () => 0.4, 1000);
  const shortPlayer = table.players.find((p) => p.id === 'short')!;
  const richPlayer = table.players.find((p) => p.id === 'rich')!;
  const midPlayer = table.players.find((p) => p.id === 'mid')!;

  // Set deterministic squid counts right before final hand resolution
  table.squidGame.playerSquids['rich'] = 2; // linear units = 3 -> raw owed 1500
  table.squidGame.playerSquids['mid'] = 1;  // linear units = 1 -> raw owed 500
  table.squidGame.playerSquids['short'] = 0;
  table.squidGame.remainingSquids = 1;
  shortPlayer.chips = 300;
  table.winners = [
    {
      playerId: 'mid',
      playerName: 'Mid',
      amount: 100,
      handName: '高牌',
      bestCards: [],
      netChange: 50,
    },
  ];
  const beforeSum = richPlayer.chips + midPlayer.chips + shortPlayer.chips;
  const res = applySquidAfterHand(table, 2000);
  assert.ok(res.settlement);
  assert.equal(shortPlayer.chips, 0);
  assert.equal(res.settlement!.totalTransferred, 300);
  assert.equal(richPlayer.chips + midPlayer.chips + shortPlayer.chips, beforeSum);
  assert.equal(res.settlement!.details.find((d) => d.playerId === 'short')?.cappedByStack, true);
});

test('splitPotRule controls main_winner, all_winners, and none behaviors', () => {
  const makeSplit = (splitPotRule: 'main_winner' | 'all_winners' | 'none') => {
    const t = createTableState('SPLIT', 10, 20, 2000, 30, true, {
      enabled: true,
      mode: 'classic',
      bountyPerSquid: 40,
      splitPotRule,
      endOnSingleZero: false,
    });
    addPlayerToTable(t, { id: 'p0', name: 'P0', chips: 2000 });
    addPlayerToTable(t, { id: 'p1', name: 'P1', chips: 2000 });
    addPlayerToTable(t, { id: 'p2', name: 'P2', chips: 2000 });
    startNewHand(t, () => 0.4, 1000);
    t.winners = [
      { playerId: 'p0', playerName: 'P0', amount: 200, handName: '两对', bestCards: [], netChange: 100 },
      { playerId: 'p1', playerName: 'P1', amount: 200, handName: '两对', bestCards: [], netChange: 100 },
    ];
    return applySquidAfterHand(t, 1200);
  };

  assert.equal(makeSplit('main_winner').awardedPlayerIds.length, 1);
  assert.equal(makeSplit('all_winners').awardedPlayerIds.length, 2);
  assert.equal(makeSplit('none').awardedPlayerIds.length, 0);
});

test('7-2 bonus pays winner and pendingConfig defers mid-round changes until next round', () => {
  const table = createTableState('SQUID_72', 10, 20, 2000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 40,
    sevenTwoBonus: 60,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 2000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 2000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 2000 });

  startNewHand(table, () => 0.4, 1000);
  const p0 = table.players.find((p) => p.id === 'p0')!;
  p0.holeCards = [
    { suit: 'clubs', rank: 7 },
    { suit: 'diamonds', rank: 2 },
  ];
  table.winners = [
    { playerId: 'p0', playerName: 'P0', amount: 100, handName: '高牌', bestCards: [], netChange: 50 },
  ];

  // Mid-round config change queues in pendingConfig
  updateTableSquidConfig(table, { bountyPerSquid: 200 }, { resetCurrentRound: false });
  assert.equal(table.squidGame.config.bountyPerSquid, 40);
  assert.equal(table.squidGame.pendingConfig?.bountyPerSquid, 200);

  const res = applySquidAfterHand(table, 1100);
  assert.ok(res.sevenTwoAward);
  assert.equal(res.sevenTwoAward!.totalBonus, 120); // 2 opponents * 60
  assert.equal(res.netDeltaByPlayerId['p0'], 120);
  assert.equal(res.netDeltaByPlayerId['p1'], -60);
  assert.equal(res.netDeltaByPlayerId['p2'], -60);

  // Rebind & leave helpers keep state clean and settle 0-squid exit forfeit zero-sum
  const p0ChipsBeforeLeave = table.players.find((p) => p.id === 'p0')!.chips;
  rebindPlayerIdInTable(table, 'p0', 'p0_new');
  assert.equal(table.squidGame.playerSquids['p0_new'], 1);
  assert.equal(table.squidGame.playerSquids['p0'], undefined);
  removePlayerFromTable(table, 'p1');
  assert.equal(table.squidGame.activeParticipantIds.includes('p1'), false);
  assert.equal(
    table.players.find((p) => p.id === 'p0_new')!.chips,
    p0ChipsBeforeLeave + 40,
    '0-squid player leaving mid-round must settle obligation to squid holder'
  );
});

test('Main Pot winner (even when Side Pot is larger) receives the squid (T-02)', () => {
  const table = createTableState('SQUID_MAIN_POT', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 50,
    endOnSingleZero: false,
  });
  addPlayerToTable(table, { id: 'shortMain', name: 'ShortMain', chips: 100 });
  addPlayerToTable(table, { id: 'deepSideA', name: 'DeepA', chips: 2000 });
  addPlayerToTable(table, { id: 'deepSideB', name: 'DeepB', chips: 2000 });

  startNewHand(table, () => 0.4, 1000);
  // Force deterministic hole cards & board: shortMain holds AA (wins Main Pot 300),
  // deepSideA holds KK (wins huge Side Pot > 3000), deepSideB holds QQ
  const s = table.players.find((p) => p.id === 'shortMain')!;
  const a = table.players.find((p) => p.id === 'deepSideA')!;
  const b = table.players.find((p) => p.id === 'deepSideB')!;
  s.holeCards = [
    { suit: 'spades', rank: 14 },
    { suit: 'hearts', rank: 14 },
  ];
  a.holeCards = [
    { suit: 'spades', rank: 13 },
    { suit: 'hearts', rank: 13 },
  ];
  b.holeCards = [
    { suit: 'spades', rank: 12 },
    { suit: 'hearts', rank: 12 },
  ];
  table.deck = [
    { suit: 'clubs', rank: 2 },
    { suit: 'diamonds', rank: 4 },
    { suit: 'clubs', rank: 7 },
    { suit: 'hearts', rank: 9 },
    { suit: 'diamonds', rank: 5 },
  ];

  // Action sequence: shortMain goes all-in 100, DeepA & DeepB get 1500 each in side pot
  while (table.phase === 'preflop' && table.currentTurnPlayerId) {
    const cur = table.players.find((p) => p.id === table.currentTurnPlayerId)!;
    if (cur.id === 'shortMain') {
      applyPlayerAction(table, cur.id, { type: 'raise', amount: cur.chips + cur.currentBet }, 1100);
    } else if (table.currentBet < 1500) {
      const res = applyPlayerAction(table, cur.id, { type: 'raise', amount: 1500 }, 1150);
      if (!res.ok) applyPlayerAction(table, cur.id, { type: 'call' }, 1150);
    } else {
      applyPlayerAction(table, cur.id, { type: 'call' }, 1200);
    }
  }
  while (table.phase !== 'showdown' && table.currentTurnPlayerId) {
    applyPlayerAction(table, table.currentTurnPlayerId, { type: 'check' }, 1300);
  }
  assert.equal(table.phase, 'showdown');
  assert.deepEqual(table.mainPotWinnerIds, ['shortMain']);
  assert.equal(table.squidGame.playerSquids['shortMain'], 1);
  assert.equal(table.squidGame.playerSquids['deepSideA'], 0);
});

test('mid-hand config snapshot isolation & per-hand/per-round idempotency (T-03, T-04, T-05, T-12)', () => {
  const table = createTableState('SQUID_SNAP', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 40,
    multiplierRule: 'double',
    endOnSingleZero: true,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  startNewHand(table, () => 0.4, 1000);
  const snapVersion = table.squidGame.configVersion;

  // Host attempts to spike bounty & change blinds mid-hand before showdown
  updateTableSquidConfig(table, { bountyPerSquid: 900, multiplierRule: 'flat' });
  assert.equal(table.squidGame.configVersion, snapVersion, 'Active hand must freeze configVersion');
  assert.equal(table.squidGame.handConfigSnapshot?.bountyPerSquid, 40);

  // Give p0 & p1 squids so hand ends with single_zero
  table.squidGame.playerSquids['p0'] = 1;
  table.squidGame.playerSquids['p1'] = 0;
  table.squidGame.playerSquids['p2'] = 0;
  table.squidGame.remainingSquids = 3;
  table.winners = [
    { playerId: 'p1', playerName: 'P1', amount: 100, handName: '高牌', bestCards: [], netChange: 50 },
  ];
  table.mainPotWinnerIds = ['p1'];

  const first = applySquidAfterHand(table, 2000);
  assert.ok(first.settlement);
  assert.equal(first.settlement!.bountyPerSquid, 40, 'Must settle using hand-start snapshot (40), not 900');
  assert.equal(first.settlement!.totalTransferred, 80);

  // Duplicate settlement call for the same hand must be completely idempotent
  const p2ChipsAfterFirst = table.players.find((p) => p.id === 'p2')!.chips;
  const dup = applySquidAfterHand(table, 2001);
  assert.equal(dup.settlement, null);
  assert.equal(dup.awardedPlayerIds.length, 0);
  assert.equal(table.players.find((p) => p.id === 'p2')!.chips, p2ChipsAfterFirst);

  // Next hand starts Round 2 with the queued 900 bounty snapshot
  startNewHand(table, () => 0.4, 3000);
  assert.equal(table.squidGame.roundNumber, 2);
  assert.equal(table.squidGame.handConfigSnapshot?.bountyPerSquid, 900);
});

test('frozen round participants exclude mid-round newcomers until next round (T-08)', () => {
  const table = createTableState('SQUID_NEWCOMER', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 50,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  playFoldHandToWinner(table, 'p0', 1000);
  assert.deepEqual(table.squidGame.activeParticipantIds.length, 3);

  // Newcomer joins mid-round before Hand 2
  addPlayerToTable(table, { id: 'late', name: 'LateJoiner', chips: 4000 });
  startNewHand(table, () => 0.4, 2000);
  assert.equal(
    table.squidGame.activeParticipantIds.includes('late'),
    false,
    'Mid-round newcomer must not join active round until next round'
  );
});

test('8-player preview matches server zero-sum transfers byte-for-byte with odd-chip short stacks (T-01, T-13)', () => {
  const config = {
    enabled: true,
    mode: 'progressive' as const,
    bountyPerSquid: 133,
    squidCountPreset: 'n_plus_3' as const,
    customSquidCount: 11,
    multiplierRule: 'double' as const,
    maxMultiplier: 8,
    endOnSingleZero: true,
    autoRestartRound: true,
    splitPotRule: 'main_winner' as const,
    allowMultiplePerPlayer: true,
    sevenTwoBonus: 0,
  };
  const players = Array.from({ length: 8 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    chips: i === 7 ? 777 : 5000,
    seatIndex: i,
  }));
  const currentSquids: Record<string, number> = {
    p0: 3,
    p1: 2,
    p2: 1,
    p3: 1,
    p4: 1,
    p5: 1,
    p6: 1,
    p7: 0,
  };

  const preview = simulateSquidSettlementPreview({
    config,
    players,
    currentSquids,
    dealerSeatIndex: 2,
  });
  const direct = computeProRataZeroSumTransfers({
    payers: [players[7]],
    receivers: players.slice(0, 7),
    squidCounts: currentSquids,
    config,
    dealerSeatIndex: 2,
    allSeats: players,
  });

  assert.equal(preview.zeroSumVerified, true);
  assert.equal(preview.totalTransferred, 777);
  assert.equal(preview.transfers.length, direct.transfers.length);
  for (let i = 0; i < preview.transfers.length; i++) {
    assert.equal(preview.transfers[i].finalAmount, direct.transfers[i].finalAmount);
    assert.ok(Number.isInteger(preview.transfers[i].finalAmount));
  }
});

test('200-trial randomized Squid Game property invariants hold (zero-sum, integer non-negative chips, determinism)', () => {
  let seed = 0x51a1d999;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const modes = ['progressive', 'classic', 'standup'] as const;
  const mults = ['flat', 'linear', 'double'] as const;

  for (let trial = 0; trial < 200; trial++) {
    const count = 3 + Math.floor(rand() * 6); // 3..8 players
    const mode = modes[Math.floor(rand() * modes.length)];
    const multiplierRule = mults[Math.floor(rand() * mults.length)];
    const bountyPerSquid = 17 + Math.floor(rand() * 350);
    const stacks = Array.from({ length: count }, () =>
      rand() < 0.3 ? Math.floor(rand() * 400) + 1 : 2000 + Math.floor(rand() * 4000)
    );
    const squids = Array.from({ length: count - 1 }, () =>
      mode === 'standup' ? 1 : 1 + Math.floor(rand() * 3)
    );

    const makeTable = () => {
      const t = createTableState(`FUZZ_${trial}`, 10, 20, 4000, 30, true, {
        enabled: true,
        mode,
        bountyPerSquid,
        multiplierRule,
        maxMultiplier: 8,
        endOnSingleZero: true,
        autoRestartRound: true,
      });
      for (let i = 0; i < count; i++) {
        addPlayerToTable(t, { id: `p${i}`, name: `P${i}`, chips: stacks[i] });
      }
      startNewHand(t, () => 0.4, 1000);
      for (let i = 0; i < count - 1; i++) {
        t.squidGame.playerSquids[`p${i}`] = squids[i];
      }
      t.squidGame.playerSquids[`p${count - 1}`] = 0;
      t.squidGame.remainingSquids = 1;
      t.winners = [
        { playerId: 'p0', playerName: 'P0', amount: 100, handName: '高牌', bestCards: [], netChange: 50 },
      ];
      t.mainPotWinnerIds = ['p0'];
      return t;
    };

    const t1 = makeTable();
    const t2 = makeTable();
    const totalBefore = t1.players.reduce((s, p) => s + p.chips, 0);

    const r1 = applySquidAfterHand(t1, 2000);
    const r2 = applySquidAfterHand(t2, 2000);
    const totalAfter = t1.players.reduce((s, p) => s + p.chips, 0);

    assert.equal(totalAfter, totalBefore, `Trial ${trial}: chips not conserved`);
    for (const p of t1.players) {
      assert.ok(Number.isInteger(p.chips) && p.chips >= 0, `Trial ${trial}: invalid chips ${p.chips}`);
    }
    assert.ok(r1.settlement?.zeroSumVerified, `Trial ${trial}: zeroSumVerified must be true`);
    assert.deepEqual(r1.settlement?.transfers, r2.settlement?.transfers, `Trial ${trial}: non-deterministic`);
  }
});

test('heads-up progressive lets both players collect multiple squids while standup settles after 1 hand', () => {
  const huProg = createTableState('HU_PROG', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 40,
    squidCountPreset: 'n_plus_3',
    multiplierRule: 'double',
    endOnSingleZero: true,
    autoRestartRound: true,
  });
  addPlayerToTable(huProg, { id: 'p0', name: 'Hero', chips: 4000 });
  addPlayerToTable(huProg, { id: 'p1', name: 'Bot', chips: 4000 });

  playFoldHandToWinner(huProg, 'p0', 1000);
  assert.equal(huProg.squidGame.roundNumber, 1);
  assert.equal(huProg.squidGame.playerSquids['p0'], 1);
  assert.equal(
    huProg.squidGame.lastSettlement,
    null,
    '2-player progressive mode must not prematurely settle after hand 1'
  );
  assert.equal(huProg.squidGame.remainingSquids, 4); // (2 + 3) - 1

  playFoldHandToWinner(huProg, 'p0', 2000);
  assert.equal(huProg.squidGame.roundNumber, 1);
  assert.equal(huProg.squidGame.playerSquids['p0'], 2);
  assert.equal(huProg.squidGame.remainingSquids, 3);

  // Standup 2-player DOES settle after hand 1
  const huStandup = createTableState('HU_STANDUP', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'standup',
    bountyPerSquid: 40,
  });
  addPlayerToTable(huStandup, { id: 'p0', name: 'Hero', chips: 4000 });
  addPlayerToTable(huStandup, { id: 'p1', name: 'Bot', chips: 4000 });
  playFoldHandToWinner(huStandup, 'p0', 3000);
  assert.ok(huStandup.squidGame.lastSettlement);
  assert.equal(huStandup.squidGame.remainingSquids, 0);
});

test('resetCurrentRound and disable/re-enable start new round even with autoRestartRound=false and prepend logs newest-first', () => {
  const table = createTableState('RESET_NO_AUTO', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 50,
    squidCountPreset: 'custom',
    customSquidCount: 2,
    autoRestartRound: false,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  playFoldHandToWinner(table, 'p0', 1000);
  assert.ok(table.actionLog[0]?.includes('🦑'), 'Latest Squid log must be at actionLog[0]');

  // Reset round explicitly when autoRestartRound === false
  updateTableSquidConfig(table, { bountyPerSquid: 80 }, { resetCurrentRound: true });
  playFoldHandToWinner(table, 'p1', 2000);
  assert.equal(table.squidGame.roundNumber, 2);
  assert.equal(table.squidGame.playerSquids['p1'], 1);

  // Disable then re-enable with autoRestartRound=false -> must open Round 3
  updateTableSquidConfig(table, { enabled: false }, { resetCurrentRound: false });
  updateTableSquidConfig(table, { enabled: true, autoRestartRound: false }, { resetCurrentRound: false });
  playFoldHandToWinner(table, 'p2', 3000);
  assert.equal(table.squidGame.roundNumber, 3);
  assert.equal(table.squidGame.playerSquids['p2'], 1);
});

test('zero-awarded-yet round enrolls newly seated player cleanly while preserving T-08 after first award', () => {
  const table = createTableState('SQUID_ZERO_ENROLL', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 40,
    squidCountPreset: 'n_plus_1',
    splitPotRule: 'none',
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });

  // Hand 1 starts Round 1 (2 participants -> pool 3), split main pot with 'none' awards 0 squids
  startNewHand(table, () => 0.4, 1000);
  table.winners = [
    { playerId: 'p0', playerName: 'P0', amount: 20, handName: '高牌', bestCards: [], netChange: 0 },
    { playerId: 'p1', playerName: 'P1', amount: 20, handName: '高牌', bestCards: [], netChange: 0 },
  ];
  applySquidAfterHand(table, 1100);
  assert.equal(table.squidGame.remainingSquids, 3);

  // p2 joins while 0 squids have been awarded yet -> Hand 2 enrolls p2 automatically!
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });
  playFoldHandToWinner(table, 'p2', 2000);
  assert.equal(table.squidGame.activeParticipantIds.includes('p2'), true);
  assert.equal(table.squidGame.playerSquids['p2'], 1);
});

test('in-progress round with earned squids is never wiped when active in-hand participants drop below 2', () => {
  const table = createTableState('SQUID_KEEP', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 40,
    squidCountPreset: 'n_plus_3',
    multiplierRule: 'flat',
    endOnSingleZero: false,
    autoRestartRound: true,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  playFoldHandToWinner(table, 'p0', 1000);
  assert.equal(table.squidGame.roundNumber, 1);
  assert.equal(table.squidGame.playerSquids['p0'], 1);
  const poolAfterHand1 = table.squidGame.remainingSquids;

  // p1 and p2 bust to 0 chips but stay seated; p3 joins mid-round.
  table.players.find((p) => p.id === 'p1')!.chips = 0;
  table.players.find((p) => p.id === 'p2')!.chips = 0;
  addPlayerToTable(table, { id: 'p3', name: 'P3', chips: 4000 });

  // Next hand: only p0 (active) + p3 (mid-round joiner) are dealt in, so
  // activeInHandCount < 2 — but p0's earned squid must NOT be wiped without
  // settlement. The round persists (it can still finish via pool exhaustion).
  const started = startNewHand(table, () => 0.4, 2000);
  assert.equal(started.ok, true);
  assert.equal(table.squidGame.roundNumber, 1, 'round with earned squids must not restart');
  assert.equal(table.squidGame.playerSquids['p0'], 1, 'earned squid must survive on the books');
  assert.equal(table.squidGame.remainingSquids, poolAfterHand1);
  assert.equal(
    table.squidGame.activeParticipantIds.includes('p3'),
    false,
    'mid-round joiner still waits for the next round (T-08)'
  );
});

test('unplayable round with zero squids earned still auto-restarts cleanly', () => {
  const table = createTableState('SQUID_WIPE_OK', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'classic',
    bountyPerSquid: 40,
    squidCountPreset: 'n_plus_1',
    splitPotRule: 'none',
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });

  // Hand 1 opens Round 1; split main pot with rule 'none' awards 0 squids.
  startNewHand(table, () => 0.4, 1000);
  table.winners = [
    { playerId: 'p0', playerName: 'P0', amount: 20, handName: '高牌', bestCards: [], netChange: 0 },
    { playerId: 'p1', playerName: 'P1', amount: 20, handName: '高牌', bestCards: [], netChange: 0 },
  ];
  applySquidAfterHand(table, 1100);
  assert.equal(table.squidGame.roundNumber, 1);
  assert.equal(table.squidGame.remainingSquids, table.squidGame.totalSquidsInRound);

  // Both participants bust and two fresh players take over: with nothing earned,
  // restarting is value-safe and keeps the table playable.
  table.players.find((p) => p.id === 'p0')!.chips = 0;
  table.players.find((p) => p.id === 'p1')!.chips = 0;
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });
  addPlayerToTable(table, { id: 'p3', name: 'P3', chips: 4000 });

  const started = startNewHand(table, () => 0.4, 2000);
  assert.equal(started.ok, true);
  assert.equal(table.squidGame.roundNumber, 2, 'nothing earned -> safe auto-restart');
  assert.deepEqual([...table.squidGame.activeParticipantIds].sort(), ['p2', 'p3']);
  assert.equal(table.squidGame.roundStartParticipantCount, 2);
});

test('round opened 3-handed keeps single-zero settlement after mid-round attrition to 2 players', () => {
  const table = createTableState('SQUID_ATTRITION', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'progressive',
    bountyPerSquid: 40,
    squidCountPreset: 'n_plus_1',
    multiplierRule: 'flat',
    endOnSingleZero: true,
    autoRestartRound: false,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  playFoldHandToWinner(table, 'p0', 1000);
  assert.equal(table.squidGame.roundStartParticipantCount, 3);
  assert.equal(table.squidGame.playerSquids['p0'], 1);
  assert.equal(table.squidGame.lastSettlement, null, 'two zero players -> no single-zero yet');

  // p2 leaves mid-round (0 squids -> leave-forfeit settles against p0 first).
  removePlayerFromTable(table, 'p2');
  const leaveSettlement = table.squidGame.lastSettlement as SquidSettlementRecord | null;
  assert.equal(leaveSettlement?.triggerReason, 'player_leave');

  // Only p0 and p1 remain, but the round STARTED 3-handed: p0 winning again
  // leaves exactly one zero player and must settle via single_zero.
  playFoldHandToWinner(table, 'p0', 2000);
  const settlement = table.squidGame.lastSettlement as SquidSettlementRecord | null;
  assert.ok(settlement, 'degraded 3->2 round must still settle on single zero');
  assert.equal(settlement!.triggerReason, 'single_zero');
  assert.equal(settlement!.handNumber, 2);
  assert.deepEqual(settlement!.loserIds, ['p1']);
  assert.equal(settlement!.zeroSumVerified, true);
});

test('deadlocked earned round (standup safe survivor vs newcomers) settles zero-sum and restarts next round', () => {
  const table = createTableState('SQUID_DEADLOCK_SETTLE', 10, 20, 4000, 30, true, {
    enabled: true,
    mode: 'standup',
    bountyPerSquid: 40,
    autoRestartRound: true,
  });
  addPlayerToTable(table, { id: 'p0', name: 'P0', chips: 4000 });
  addPlayerToTable(table, { id: 'p1', name: 'P1', chips: 4000 });
  addPlayerToTable(table, { id: 'p2', name: 'P2', chips: 4000 });

  // Hand 1: p0 earns 1 squid in standup (can hold max 1)
  playFoldHandToWinner(table, 'p0', 1000);
  assert.equal(table.squidGame.playerSquids['p0'], 1);
  assert.equal(table.squidGame.remainingSquids, 1);

  // p1 and p2 bust out (0 chips), newcomers p3 & p4 join -> now p0 is the only
  // original participant in-hand and is already capped at 1 squid, so nobody can earn another.
  table.players.find((p) => p.id === 'p1')!.chips = 0;
  table.players.find((p) => p.id === 'p2')!.chips = 0;
  addPlayerToTable(table, { id: 'p3', name: 'P3', chips: 4000 });
  addPlayerToTable(table, { id: 'p4', name: 'P4', chips: 4000 });

  const started = startNewHand(table, () => 0.4, 2000);
  assert.equal(started.ok, true);
  assert.equal(table.squidGame.settledRoundNumbers.includes(1), true);
  assert.equal(table.squidGame.lastSettlement?.triggerReason, 'manual_settle');
  assert.equal(table.squidGame.lastSettlement?.zeroSumVerified, true);
  assert.equal(table.squidGame.roundNumber, 2, 'Round 2 must open cleanly after deadlock settlement');
  assert.deepEqual([...table.squidGame.activeParticipantIds].sort(), ['p0', 'p3', 'p4']);
});

test('simulateSquidSettlementPreview honors roundStartParticipantCount when 3-handed round drops to 2', () => {
  const cfg = {
    enabled: true,
    mode: 'progressive' as const,
    bountyPerSquid: 50,
    squidCountPreset: 'n_plus_1' as const,
    customSquidCount: 4,
    multiplierRule: 'flat' as const,
    maxMultiplier: 8,
    endOnSingleZero: true,
    autoRestartRound: true,
    splitPotRule: 'main_winner' as const,
    allowMultiplePerPlayer: true,
    sevenTwoBonus: 0,
  };
  const twoRemaining = [
    { id: 'p0', name: 'P0', chips: 4000, seatIndex: 0 },
    { id: 'p1', name: 'P1', chips: 4000, seatIndex: 1 },
  ];
  const previewDegraded = simulateSquidSettlementPreview({
    config: cfg,
    players: twoRemaining,
    roundStartParticipantCount: 3,
  });
  const previewTrueHu = simulateSquidSettlementPreview({
    config: cfg,
    players: twoRemaining,
    roundStartParticipantCount: 2,
  });
  assert.equal(previewDegraded.triggerReason, 'single_zero');
  assert.equal(previewTrueHu.triggerReason, 'pool_exhausted');
});
