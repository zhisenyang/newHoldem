import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPlayerToTable,
  applyPlayerAction,
  createTableState,
  getAvailableActions,
  sanitizeTableForPlayer,
  startNewHand,
} from '../../src/shared/pokerEngine';
import {
  buildAgentPrompt,
  buildSquidSection,
  buildSystemPrompt,
  chatMentionsHoleCards,
  formatCards,
  formatHandSummary,
} from './agentPrompt';

function createHeadsUpState() {
  const state = createTableState('TEST_PROMPT', 5, 10, 1000, 30, true, false);
  addPlayerToTable(state, { id: 'bot1', name: '陈默', isBot: true });
  addPlayerToTable(state, { id: 'human1', name: '人类玩家' });
  const started = startNewHand(state, () => 0.5, 1_000_000, {
    stepAllIn: true,
  });
  assert.equal(started.ok, true);
  return state;
}

test('buildAgentPrompt only exposes public info and never leaks unrevealed opponent cards', () => {
  const state = createHeadsUpState();
  const bot = state.players.find((p) => p.id === 'bot1')!;
  const opponent = state.players.find((p) => p.id === 'human1')!;

  const view = sanitizeTableForPlayer(state, 'bot1');
  assert.equal(view.players.find((p) => p.id === 'human1')?.holeCards, null);

  const prompt = buildAgentPrompt({
    view,
    botId: 'bot1',
    events: ['陈默 小盲 5', '人类玩家 大盲 10'],
    trigger: 'turn',
    includeHandMarker: true,
    isTurn: true,
  });

  assert.ok(
    prompt.includes(formatCards(bot.holeCards)),
    'own hole cards should be visible',
  );
  const opponentCards = formatCards(opponent.holeCards);
  assert.equal(
    prompt.includes(opponentCards),
    false,
    'opponent hidden hole cards must not appear in observation',
  );
  for (const card of opponent.holeCards) {
    assert.equal(
      prompt.includes(formatCards([card])),
      false,
      `hidden card ${formatCards([card])} leaked into prompt`,
    );
  }
  assert.ok(prompt.includes('【第 1 手开始】'));
  assert.ok(prompt.includes('你的底牌：'));
  assert.ok(prompt.includes('底牌 未知'));
});

test('buildAgentPrompt preserves incremental event order and legal action ranges', () => {
  const state = createHeadsUpState();
  const available = getAvailableActions(state, 'bot1');
  assert.ok(available);
  const view = sanitizeTableForPlayer(state, 'bot1');
  const prompt = buildAgentPrompt({
    view,
    botId: 'bot1',
    events: ['事件一：翻牌发出', '事件二：对手跟注', '事件三：轮到你行动'],
    trigger: 'turn',
    includeHandMarker: false,
    isTurn: true,
  });

  const idx1 = prompt.indexOf('事件一');
  const idx2 = prompt.indexOf('事件二');
  const idx3 = prompt.indexOf('事件三');
  assert.ok(idx1 > 0 && idx2 > idx1 && idx3 > idx2);

  assert.ok(prompt.includes(`${available.minRaiseTo}–${available.maxRaiseTo}`));
  assert.ok(prompt.includes('check（过牌）'));
  assert.ok(prompt.includes('call（跟注）'));
  assert.ok(prompt.includes('all_in（全下）'));
  assert.ok(prompt.includes('现在轮到你行动'));
  assert.ok(prompt.includes('请调用 poker_action 提交一个合法动作'));
  assert.ok(prompt.includes('不会立刻结束'));
  assert.ok(prompt.includes('次数不限'));
  assert.ok(prompt.includes('amount 表示你行动后在本街的累计下注总额'));
});

test('buildAgentPrompt for off-turn reactions forbids poker_action and includes trigger detail', () => {
  const state = createHeadsUpState();
  const view = sanitizeTableForPlayer(state, 'bot1');
  const prompt = buildAgentPrompt({
    view,
    botId: 'bot1',
    events: ['人类玩家: 陈默 你在吗'],
    trigger: 'mention',
    triggerDetail: '玩家「人类玩家」在牌桌聊天中提到你：「陈默 你在吗」。',
    includeHandMarker: false,
    isTurn: false,
  });
  assert.ok(prompt.includes('玩家「人类玩家」在牌桌聊天中提到你'));
  assert.ok(prompt.includes('现在不是你的行动回合'));
  assert.ok(prompt.includes('不要调用 poker_action'));
  assert.ok(prompt.includes('发言是可选的'));
  assert.ok(prompt.includes('次数不限'));
  assert.ok(prompt.includes('提及任何底牌'));
});

test('buildAgentPrompt allows free speech after hand ends and forbids leaks while active', () => {
  const state = createHeadsUpState();
  const activeView = sanitizeTableForPlayer(state, 'bot1');
  const activePrompt = buildAgentPrompt({
    view: activeView,
    botId: 'bot1',
    events: [],
    trigger: 'turn',
    includeHandMarker: false,
    isTurn: true,
  });
  assert.ok(activePrompt.includes('牌局进行中：不要在聊天中提及任何底牌'));

  assert.equal(
    applyPlayerAction(state, 'bot1', { type: 'call' }, 1_000_001, {
      stepAllIn: true,
    }).ok,
    true,
  );
  assert.equal(
    applyPlayerAction(state, 'human1', { type: 'fold' }, 1_000_002, {
      stepAllIn: true,
    }).ok,
    true,
  );
  assert.equal(state.phase, 'showdown');
  const endedView = sanitizeTableForPlayer(state, 'bot1');
  const endedPrompt = buildAgentPrompt({
    view: endedView,
    botId: 'bot1',
    events: [],
    trigger: 'showdown',
    includeHandMarker: false,
    isTurn: false,
  });
  assert.ok(endedPrompt.includes('本手已结束：你可以自由发言，也可以聊自己刚才的底牌'));
  assert.equal(endedPrompt.includes('牌局进行中：不要在聊天中提及任何底牌'), false);
});

test('chatMentionsHoleCards blocks hole cards, hand strength, and card ranks in chat', () => {
  const cards = [
    { suit: 'spades' as const, rank: 14 as const },
    { suit: 'hearts' as const, rank: 13 as const },
  ];
  assert.equal(chatMentionsHoleCards('我有A♠，稳了', cards), true);
  assert.equal(chatMentionsHoleCards('黑桃A 不错', cards), true);
  assert.equal(chatMentionsHoleCards('AKs 直接推', cards), true);
  assert.equal(chatMentionsHoleCards('AK 冲', cards), true);
  assert.equal(chatMentionsHoleCards('A 和 K 都来了', cards), true);
  assert.equal(chatMentionsHoleCards('我拿一对', cards), true);
  assert.equal(chatMentionsHoleCards('我有A', cards), true);
  assert.equal(chatMentionsHoleCards('我这边有个K', cards), true);
  assert.equal(chatMentionsHoleCards('A高就推了', cards), true);
  assert.equal(chatMentionsHoleCards('这手听牌了', cards), true);
  assert.equal(chatMentionsHoleCards('今天气氛不错', cards), false);
  assert.equal(chatMentionsHoleCards('🔥🔥', cards), false);
  assert.equal(chatMentionsHoleCards('打得好', []), false);
  assert.equal(chatMentionsHoleCards('我有底牌', []), true);
});

test('formatHandSummary produces a deterministic one-line summary and system prompt has persona rules', () => {
  const line1 = formatHandSummary({
    handNumber: 12,
    holeCardsKey: 'AKo',
    positionAbbr: 'BTN',
    actions: ['加注至 40', '跟注 120'],
    resultText: '弃牌',
    netChips: -240,
  });
  assert.equal(line1, '#12 BTN 拿 AKo，加注至 40、跟注 120，弃牌 -240');
  const line2 = formatHandSummary({
    handNumber: 13,
    holeCardsKey: 'QQ',
    positionAbbr: 'SB',
    actions: [],
    resultText: '赢得底池 300',
    netChips: 180,
  });
  assert.equal(line2, '#13 SB 拿 QQ，未行动，赢得底池 300 +180');

  const system = buildSystemPrompt('陈默');
  assert.ok(system.includes('陈默'));
  assert.ok(system.includes('真人牌友'));
  assert.ok(system.includes('不需要追求 GTO 最优解'));
  assert.ok(system.includes('绝对禁止在 table_chat 中提到自己的底牌'));
  assert.ok(system.includes('table_chat 是可选工具'));
  assert.ok(system.includes('poker_action'));
  assert.ok(system.includes('table_chat'));
});


test('buildAgentPrompt includes full Squid rules and every player squid holding', () => {
  const state = createTableState(
    'SQUID_PROMPT',
    100,
    200,
    50_000,
    30,
    true,
    {
      enabled: true,
      mode: 'progressive',
      bountyPerSquid: 500,
      multiplierRule: 'double',
      maxMultiplier: 8,
      squidCountPreset: 'n_plus_3',
      allowMultiplePerPlayer: true,
      endOnSingleZero: true,
      splitPotRule: 'main_winner',
      sevenTwoBonus: 200,
      autoRestartRound: true,
    },
  );
  addPlayerToTable(state, { id: 'p0', name: '陈默' });
  addPlayerToTable(state, { id: 'p1', name: '人类玩家' });
  addPlayerToTable(state, { id: 'p2', name: '林澈' });
  assert.equal(startNewHand(state, () => 0.5, 1_000_000, { stepAllIn: true }).ok, true);
  state.squidGame.playerSquids = { p0: 2, p1: 1, p2: 0 };
  state.squidGame.remainingSquids = 3;

  const view = sanitizeTableForPlayer(state, 'p2');
  const prompt = buildAgentPrompt({
    view,
    botId: 'p2',
    events: [],
    trigger: 'turn',
    includeHandMarker: false,
    isTurn: true,
  });
  assert.ok(prompt.includes('【鱿鱼游戏（公开规则与当前持仓）】'));
  assert.ok(prompt.includes('多鱿鱼累进'));
  assert.ok(prompt.includes('单价：500 筹码'));
  assert.ok(prompt.includes('翻倍（第 n 只折算 2^(n-1)×，单只封顶 8×）'));
  assert.ok(prompt.includes('结算触发'));
  assert.ok(prompt.includes('结算方式'));
  assert.ok(prompt.includes('7-2 彩头'));
  assert.ok(prompt.includes('200 筹码'));
  assert.ok(prompt.includes('陈默：2 只 · 折算 3× · 已上岸'));
  assert.ok(prompt.includes('人类玩家：1 只 · 折算 1× · 已上岸'));
  assert.ok(prompt.includes('林澈（你）：0 只 · 折算 0× · 未上岸'));
  assert.ok(prompt.includes('当前处于鱿鱼泡沫期'));
  assert.ok(prompt.includes('未上岸 1 人'));
  assert.ok(prompt.includes('你的处境：持有 0 只'));

  // Disabled squid game produces no squid section.
  const cashState = createHeadsUpState();
  const cashView = sanitizeTableForPlayer(cashState, 'bot1');
  assert.equal(buildSquidSection(cashView, 'bot1'), '');
});

test('buildSquidSection describes standup mode limits and single-zero trigger', () => {
  const state = createTableState(
    'SQUID_STANDUP_PROMPT',
    10,
    20,
    2000,
    30,
    true,
    {
      enabled: true,
      mode: 'standup',
      bountyPerSquid: 100,
      sevenTwoBonus: 0,
    },
  );
  addPlayerToTable(state, { id: 'p0', name: '甲' });
  addPlayerToTable(state, { id: 'p1', name: '乙' });
  startNewHand(state, () => 0.5, 1_000_000, { stepAllIn: true });
  state.squidGame.playerSquids = { p0: 1, p1: 0 };
  state.squidGame.remainingSquids = 0;
  const view = sanitizeTableForPlayer(state, 'p1');
  const section = buildSquidSection(view, 'p1');
  assert.ok(section.includes('站立模式'));
  assert.ok(section.includes('每人限拿：1 只'));
  assert.ok(section.includes('站立模式下'));
  assert.ok(section.includes('7-2 彩头：本桌未启用'));
  assert.ok(section.includes('甲：1 只 · 折算 1× · 已上岸'));
  assert.ok(section.includes('乙（你）：0 只 · 折算 0× · 未上岸'));
});
