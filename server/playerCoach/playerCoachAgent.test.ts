import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  registerFauxProvider,
  type Model,
} from '@mariozechner/pi-ai';
import {
  addPlayerToTable,
  applyPlayerAction,
  createTableState,
  startNewHand,
} from '../../src/shared/pokerEngine';
import type { AgentCoachView, TableState } from '../../src/shared/types';
import type { AgentBotConfig } from '../agentPlayer/agentConfig';
import { AgentDebugStore } from '../agentPlayer/agentDebugStore';
import type { AgentRuntimeResult } from '../agentPlayer/agentPlayer';
import { PlayerCoachAgent } from './playerCoachAgent';
import {
  PlayerCoachManager,
  computePlayerCoachTurnKey,
} from './playerCoachManager';

let providerCounter = 0;

function createFaux() {
  providerCounter += 1;
  return registerFauxProvider({
    provider: `faux-player-coach-${providerCounter}`,
    models: [{ id: 'faux-model', reasoning: true }],
  });
}

function baseConfig(overrides: Partial<AgentBotConfig> = {}): AgentBotConfig {
  return {
    provider: 'faux',
    modelId: 'faux-model',
    thinking: 'off',
    apiKey: null,
    contextHands: 30,
    showdownReact: true,
    maxThinkMs: 0,
    debug: false,
    ...overrides,
  };
}

function makeRuntimeProvider(faux: ReturnType<typeof registerFauxProvider>) {
  return (): AgentRuntimeResult => ({
    ok: true,
    provider: 'faux',
    modelId: 'faux-model',
    model: faux.getModel('faux-model') as Model<any>,
    thinkingLevel: 'off',
    apiKey: undefined,
    config: baseConfig(),
  });
}

function createCoachGame(): TableState {
  const state = createTableState(
    'TEST_COACH',
    5,
    10,
    1000,
    30,
    true,
    false,
    'cash',
    { agentCoachMode: true },
  );
  addPlayerToTable(state, { id: 'p0', name: '甲' });
  addPlayerToTable(state, { id: 'p1', name: '乙' });
  const started = startNewHand(state, () => 0.5, 1_000_000, {
    stepAllIn: true,
  });
  assert.equal(started.ok, true);
  return state;
}

test('PlayerCoachAgent: streams analysis (never raw thinking) and suggests without mutating the hand', async () => {
  const state = createCoachGame();
  const faux = createFaux();
  const activeId = state.currentTurnPlayerId!;
  const before = JSON.stringify({
    phase: state.phase,
    turn: state.currentTurnPlayerId,
    pot: state.pot,
    chips: state.players.map((p) => [p.id, p.chips, p.currentBet]),
    actions: state.currentHandActions.length,
  });
  const updates: Array<AgentCoachView | null> = [];
  const deltas: string[] = [];
  const agent = new PlayerCoachAgent({
    roomId: state.roomId,
    playerId: activeId,
    playerName: '甲',
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux),
    onUpdate: (v) => updates.push(v),
    onTextDelta: (_requestId, delta) => deltas.push(delta),
  });
  try {
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking('Secret English chain of thought: call seems fine.'),
        fauxText('这手牌跟注看翻牌，成本不高，先控池。'),
        fauxToolCall('suggest_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('就按跟注打。')),
    ]);
    agent.startForTurn(computePlayerCoachTurnKey(state, activeId));
    await agent.waitForIdle();

    assert.equal(
      JSON.stringify({
        phase: state.phase,
        turn: state.currentTurnPlayerId,
        pot: state.pot,
        chips: state.players.map((p) => [p.id, p.chips, p.currentBet]),
        actions: state.currentHandActions.length,
      }),
      before,
    );
    const final = updates.at(-1);
    assert.ok(final);
    assert.equal(final.status, 'done');
    assert.equal(final.suggestion?.action, 'call');
    assert.ok(final.text.includes('跟注'));
    assert.ok(!final.text.includes('Secret English'));
    assert.equal(deltas.join(''), final.text);
    assert.ok(!deltas.join('').includes('Secret English'));
    assert.equal(faux.state.callCount, 2);
  } finally {
    agent.dispose();
    faux.unregister();
  }
});

test('PlayerCoachAgent: debug store records prompt, raw thinking (debug only), tools and suggestion', async () => {
  const state = createCoachGame();
  const faux = createFaux();
  const activeId = state.currentTurnPlayerId!;
  const live: unknown[] = [];
  const store = new AgentDebugStore({
    roomId: state.roomId,
    streamFlushMs: 1,
    liveEmit: (message) => live.push(message),
  });
  const updates: Array<AgentCoachView | null> = [];
  const agent = new PlayerCoachAgent({
    roomId: state.roomId,
    playerId: activeId,
    playerName: '甲',
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux),
    debugStore: store,
    onUpdate: (v) => updates.push(v),
    onTextDelta: () => {},
  });
  try {
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking('Debug-only hidden thought about calling.'),
        fauxText('这里跟注更稳。'),
        fauxToolCall('suggest_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('最终收尾：先跟注。')),
    ]);
    agent.startForTurn(computePlayerCoachTurnKey(state, activeId));
    await agent.waitForIdle();

    const traces = store.getTraces();
    assert.equal(traces.length, 1);
    const trace = traces[0];
    assert.equal(trace.kind, 'playerCoach');
    assert.equal(trace.botId, activeId);
    assert.equal(trace.trigger, 'turn');
    assert.ok(trace.systemPrompt.includes('suggest_action'));
    assert.ok(trace.holeCards && trace.holeCards.length > 0);
    assert.ok(trace.observation.includes('suggest_action'));
    assert.ok(trace.events.some((e) => e.kind === 'thinking'));
    assert.ok(
      trace.events.some(
        (e) =>
          e.kind === 'thinking' &&
          String((e.data as { text?: string }).text ?? '').includes(
            'Debug-only hidden thought',
          ),
      ),
    );
    assert.ok(trace.events.some((e) => e.kind === 'tool_call'));
    assert.ok(trace.events.some((e) => e.kind === 'tool_result'));
    assert.equal(trace.finalLabel, '跟注 5');
    assert.ok(trace.finalText?.includes('最终收尾：先跟注。'));
    assert.ok(
      trace.events.some(
        (e) =>
          e.kind === 'action' &&
          (e.data as { label?: string }).label === '跟注 5',
      ),
    );
    assert.ok(trace.llmContext.length > 0);
    assert.ok(
      live.some(
        (m) =>
          (m as { type?: string }).type === 'agent_debug_trace_done',
      ),
    );
    const finalPublic = updates.at(-1);
    assert.ok(finalPublic && !finalPublic.text.includes('Debug-only hidden thought'));
  } finally {
    agent.dispose();
    store.dispose();
    faux.unregister();
  }
});

test('PlayerCoachAgent: invalid suggestion is rejected by tool, corrected, and never executes', async () => {
  const state = createCoachGame();
  const faux = createFaux();
  const activeId = state.currentTurnPlayerId!;
  const beforeTurn = state.currentTurnPlayerId;
  const beforeActions = state.currentHandActions.length;
  const updates: Array<AgentCoachView | null> = [];
  const agent = new PlayerCoachAgent({
    roomId: state.roomId,
    playerId: activeId,
    playerName: '甲',
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux),
    onUpdate: (v) => updates.push(v),
    onTextDelta: () => {},
  });
  try {
    faux.setResponses([
      fauxAssistantMessage([
        fauxText('我想加注。'),
        fauxToolCall('suggest_action', { action: 'raise', amount: 999999 }),
      ]),
      fauxAssistantMessage([
        fauxText('加注额超出范围，稳妥起见先跟注。'),
        fauxToolCall('suggest_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('就这样跟注。')),
    ]);
    agent.startForTurn(computePlayerCoachTurnKey(state, activeId));
    await agent.waitForIdle();

    const final = updates.at(-1);
    assert.ok(final);
    assert.equal(final.status, 'done');
    assert.equal(final.suggestion?.action, 'call');
    assert.equal(state.currentTurnPlayerId, beforeTurn);
    assert.equal(state.currentHandActions.length, beforeActions);
    assert.equal(faux.state.callCount, 3);
  } finally {
    agent.dispose();
    faux.unregister();
  }
});

test('PlayerCoachAgent: error view keeps state and manual retry recovers', async () => {
  const state = createCoachGame();
  const faux = createFaux();
  const activeId = state.currentTurnPlayerId!;
  const updates: Array<AgentCoachView | null> = [];
  const agent = new PlayerCoachAgent({
    roomId: state.roomId,
    playerId: activeId,
    playerName: '甲',
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux),
    onUpdate: (v) => updates.push(v),
    onTextDelta: () => {},
  });
  try {
    faux.setResponses([
      fauxAssistantMessage(fauxText(''), {
        stopReason: 'error',
        errorMessage: 'API 临时故障',
      }),
    ]);
    agent.startForTurn(computePlayerCoachTurnKey(state, activeId));
    await agent.waitForIdle();
    const failed = updates.at(-1);
    assert.ok(failed);
    assert.equal(failed.status, 'error');
    assert.ok((failed.error ?? '').includes('API 临时故障'));
    assert.equal(state.currentTurnPlayerId, activeId);

    faux.appendResponses([
      fauxAssistantMessage([
        fauxText('重试后建议跟注。'),
        fauxToolCall('suggest_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('跟注即可。')),
    ]);
    assert.equal(agent.requestManual('retry'), true);
    await agent.waitForIdle();
    const recovered = updates.at(-1);
    assert.ok(recovered);
    assert.equal(recovered.status, 'done');
    assert.equal(recovered.suggestion?.action, 'call');
  } finally {
    agent.dispose();
    faux.unregister();
  }
});

test('PlayerCoachManager: auto-runs on human turn, clears stale views and tracks events across turns', async () => {
  const state = createCoachGame();
  const faux = createFaux();
  const activeId = state.currentTurnPlayerId!;
  const otherId = state.players.find((p) => p.id !== activeId)!.id;
  const updates = new Map<string, Array<AgentCoachView | null>>();
  const deltas: string[] = [];
  const manager = new PlayerCoachManager({
    roomId: state.roomId,
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux),
    debugEnabled: true,
    onUpdate: (playerId, coach) => {
      const arr = updates.get(playerId) ?? [];
      arr.push(coach);
      updates.set(playerId, arr);
    },
    onTextDelta: (_playerId, _requestId, delta) => deltas.push(delta),
  });
  try {
    faux.setResponses([
      fauxAssistantMessage([
        fauxText('甲跟注保持局面。'),
        fauxToolCall('suggest_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('甲最终收尾。')),
      fauxAssistantMessage([
        fauxText('乙过牌看翻牌。'),
        fauxToolCall('suggest_action', { action: 'check' }),
      ]),
      fauxAssistantMessage(fauxText('乙最终收尾。')),
    ]);
    manager.syncTableState(state);
    await manager.waitForIdle();
    const firstDone = updates.get(activeId)?.at(-1);
    assert.ok(firstDone);
    assert.equal(firstDone.status, 'done');
    assert.equal(firstDone.suggestion?.action, 'call');

    // Manual request on a non-turn player is rejected.
    const rejected = manager.requestManual(otherId);
    assert.equal(rejected.ok, false);

    // Advance the hand: active player calls; other human gets the turn.
    const actionsBeforeCall = state.currentHandActions.length;
    const callRes = applyPlayerAction(
      state,
      activeId,
      { type: 'call' },
      1_000_000,
      { stepAllIn: true },
    );
    assert.equal(callRes.ok, true);
    assert.equal(state.currentTurnPlayerId, otherId);

    manager.syncTableState(state);
    await manager.waitForIdle();

    const oldUpdates = updates.get(activeId) ?? [];
    assert.equal(oldUpdates.at(-1), null);
    const nextDone = updates.get(otherId)?.at(-1);
    assert.ok(nextDone);
    assert.equal(nextDone.status, 'done');
    assert.equal(nextDone.suggestion?.action, 'check');
    assert.ok(deltas.length > 0);
    assert.equal(state.currentHandActions.length, actionsBeforeCall + 1);
    assert.equal(manager.isDebugEnabled(), true);
    const traces = manager.getDebugTraces();
    assert.equal(traces.length, 2);
    assert.ok(traces.every((t) => t.kind === 'playerCoach'));
    assert.ok(traces.every((t) => t.trigger === 'turn'));
  } finally {
    manager.disposeAll();
    faux.unregister();
  }
});
