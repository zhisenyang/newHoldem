import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  registerFauxProvider,
  type FauxResponseStep,
  type Model,
} from '@mariozechner/pi-ai';
import {
  addPlayerToTable,
  applyPlayerAction,
  createTableState,
  startNewHand,
} from '../../src/shared/pokerEngine';
import type {
  ChatMessage,
  PlayerAction,
  ServerWsMessage,
  TableState,
} from '../../src/shared/types';
import type { AgentBotConfig } from './agentConfig';
import { AgentDebugStore } from './agentDebugStore';
import { formatCards } from './agentPrompt';
import {
  AgentPlayer,
  computeAgentTurnKey,
  type AgentRuntimeResult,
} from './agentPlayer';

let providerCounter = 0;

function createFaux() {
  providerCounter += 1;
  return registerFauxProvider({
    provider: `faux-agent-p-${providerCounter}`,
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

function makeRuntimeProvider(
  faux: ReturnType<typeof registerFauxProvider>,
  overrides: Partial<AgentBotConfig> = {},
) {
  return (): AgentRuntimeResult => ({
    ok: true,
    provider: 'faux',
    modelId: 'faux-model',
    model: faux.getModel('faux-model') as Model<any>,
    thinkingLevel: 'off',
    apiKey: undefined,
    config: baseConfig(overrides),
  });
}

function createGame(): TableState {
  const state = createTableState('TEST_PLAYER', 5, 10, 1000, 30, true, false);
  state.botEngine = 'agent';
  addPlayerToTable(state, { id: 'bot1', name: '陈默', isBot: true });
  const bot = state.players.find((p) => p.id === 'bot1')!;
  bot.isAgent = true;
  bot.agentStatus = 'idle';
  bot.agentError = null;
  addPlayerToTable(state, { id: 'human1', name: '人类玩家' });
  const started = startNewHand(state, () => 0.5, 1_000_000, {
    stepAllIn: true,
  });
  assert.equal(started.ok, true);
  assert.equal(state.currentTurnPlayerId, 'bot1');
  return state;
}

function toolMsg(name: string, args: Record<string, unknown>) {
  return fauxAssistantMessage([fauxToolCall(name, args)]);
}

function textMsg(text: string) {
  return fauxAssistantMessage([fauxText(text)]);
}

function extractLastUserText(context: {
  messages: Array<{
    role: string;
    content: string | Array<{ type: string; text?: string }>;
  }>;
}): string {
  for (let i = context.messages.length - 1; i >= 0; i--) {
    const message = context.messages[i];
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    return message.content
      .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
      .join('\n');
  }
  return '';
}

function createPlayerHarness(
  state: TableState,
  faux: ReturnType<typeof registerFauxProvider>,
  options: {
    config?: Partial<AgentBotConfig>;
    debugStore?: AgentDebugStore | null;
    chatMinIntervalMs?: number;
    reactionCooldownMs?: number;
  } = {},
) {
  const chats: ChatMessage[] = [];
  const applied: PlayerAction[] = [];
  let statusChanges = 0;
  const player = new AgentPlayer({
    roomId: 'TEST_PLAYER',
    botId: 'bot1',
    botName: '陈默',
    getState: () => state,
    runtimeProvider: makeRuntimeProvider(faux, options.config),
    debugStore: options.debugStore ?? null,
    applyAction: (botId, action) => {
      if (state.currentTurnPlayerId !== botId) {
        return { ok: false, error: '当前不是你的行动回合' };
      }
      const label =
        action.type === 'fold'
          ? '弃牌'
          : action.type === 'check'
            ? '让牌'
            : action.type === 'call'
              ? '跟注'
              : `加注至 ${action.amount}`;
      applied.push(action);
      const res = applyPlayerAction(state, botId, action, 1_000_000, {
        stepAllIn: true,
      });
      if (!res.ok) {
        applied.pop();
        return { ok: false, error: res.error ?? '操作无效' };
      }
      return { ok: true, label };
    },
    sendChat: (botId, text) => {
      const message: ChatMessage = {
        id: `chat_${chats.length + 1}`,
        roomId: 'TEST_PLAYER',
        playerId: botId,
        playerName: '陈默',
        text,
        createdAt: 1_000_000 + chats.length,
        isBot: true,
      };
      chats.push(message);
      return message;
    },
    onStatusChange: () => {
      statusChanges += 1;
    },
    reactionCooldownMs: options.reactionCooldownMs ?? 0,
    chatMinIntervalMs: options.chatMinIntervalMs ?? 0,
  });
  return {
    player,
    chats,
    applied,
    getStatusChanges: () => statusChanges,
  };
}

test('AgentPlayer: poker_action applies without ending turn; final reply completes it', async () => {
  const state = createGame();
  const faux = createFaux();
  const harness = createPlayerHarness(state, faux);
  try {
    faux.setResponses([
      toolMsg('table_chat', { text: '先聊一句' }),
      toolMsg('table_chat', { text: '再聊一句' }),
      toolMsg('poker_action', { action: 'call' }),
      textMsg('这手跟注，先看看翻牌。'),
    ]);
    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    await harness.player.waitForIdle();

    assert.deepEqual(harness.applied, [{ type: 'call' }]);
    assert.deepEqual(
      harness.chats.map((c) => c.text),
      ['先聊一句', '再聊一句'],
    );
    const bot = state.players.find((p) => p.id === 'bot1')!;
    assert.equal(bot.agentStatus, 'idle');
    assert.equal(bot.agentError, null);
    assert.equal(state.currentTurnPlayerId, 'human1');
    assert.ok(
      state.currentHandActions.some(
        (a) => a.playerId === 'bot1' && a.actionType === 'call',
      ),
    );
    assert.equal(faux.state.callCount, 4);
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: can chat arbitrarily after action before final reply', async () => {
  const state = createGame();
  const faux = createFaux();
  const harness = createPlayerHarness(state, faux);
  try {
    faux.setResponses([
      toolMsg('poker_action', { action: 'call' }),
      toolMsg('table_chat', { text: '跟了' }),
      toolMsg('table_chat', { text: '来看看牌' }),
      toolMsg('table_chat', { text: '别偷鸡' }),
      toolMsg('table_chat', { text: '我盯着你' }),
      toolMsg('table_chat', { text: '来吧' }),
      textMsg('好了，翻牌见。'),
    ]);
    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    await harness.player.waitForIdle();

    assert.deepEqual(harness.applied, [{ type: 'call' }]);
    assert.deepEqual(
      harness.chats.map((c) => c.text),
      ['跟了', '来看看牌', '别偷鸡', '我盯着你', '来吧'],
    );
    assert.equal(faux.state.callCount, 7);
    const bot = state.players.find((p) => p.id === 'bot1')!;
    assert.equal(bot.agentStatus, 'idle');
    assert.equal(state.currentTurnPlayerId, 'human1');
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: text-only replies get 3 reminders then error stops the hand; retry succeeds', async () => {
  const state = createGame();
  const faux = createFaux();
  const harness = createPlayerHarness(state, faux);
  try {
    faux.setResponses([
      textMsg('我再想想'),
      textMsg('还是再想想'),
      textMsg('再等等'),
      textMsg('嗯……'),
      toolMsg('poker_action', { action: 'call' }),
      textMsg('好，我跟注。'),
    ]);
    const actionsBefore = state.currentHandActions.length;
    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    await harness.player.waitForIdle();

    const bot = state.players.find((p) => p.id === 'bot1')!;
    assert.equal(bot.agentStatus, 'error');
    assert.ok(bot.agentError);
    assert.match(bot.agentError!, /连续 3 次/);
    assert.equal(state.currentTurnPlayerId, 'bot1');
    assert.equal(harness.applied.length, 0);
    assert.equal(state.currentHandActions.length, actionsBefore);
    assert.equal(faux.state.callCount, 4);

    const retry = harness.player.retry();
    assert.equal(retry.ok, true);
    await harness.player.waitForIdle();

    assert.deepEqual(harness.applied, [{ type: 'call' }]);
    assert.equal(bot.agentStatus, 'idle');
    assert.equal(bot.agentError, null);
    assert.equal(state.currentTurnPlayerId, 'human1');
    assert.equal(faux.state.callCount, 6);
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: off-turn reaction can chat but poker_action is rejected', async () => {
  const state = createGame();
  const faux = createFaux();
  const store = new AgentDebugStore({ roomId: 'TEST_PLAYER' });
  const harness = createPlayerHarness(state, faux, {
    debugStore: store,
    config: { debug: true },
  });
  try {
    const callRes = applyPlayerAction(
      state,
      'bot1',
      { type: 'call' },
      1_000_000,
      { stepAllIn: true },
    );
    assert.equal(callRes.ok, true);
    assert.equal(state.currentTurnPlayerId, 'human1');

    faux.setResponses([
      toolMsg('table_chat', { text: '我在呢' }),
      textMsg('先不说了'),
      toolMsg('poker_action', { action: 'fold' }),
      textMsg('那我不说了'),
    ]);
    harness.player.enqueueReaction('mention', '玩家「人类玩家」提到了你');
    await harness.player.waitForIdle();
    assert.deepEqual(
      harness.chats.map((c) => c.text),
      ['我在呢'],
    );

    harness.player.enqueueReaction('nudge', '玩家敲了敲你的头像');
    await harness.player.waitForIdle();

    assert.equal(harness.applied.length, 0);
    assert.equal(state.currentTurnPlayerId, 'human1');
    const bot = state.players.find((p) => p.id === 'bot1')!;
    assert.equal(bot.folded, false);
    assert.equal(bot.agentStatus, 'idle');

    const traces = store.getTraces();
    assert.equal(traces.length, 2);
    const nudgeTrace = traces[1];
    const toolResult = nudgeTrace.events.find(
      (event) => event.kind === 'tool_result',
    );
    assert.ok(toolResult);
    if (toolResult) {
      const data = toolResult.data as { isError?: boolean };
      assert.equal(data.isError, true);
    }
    assert.equal(faux.state.callCount, 4);
  } finally {
    harness.player.dispose();
    store.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: table_chat mentioning own hole cards is rejected and not broadcast', async () => {
  const state = createGame();
  const faux = createFaux();
  const store = new AgentDebugStore({ roomId: 'TEST_PLAYER' });
  const harness = createPlayerHarness(state, faux, {
    debugStore: store,
    config: { debug: true },
  });
  try {
    const bot = state.players.find((p) => p.id === 'bot1')!;
    const cardText = formatCards([bot.holeCards[0]]);
    faux.setResponses([
      toolMsg('table_chat', { text: `${cardText} 稳了` }),
      textMsg('那我不说了'),
    ]);
    harness.player.enqueueReaction('mention', '玩家「人类玩家」提到了你');
    await harness.player.waitForIdle();

    assert.equal(harness.chats.length, 0);
    assert.equal(faux.state.callCount, 2);
    const trace = store.getTraces()[0];
    assert.ok(trace);
    const toolResult = trace.events.find(
      (event) => event.kind === 'tool_result',
    );
    assert.ok(toolResult);
    if (toolResult) {
      const data = toolResult.data as { isError?: boolean };
      assert.equal(data.isError, true);
    }
  } finally {
    harness.player.dispose();
    store.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: after hand ends, table_chat may mention previously held hole cards', async () => {
  const state = createGame();
  const faux = createFaux();
  const harness = createPlayerHarness(state, faux);
  try {
    const bot = state.players.find((p) => p.id === 'bot1')!;
    const cardText = formatCards(bot.holeCards);
    assert.equal(
      applyPlayerAction(state, 'bot1', { type: 'call' }, 1_000_000, {
        stepAllIn: true,
      }).ok,
      true,
    );
    assert.equal(
      applyPlayerAction(state, 'human1', { type: 'fold' }, 1_000_001, {
        stepAllIn: true,
      }).ok,
      true,
    );
    assert.equal(state.phase, 'showdown');
    faux.setResponses([
      toolMsg('table_chat', { text: `刚才拿了${cardText}` }),
      textMsg('收工'),
    ]);
    harness.player.enqueueReaction('showdown', '第 1 手摊牌结束');
    await harness.player.waitForIdle();

    assert.deepEqual(
      harness.chats.map((c) => c.text),
      [`刚才拿了${cardText}`],
    );
    assert.equal(faux.state.callCount, 2);
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: turn task takes priority over in-flight reaction and drops queued reactions', async () => {
  const state = createGame();
  const faux = createFaux();
  const gate = Promise.withResolvers<void>();
  const reactionStarted = Promise.withResolvers<void>();
  const calls: string[] = [];
  const harness = createPlayerHarness(state, faux);
  try {
    const responses: FauxResponseStep[] = [
      async (context) => {
        calls.push(extractLastUserText(context));
        reactionStarted.resolve();
        await gate.promise;
        return fauxAssistantMessage(fauxText('好的'));
      },
      async (context) => {
        calls.push(extractLastUserText(context));
        return fauxAssistantMessage(
          fauxToolCall('poker_action', { action: 'call' }),
        );
      },
      fauxAssistantMessage(fauxText('跟注，开始打。')),
    ];
    faux.setResponses(responses);

    harness.player.enqueueReaction('mention', '玩家提到你', {
      valid: () => true,
    });
    await reactionStarted.promise;

    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    harness.player.enqueueReaction('nudge', '玩家敲桌', {
      valid: () => true,
    });
    gate.resolve();
    await harness.player.waitForIdle();

    assert.equal(faux.state.callCount, 3);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes('玩家提到你'));
    assert.ok(calls[1].includes('现在轮到你行动'));
    assert.deepEqual(harness.applied, [{ type: 'call' }]);
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: AGENT_MAX_THINK_MS timeout pauses the turn and retry recovers', async () => {
  const state = createGame();
  const faux = createFaux();
  const stuck = Promise.withResolvers<void>();
  const harness = createPlayerHarness(state, faux, {
    config: { maxThinkMs: 30 },
  });
  try {
    const responses: FauxResponseStep[] = [
      async () => {
        await stuck.promise;
        return fauxAssistantMessage(fauxText('太晚了'));
      },
      fauxAssistantMessage(fauxToolCall('poker_action', { action: 'call' })),
      fauxAssistantMessage(fauxText('跟注。')),
    ];
    faux.setResponses(responses);
    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    await harness.player.waitForIdle();

    const bot = state.players.find((p) => p.id === 'bot1')!;
    assert.equal(bot.agentStatus, 'error');
    assert.match(bot.agentError ?? '', /思考超时/);
    assert.equal(state.currentTurnPlayerId, 'bot1');
    assert.equal(harness.applied.length, 0);

    const retry = harness.player.retry();
    assert.equal(retry.ok, true);
    await harness.player.waitForIdle();
    assert.deepEqual(harness.applied, [{ type: 'call' }]);
    assert.equal(bot.agentStatus, 'idle');
    assert.equal(bot.agentError, null);
    assert.equal(faux.state.callCount, 3);
  } finally {
    harness.player.dispose();
    faux.unregister();
  }
});

test('AgentPlayer: debug trace is complete and persisted as JSONL', async () => {
  const state = createGame();
  const faux = createFaux();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-trace-test-'));
  const liveMessages: ServerWsMessage[] = [];
  const store = new AgentDebugStore({
    roomId: 'TEST_PLAYER',
    dataDir: tempDir,
    liveEmit: (message) => liveMessages.push(message),
    streamFlushMs: 5,
  });
  const harness = createPlayerHarness(state, faux, {
    debugStore: store,
    config: { debug: true },
  });
  try {
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking('先分析对手范围'),
        fauxText('这手牌跟一下'),
        fauxToolCall('poker_action', { action: 'call' }),
      ]),
      fauxAssistantMessage(fauxText('跟注后看翻牌，别急着做大底池。')),
    ]);
    harness.player.onTurn(computeAgentTurnKey(state, 'bot1'));
    await harness.player.waitForIdle();

    const traces = store.getTraces();
    assert.equal(traces.length, 1);
    const trace = traces[0];
    assert.equal(trace.trigger, 'turn');
    assert.equal(trace.botName, '陈默');
    assert.ok(trace.systemPrompt.includes('陈默'));
    assert.ok(trace.observation.includes('你的底牌：'));
    assert.ok(trace.llmContext.length > 0);
    assert.ok(trace.holeCards);
    assert.ok(trace.endedAt);
    assert.deepEqual(trace.finalAction, { type: 'call' });
    assert.equal(trace.finalText, '跟注后看翻牌，别急着做大底池。');
    assert.equal(faux.state.callCount, 2);

    const kinds = trace.events.map((event) => event.kind);
    for (const kind of [
      'prompt',
      'thinking',
      'text',
      'tool_call',
      'tool_result',
      'action',
      'usage',
    ]) {
      assert.ok(kinds.includes(kind as never), `missing trace event kind ${kind}`);
    }
    const thinkingText = trace.events
      .filter((event) => event.kind === 'thinking')
      .map((event) => {
        const data = event.data as { text?: string };
        return data.text ?? '';
      })
      .join('');
    assert.ok(thinkingText.includes('先分析对手范围'));

    assert.ok(
      liveMessages.some((message) => message.type === 'agent_debug_trace_done'),
    );
    assert.ok(
      liveMessages.some((message) => message.type === 'agent_debug_event'),
    );

    const day = new Date(trace.startedAt).toISOString().slice(0, 10);
    const file = path.join(
      tempDir,
      'agent-traces',
      'TEST_PLAYER',
      `${day}.jsonl`,
    );
    assert.ok(fs.existsSync(file));
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.ok(lines.length >= 1);
    const parsed = JSON.parse(lines[0]) as { id: string; finalText?: string };
    assert.equal(parsed.id, trace.id);
    assert.equal(parsed.finalText, '跟注后看翻牌，别急着做大底池。');
  } finally {
    harness.player.dispose();
    store.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
    faux.unregister();
  }
});
