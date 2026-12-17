import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fauxAssistantMessage,
  fauxText,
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
  TableState,
} from '../../src/shared/types';
import { AgentManager } from './agentManager';
import type { AgentRuntimeResult } from './agentPlayer';

let providerCounter = 0;

function createFaux() {
  providerCounter += 1;
  return registerFauxProvider({
    provider: `faux-manager-p-${providerCounter}`,
    models: [{ id: 'faux-model', reasoning: true }],
  });
}

function createRuntimeProvider(faux: ReturnType<typeof registerFauxProvider>) {
  return (): AgentRuntimeResult => ({
    ok: true,
    provider: 'faux',
    modelId: 'faux-model',
    model: faux.getModel('faux-model') as Model<any>,
    thinkingLevel: 'off',
    apiKey: undefined,
    config: {
      provider: 'faux',
      modelId: 'faux-model',
      thinking: 'off',
      apiKey: null,
      contextHands: 30,
      showdownReact: true,
      maxThinkMs: 0,
      debug: false,
    },
  });
}

function addAgent(
  state: TableState,
  id: string,
  name: string,
): void {
  addPlayerToTable(state, { id, name, isBot: true });
  const player = state.players.find((p) => p.id === id)!;
  player.isAgent = true;
  player.agentStatus = 'idle';
  player.agentError = null;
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

function createManagerHarness(
  state: TableState,
  faux: ReturnType<typeof registerFauxProvider>,
) {
  const chats: ChatMessage[] = [];
  const applied: PlayerAction[] = [];
  const manager = new AgentManager({
    roomId: state.roomId,
    getState: () => state,
    applyAction: (botId, action) => {
      applied.push(action);
      const res = applyPlayerAction(state, botId, action, 1_000_000, {
        stepAllIn: true,
      });
      if (!res.ok) {
        applied.pop();
        return { ok: false, error: res.error };
      }
      return { ok: true, label: '已行动' };
    },
    sendChat: (botId, text) => {
      const bot = state.players.find((p) => p.id === botId);
      const message: ChatMessage = {
        id: `chat_${chats.length + 1}`,
        roomId: state.roomId,
        playerId: botId,
        playerName: bot?.name ?? botId,
        text,
        createdAt: 1_000_000 + chats.length,
        isBot: true,
      };
      chats.push(message);
      return message;
    },
    runtimeProvider: createRuntimeProvider(faux),
    configOverride: { debug: false },
    debugEnabled: false,
    reactionCooldownMs: 0,
    chatMinIntervalMs: 0,
  });
  return { manager, chats, applied };
}

test('AgentManager routes mention and nudge activations and agent chat does not trigger bots', async () => {
  const state = createTableState('TEST_MANAGER', 5, 10, 1000, 30, true, false);
  state.botEngine = 'agent';
  addAgent(state, 'bot1', '陈默');
  addAgent(state, 'bot2', '林澈');
  addPlayerToTable(state, { id: 'human1', name: '真人玩家' });
  const faux = createFaux();
  const harness = createManagerHarness(state, faux);
  try {
    for (const p of state.players) {
      if (p.isAgent) harness.manager.registerBot(p);
    }
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall('table_chat', { text: '我在，你说' }),
      ]),
      fauxAssistantMessage(fauxText('先这样')),
      fauxAssistantMessage([
        fauxToolCall('table_chat', { text: '敲我干嘛' }),
      ]),
      fauxAssistantMessage(fauxText('好吧')),
    ]);

    harness.manager.onHumanChat('human1', '真人玩家', '@陈默 来聊聊');
    await harness.manager.waitForIdle();

    assert.equal(harness.chats.length, 1);
    assert.equal(harness.chats[0].playerId, 'bot1');
    assert.equal(harness.chats[0].text, '我在，你说');
    assert.equal(faux.state.callCount, 2);

    harness.manager.onNudge('真人玩家', 'bot2');
    await harness.manager.waitForIdle();

    assert.equal(harness.chats.length, 2);
    assert.equal(harness.chats[1].playerId, 'bot2');
    assert.equal(harness.chats[1].text, '敲我干嘛');
    assert.equal(faux.state.callCount, 4);
  } finally {
    harness.manager.disposeAll();
    faux.unregister();
  }
});

test('AgentManager syncTableState feeds public events, finalizes hands, and triggers showdown reactions', async () => {
  const state = createTableState('TEST_MANAGER_2', 5, 10, 1000, 30, true, false);
  state.botEngine = 'agent';
  addAgent(state, 'bot1', '陈默');
  addPlayerToTable(state, { id: 'human1', name: '真人玩家' });
  const faux = createFaux();
  const harness = createManagerHarness(state, faux);
  const prompts: string[] = [];
  try {
    for (const p of state.players) {
      if (p.isAgent) harness.manager.registerBot(p);
    }
    const started = startNewHand(state, () => 0.5, 1_000_000, {
      stepAllIn: true,
    });
    assert.equal(started.ok, true);
    assert.equal(state.currentTurnPlayerId, 'bot1');
    harness.manager.syncTableState(state);

    const callRes = applyPlayerAction(
      state,
      'bot1',
      { type: 'call' },
      1_000_000,
      { stepAllIn: true },
    );
    assert.equal(callRes.ok, true);
    harness.manager.syncTableState(state);

    const foldRes = applyPlayerAction(
      state,
      'human1',
      { type: 'fold' },
      1_000_000,
      { stepAllIn: true },
    );
    assert.equal(foldRes.ok, true);
    assert.equal(state.phase, 'showdown');

    const responses: FauxResponseStep[] = [
      async (context) => {
        prompts.push(extractLastUserText(context));
        return fauxAssistantMessage([
          fauxToolCall('table_chat', { text: '这手拿下' }),
        ]);
      },
      async (context) => {
        prompts.push(extractLastUserText(context));
        return fauxAssistantMessage(fauxText('收工'));
      },
    ];
    faux.setResponses(responses);
    harness.manager.syncTableState(state);
    await harness.manager.waitForIdle();

    assert.equal(harness.chats.length, 1);
    assert.equal(harness.chats[0].text, '这手拿下');
    assert.equal(prompts.length, 2);
    assert.ok(prompts[0].includes('【第 1 手开始】'));
    assert.ok(prompts[0].includes('陈默 跟注 5'));
    assert.ok(prompts[0].includes('摊牌'));
    assert.ok(prompts[0].includes('陈默 赢得底池'));
    assert.ok(prompts[0].includes('现在不是你的行动回合'));
    assert.equal(faux.state.callCount, 2);

    // Calling sync again at the same showdown state must not re-trigger reactions.
    harness.manager.syncTableState(state);
    await harness.manager.waitForIdle();
    assert.equal(faux.state.callCount, 2);

    const retryUnknown = harness.manager.retry('nope');
    assert.equal(retryUnknown.ok, false);
  } finally {
    harness.manager.disposeAll();
    faux.unregister();
  }
});
