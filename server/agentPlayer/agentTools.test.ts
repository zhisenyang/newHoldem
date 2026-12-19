import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPlayerToTable,
  createTableState,
  startNewHand,
} from '../../src/shared/pokerEngine';
import {
  createAgentTools,
  createChatLimiter,
  validateAgentPokerAction,
  type AgentToolBridge,
} from './agentTools';

function createHeadsUpState() {
  const state = createTableState('TEST_TOOLS', 5, 10, 1000, 30, true, false);
  addPlayerToTable(state, { id: 'bot1', name: '陈默', isBot: true });
  addPlayerToTable(state, { id: 'human1', name: '人类玩家' });
  const started = startNewHand(state, () => 0.5, 1_000_000, {
    stepAllIn: true,
  });
  assert.equal(started.ok, true);
  return state;
}

test('validateAgentPokerAction maps bet / raise / all_in and basic actions', () => {
  const state = createHeadsUpState();
  assert.equal(state.currentTurnPlayerId, 'bot1');

  const fold = validateAgentPokerAction(state, 'bot1', { action: 'fold' });
  assert.equal(fold.ok, true);
  if (fold.ok) assert.deepEqual(fold.action, { type: 'fold' });

  const call = validateAgentPokerAction(state, 'bot1', { action: 'call' });
  assert.equal(call.ok, true);
  if (call.ok) assert.deepEqual(call.action, { type: 'call' });

  const check = validateAgentPokerAction(state, 'bot1', { action: 'check' });
  assert.equal(check.ok, false);

  const raise = validateAgentPokerAction(state, 'bot1', {
    action: 'raise',
    amount: 40,
  });
  assert.equal(raise.ok, true);
  if (raise.ok) {
    assert.deepEqual(raise.action, { type: 'raise', amount: 40 });
    assert.equal(raise.logicalAction, 'raise');
  }

  const allIn = validateAgentPokerAction(state, 'bot1', { action: 'all_in' });
  assert.equal(allIn.ok, true);
  if (allIn.ok) {
    assert.deepEqual(allIn.action, { type: 'raise', amount: 1000 });
    assert.equal(allIn.logicalAction, 'all_in');
  }

  // Opening-bet spot: currentBet === 0 makes bet legal and raise illegal? raise also legal but bet maps distinctly.
  state.currentBet = 0;
  state.lastFullBet = 0;
  state.minRaise = 10;
  for (const p of state.players) p.currentBet = 0;
  const bet = validateAgentPokerAction(state, 'bot1', {
    action: 'bet',
    amount: 25,
  });
  assert.equal(bet.ok, true);
  if (bet.ok) {
    assert.deepEqual(bet.action, { type: 'raise', amount: 25 });
    assert.equal(bet.logicalAction, 'bet');
  }

  // all_in when raising is impossible falls back to an all-in call.
  const shortState = createHeadsUpState();
  const bot = shortState.players.find((p) => p.id === 'bot1')!;
  bot.chips = 3;
  bot.currentBet = 5;
  shortState.currentBet = 10;
  const allInCall = validateAgentPokerAction(shortState, 'bot1', {
    action: 'all_in',
  });
  assert.equal(allInCall.ok, true);
  if (allInCall.ok) assert.deepEqual(allInCall.action, { type: 'call' });
});

test('validateAgentPokerAction rejects illegal amounts, wrong turn, and stale hand', () => {
  const state = createHeadsUpState();

  for (const amount of [undefined, 19, 1001, 40.5, Number.NaN]) {
    const res = validateAgentPokerAction(state, 'bot1', {
      action: 'raise',
      amount,
    });
    assert.equal(res.ok, false, `amount ${String(amount)} should be rejected`);
  }

  const betNotOpening = validateAgentPokerAction(state, 'bot1', {
    action: 'bet',
    amount: 25,
  });
  assert.equal(betNotOpening.ok, false);

  const wrongTurn = validateAgentPokerAction(state, 'human1', {
    action: 'fold',
  });
  assert.equal(wrongTurn.ok, false);

  const staleHand = validateAgentPokerAction(
    state,
    'bot1',
    { action: 'call' },
    { activationHandNumber: state.handNumber - 1 },
  );
  assert.equal(staleHand.ok, false);
  if (!staleHand.ok) assert.match(staleHand.error, /手牌已变化/);
});

test('createAgentTools poker_action does not terminate the turn and throws on bridge failure', async () => {
  const submitted: unknown[] = [];
  let fail = false;
  const bridge: AgentToolBridge = {
    submitAction: (params) => {
      submitted.push(params);
      if (fail) return { ok: false, error: '非法金额' };
      return {
        ok: true,
        label: '跟注 5',
        appliedAction: { type: 'call' },
      };
    },
    sendChat: async (text) => ({ ok: true, text }),
  };
  const tools = createAgentTools(bridge);
  const pokerAction = tools.find((t) => t.name === 'poker_action')!;
  const result = await pokerAction.execute('call_1', {
    action: 'call',
    amount: undefined,
  });
  assert.equal(result.terminate, undefined);
  assert.deepEqual(submitted[0], { action: 'call', amount: undefined });
  assert.equal(result.details.appliedAction.type, 'call');
  assert.match(
    (result.content[0] as { text: string }).text,
    /已执行：跟注 5.*最终回复/s,
  );

  fail = true;
  await assert.rejects(
    () => pokerAction.execute('call_2', { action: 'raise', amount: 9999 }),
    /非法金额/,
  );
});

test('createAgentTools table_chat forwards text and rejects on bridge failure', async () => {
  const sent: string[] = [];
  let rejectChat = false;
  const bridge: AgentToolBridge = {
    submitAction: () => ({ ok: true, label: '让牌', appliedAction: { type: 'check' } }),
    sendChat: async (text) => {
      if (rejectChat) return { ok: false, error: '发言过于频繁' };
      sent.push(text);
      return { ok: true, text };
    },
  };
  const tools = createAgentTools(bridge);
  const tableChat = tools.find((t) => t.name === 'table_chat')!;
  const result = await tableChat.execute('chat_1', { text: '打得不错' });
  assert.equal(result.terminate, undefined);
  assert.deepEqual(sent, ['打得不错']);

  rejectChat = true;
  await assert.rejects(
    () => tableChat.execute('chat_2', { text: '再来一句' }),
    /发言过于频繁/,
  );
});

test('chat limiter caps messages per activation and enforces 1.2s spacing', async () => {
  let current = 1_000_000;
  const sleeps: number[] = [];
  const limiter = createChatLimiter({
    maxPerActivation: 4,
    minIntervalMs: 1200,
    now: () => current,
    sleep: async (ms) => {
      sleeps.push(ms);
      current += ms;
    },
  });

  limiter.reset();
  assert.deepEqual(await limiter.acquire(), { ok: true });
  assert.deepEqual(await limiter.acquire(), { ok: true });
  assert.deepEqual(sleeps, [1200]);
  current += 3000;
  assert.deepEqual(await limiter.acquire(), { ok: true });
  assert.deepEqual(await limiter.acquire(), { ok: true });
  assert.deepEqual(sleeps, [1200, 1200]);
  const fifth = await limiter.acquire();
  assert.equal(fifth.ok, false);
  if (!fifth.ok) assert.match(fifth.error, /最多发送 4 条/);

  limiter.reset();
  current += 500;
  const nextActivation = await limiter.acquire();
  assert.deepEqual(nextActivation, { ok: true });
  assert.equal(sleeps.length, 3);
  assert.equal(sleeps[2], 700);
});

test('chat limiter defaults to unlimited messages with no spacing', async () => {
  const limiter = createChatLimiter({ now: () => 1_000_000 });
  for (let i = 0; i < 12; i++) {
    assert.deepEqual(await limiter.acquire(), { ok: true });
  }
});
