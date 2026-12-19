import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPlayerToTable,
  createTableState,
  sanitizeTableForPlayer,
  startNewHand,
} from '../../src/shared/pokerEngine';
import {
  buildPlayerCoachPrompt,
  buildPlayerCoachSystemPrompt,
} from './playerCoachPrompt';

test('PlayerCoach prompt: only own hole cards, tool rules and non-executing suggestion framing', () => {
  const state = createTableState('TEST_COACH_PROMPT', 5, 10, 1000, 30, true, false, 'cash', {
    agentCoachMode: true,
  });
  addPlayerToTable(state, { id: 'p0', name: '甲' });
  addPlayerToTable(state, { id: 'p1', name: '乙' });
  const started = startNewHand(state, () => 0.5, 1_000_000, {
    stepAllIn: true,
  });
  assert.equal(started.ok, true);
  const activeId = state.currentTurnPlayerId!;
  const active = state.players.find((p) => p.id === activeId)!;
  const opponent = state.players.find((p) => p.id !== activeId)!;
  active.holeCards = [
    { suit: 'spades', rank: 14 },
    { suit: 'hearts', rank: 13 },
  ];
  opponent.holeCards = [
    { suit: 'clubs', rank: 2 },
    { suit: 'diamonds', rank: 3 },
  ];

  const view = sanitizeTableForPlayer(state, activeId);
  const prompt = buildPlayerCoachPrompt({
    view,
    playerId: activeId,
    events: ['甲 跟注 5'],
    includeHandMarker: true,
    trigger: 'turn',
  });
  const systemPrompt = buildPlayerCoachSystemPrompt(active.name);

  assert.ok(prompt.includes('A♠'));
  assert.ok(prompt.includes('K♥'));
  assert.ok(!prompt.includes('2♣'));
  assert.ok(!prompt.includes('3♦'));
  assert.ok(prompt.includes('suggest_action'));
  assert.ok(prompt.includes('不能替玩家操作牌局'));
  assert.ok(prompt.includes('1~4 句简短自然的中文'));
  assert.ok(systemPrompt.includes('suggest_action'));
  assert.ok(systemPrompt.includes('不能操作牌局'));
  assert.ok(!systemPrompt.includes('poker_action'));
});
