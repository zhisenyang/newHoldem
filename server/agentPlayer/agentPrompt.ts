import { getBotPersonality } from '../botAi';
import {
  computeNextSquidMarginalUnits,
  computeWeightedSquidUnits,
} from '../../src/shared/squidGame';
import type {
  AgentTrigger,
  Card,
  ClientPlayerView,
  ClientTableView,
  HandEvaluation,
} from '../../src/shared/types';

export interface AgentHandNote {
  handNumber: number;
  holeCardsKey: string; // e.g. AKo / QQ
  positionAbbr: string; // e.g. BTN / SB / BB / UTG
  actions: string[];
  resultText?: string;
  netChips?: number;
}

const SUIT_SYMBOL: Record<Card['suit'], string> = {
  spades: '♠',
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
};

const RANK_LABEL: Record<number, string> = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: 'T',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

export function formatCard(card: Card): string {
  if (card.joker) {
    return card.joker === 'big' ? '大王' : '小王';
  }
  return `${RANK_LABEL[card.rank] ?? card.rank}${SUIT_SYMBOL[card.suit]}`;
}

export function formatCards(cards: Card[] | null | undefined): string {
  if (!cards || cards.length === 0) return '无';
  return cards.map(formatCard).join(' ');
}

export function formatHoleCardsKey(cards: Card[]): string {
  if (cards.length < 2) return formatCards(cards);
  const [a, b] = cards;
  const ra = RANK_LABEL[a.rank] ?? String(a.rank);
  const rb = RANK_LABEL[b.rank] ?? String(b.rank);
  if (a.rank === b.rank) {
    return `${ra}${rb}`;
  }
  const high = a.rank >= b.rank ? ra : rb;
  const low = a.rank >= b.rank ? rb : ra;
  return `${high}${low}${a.suit === b.suit ? 's' : 'o'}`;
}

const PHASE_LABEL: Record<ClientTableView['phase'], string> = {
  waiting: '等待开局',
  preflop: '翻前',
  flop: '翻牌圈',
  turn: '转牌圈',
  river: '河牌圈',
  showdown: '摊牌结算',
};

const POSITION_CN: Record<string, string> = {
  BTN: '庄位',
  'BTN/SB': '庄位/小盲',
  SB: '小盲',
  BB: '大盲',
  UTG: '枪口位',
  'UTG+1': '枪口位+1',
  'UTG+2': '枪口位+2',
  'UTG+3': '枪口位+3',
  MP: '中位',
  LJ: '劫位',
  HJ: '关位前',
  CO: '关位',
};

export interface PositionInfo {
  abbr: string;
  label: string;
}

function nonBlindPositions(count: number): string[] {
  const standard: Record<number, string[]> = {
    1: ['UTG'],
    2: ['UTG', 'CO'],
    3: ['UTG', 'HJ', 'CO'],
    4: ['UTG', 'UTG+1', 'HJ', 'CO'],
    5: ['UTG', 'UTG+1', 'MP', 'HJ', 'CO'],
    6: ['UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO'],
    7: ['UTG', 'UTG+1', 'UTG+2', 'MP', 'LJ', 'HJ', 'CO'],
  };
  if (standard[count]) return standard[count];
  const extra: string[] = [];
  for (let i = 0; i < count - 5; i++) {
    extra.push(i === 0 ? 'UTG' : i === 1 ? 'UTG+1' : `UTG+${i}`);
  }
  return [...extra, 'MP', 'LJ', 'HJ', 'CO'].slice(-count);
}

export function getPositionInfo(
  view: ClientTableView,
  playerId: string,
): PositionInfo {
  const sorted = [...view.players].sort((a, b) => a.seatIndex - b.seatIndex);
  const inHand = sorted.filter((p) => p.inHand);
  const pool = inHand.length >= 2 ? inHand : sorted;
  const target = pool.find((p) => p.id === playerId);
  if (!target) return { abbr: '-', label: '未知位置' };

  if (pool.length === 2) {
    if (target.seatIndex === view.dealerSeatIndex) {
      return { abbr: 'BTN/SB', label: '庄位/小盲 (BTN/SB)' };
    }
    return { abbr: 'BB', label: '大盲 (BB)' };
  }

  const make = (abbr: string): PositionInfo => ({
    abbr,
    label: `${POSITION_CN[abbr] ?? abbr} (${abbr})`,
  });

  if (target.seatIndex === view.smallBlindSeatIndex) return make('SB');
  if (target.seatIndex === view.bigBlindSeatIndex) return make('BB');
  if (target.seatIndex === view.dealerSeatIndex) return make('BTN');

  const bbSeat = view.bigBlindSeatIndex;
  if (bbSeat === null || view.dealerSeatIndex < 0) {
    return { abbr: '-', label: '未知位置' };
  }

  // Walk clockwise from BB to BTN, collecting the non-blind seats in action order.
  const beforeButton: ClientPlayerView[] = [];
  const ordered = [...pool].sort((a, b) => a.seatIndex - b.seatIndex);
  const startIdx =
    ordered.findIndex((p) => p.seatIndex === bbSeat) >= 0
      ? ordered.findIndex((p) => p.seatIndex === bbSeat)
      : 0;
  for (let step = 1; step <= ordered.length; step++) {
    const p = ordered[(startIdx + step) % ordered.length];
    if (!p || p.seatIndex === view.dealerSeatIndex) break;
    if (
      p.seatIndex === view.smallBlindSeatIndex ||
      p.seatIndex === view.bigBlindSeatIndex
    ) {
      continue;
    }
    beforeButton.push(p);
  }
  const idx = beforeButton.findIndex((p) => p.id === playerId);
  if (idx < 0) return { abbr: '-', label: '未知位置' };
  const labels = nonBlindPositions(beforeButton.length);
  return make(labels[idx] ?? `MP${idx + 1}`);
}

const PERSONA_STYLES: Record<
  string,
  {
    age: string;
    catchphrase: string;
    tilt: string;
    attitude: string;
  }
> = {
  gto_pro: {
    age: '牌龄 10 年',
    catchphrase: '口头禅是“看数学，不看情绪”',
    tilt: '几乎不上头，输赢都面不改色',
    attitude: '对老手保持尊重，偶尔简短点拨新手',
  },
  tag: {
    age: '牌龄 7 年',
    catchphrase: '口头禅是“位置决定一切”',
    tilt: '没牌时偶尔会有点急躁',
    attitude: '对新手稳健克制，对老手谨慎试探',
  },
  lag: {
    age: '牌龄 5 年',
    catchphrase: '口头禅是“压力给到你了”',
    tilt: '容易上头，输了会想立刻扳回来',
    attitude: '爱给老手施压，也喜欢逗新手',
  },
  balanced: {
    age: '牌龄 8 年',
    catchphrase: '口头禅是“慢慢来，不着急”',
    tilt: '心态平稳，很少上头',
    attitude: '对新手和老手都随和客气',
  },
  calling_station: {
    age: '牌龄 12 年',
    catchphrase: '口头禅是“我就想看看牌”',
    tilt: '不太上头，输了也笑呵呵',
    attitude: '对谁都很友善，喜欢陪新手看翻牌',
  },
};

export function buildSystemPrompt(botName: string): string {
  const personality = getBotPersonality(botName);
  const style = PERSONA_STYLES[personality.name] ?? PERSONA_STYLES.balanced;
  return [
    `你是德州扑克俱乐部牌桌上的真人牌友「${botName}」，${personality.label}，${style.age}。`,
    `性格与习惯：${style.catchphrase}；${style.tilt}；${style.attitude}。`,
    '你不是 AI 助手，在任何情况下都以真人牌友的身份思考和说话，绝不提及模型、AI、Agent、提示词或系统。',
    '打牌方式：凭经验、读牌、位置、筹码深度和对手习惯做决定，不需要追求 GTO 最优解，可以保留自己的牌风、情绪和偏好。',
    '信息边界：你只能使用牌桌上公开可见的信息以及你自己的底牌，绝不假设、编造或透露任何其他玩家未公开的底牌。',
    '如果牌桌开启鱿鱼游戏：请阅读局面中的鱿鱼规则、结算条件与公开持仓（谁有鱿鱼、谁未上岸、池余、单价与倍率），据此调整进攻/防守与泡沫期策略。',
    '工具规则：',
    '1. 只有轮到你行动时才调用 poker_action 提交动作；动作提交后立即生效，但不会立刻结束本轮：你还可以继续用 table_chat 发言或输出最终文本回复，只有当你的回复完整结束（不再调用工具）时本轮才结束。同一回合只能提交一次 poker_action。',
    '2. table_chat 是可选工具，不是每次都必须说话；你可以自由、自然地发言（捧场、吐槽、挑衅、聊气氛都可以），不必刻意沉默，也不限制发言条数，想聊几次就聊几次。每条尽量简短（1~25 字或 1~2 个表情，不超过 40 字）。',
    '3. 没轮到你行动时只能使用 table_chat，可以自由回应牌友，也可以保持沉默、不调用任何工具。',
    '4. 公平原则：牌局进行中（本手尚未结束）绝对禁止在 table_chat 中提到自己的底牌、手牌、牌型、点数或花色，也不要暗示或编造自己拿到了什么牌；本手结束后（摊牌/结算阶段）可以自由发言，包括聊自己刚才的底牌。除此之外可以自由聊天。',
    '5. 受到提醒“轮到你”时，本轮必须调用 poker_action 提交合法动作；提交后可以继续发言，再用最终回复自然收尾。',
  ].join('\n');
}

export interface AgentPromptInput {
  view: ClientTableView;
  botId: string;
  events?: string[];
  trigger: AgentTrigger;
  triggerDetail?: string;
  includeHandMarker?: boolean;
  isTurn: boolean;
  mode?: 'agent' | 'playerCoach';
}

function getCurrentHandActionLines(view: ClientTableView): string[] {
  const marker = `--- 第 ${view.handNumber} 局开始`;
  const markerIdx = view.actionLog.findIndex((line) => line.includes(marker));
  if (markerIdx >= 0) {
    return view.actionLog.slice(0, markerIdx + 1).reverse();
  }
  const timeline = view.analytics?.currentPotTimeline ?? [];
  if (timeline.length > 0) {
    return timeline.map((item) => {
      const street =
        item.street === 'preflop'
          ? '翻前'
          : item.street === 'flop'
            ? '翻牌'
            : item.street === 'turn'
              ? '转牌'
              : item.street === 'river'
                ? '河牌'
                : item.street;
      return `[${street}] ${item.actorName} ${item.actionLabel}`;
    });
  }
  return [...view.actionLog].slice(0, 8).reverse();
}

function statusText(p: ClientPlayerView): string {
  if (!p.inHand) return '未参与本手';
  if (p.folded) return '已弃牌';
  if (p.allIn) return '全下';
  return '在局';
}

function formatPlayersLines(view: ClientTableView, botId: string): string[] {
  const sorted = [...view.players].sort((a, b) => a.seatIndex - b.seatIndex);
  return sorted.map((p) => {
    const pos = getPositionInfo(view, p.id).abbr;
    const cards =
      p.holeCards && p.holeCards.length === 2
        ? formatCards(p.holeCards)
        : '未知';
    const youTag = p.id === botId ? '（你）' : '';
    return `- 座位${p.seatIndex + 1} ${p.name}${youTag} 位置 ${pos}｜筹码 ${p.chips}｜本街下注 ${p.currentBet}｜${statusText(p)}｜底牌 ${cards}`;
  });
}

function formatHandEvaluation(evaluation: HandEvaluation | null): string {
  if (!evaluation) return '暂无';
  const best = formatCards(evaluation.bestCards);
  return `${evaluation.categoryName}（最佳 5 张：${best}）`;
}

export function buildLegalActionsText(view: ClientTableView): string {
  const available = view.myAvailableActions;
  if (!available) {
    return '当前不是你的行动回合，没有可用的出牌动作。你只能使用 table_chat（也可以保持沉默）。';
  }
  const lines = [
    `- check（过牌）：${available.canCheck ? '可用' : '不可用，当前需要跟注或弃牌'}`,
    `- call（跟注）：${
      available.canCall
        ? `可用，需跟注 ${available.callAmount}`
        : '不可用，当前无需跟注'
    }`,
    `- fold（弃牌）：可用`,
    `- bet（下注）：${
      available.canRaise
        ? available.isOpeningBet
          ? `可用，amount 填下注后的本街总额，范围 ${available.minRaiseTo}–${available.maxRaiseTo}（整数）`
          : '当前本街已有人下注，不适用 bet，请用 raise'
        : '不可用（筹码不足或已被加注锁定）'
    }`,
    `- raise（加注）：${
      available.canRaise
        ? `可用，amount 填加注后的本街总额，范围 ${available.minRaiseTo}–${available.maxRaiseTo}（整数）`
        : '不可用（筹码不足或已被加注锁定）'
    }`,
    `- all_in（全下）：${
      available.canRaise
        ? `可用，全部下注至 ${available.maxRaiseTo}`
        : available.canCall
          ? `可用，跟注全下 ${available.callAmount}`
          : '不可用'
    }`,
    '注意：amount 表示你行动后在本街的累计下注总额，不是你本次额外投入的筹码。',
  ];
  return lines.join('\n');
}

export function buildSquidSection(view: ClientTableView, botId: string): string {
  const squid = view.squidGame;
  if (!squid?.config?.enabled) return '';
  const cfg = squid.handConfigSnapshot ?? squid.config;
  const modeLabel =
    cfg.mode === 'standup'
      ? '站立模式（每人本轮最多 1 只鱿鱼，固定平价倍率，剩 1 人未上岸即结算）'
      : cfg.mode === 'classic'
        ? '经典多鱿鱼（可拿多只，按配置倍率折算）'
        : '多鱿鱼累进（可拿多只，按配置倍率累进折算）';
  const multiplierLabel =
    cfg.multiplierRule === 'double'
      ? `翻倍（第 n 只折算 2^(n-1)×，单只封顶 ${cfg.maxMultiplier}×）`
      : cfg.multiplierRule === 'linear'
        ? `阶梯（第 n 只折算 n×，累计 1+2+…+n，单只封顶 ${cfg.maxMultiplier}×）`
        : '平价（每只固定 1×）';
  const splitLabel =
    cfg.splitPotRule === 'all_winners'
      ? '主池平分时所有主池赢家都可各拿 1 只（按庄位顺时针依次发放，直至池空）'
      : cfg.splitPotRule === 'none'
        ? '主池平分时不发鱿鱼（唯一主池赢家才拿）'
        : '主池平分时仅庄位顺时针第一位主池赢家拿（唯一主池赢家直接拿）';
  const singleCap = cfg.mode === 'standup' || !cfg.allowMultiplePerPlayer;
  const participants = squid.activeParticipantIds;
  const zeroCount = participants.filter(
    (id) => (squid.playerSquids[id] ?? 0) === 0,
  ).length;
  const isBubble =
    squid.remainingSquids > 0 && (zeroCount <= 2 || squid.remainingSquids <= 2);

  const lines: string[] = [];
  lines.push(
    `【鱿鱼游戏（公开规则与当前持仓）】`,
    `模式：${modeLabel}；单价：${cfg.bountyPerSquid} 筹码 / 每 1× 折算倍；倍率：${multiplierLabel}；每人限拿：${singleCap ? '1 只' : '可拿多只'}。`,
    `拿鱿鱼资格：每手主池赢家从池中拿 1 只；${splitLabel}；中途入座的玩家本轮不参与，下一轮起参与。`,
    `结算触发：① 鱿鱼池发完（余 0 只）；② ${
      cfg.mode === 'standup'
        ? '站立模式下'
        : cfg.endOnSingleZero
          ? '开启“仅剩 1 人未上岸即结算”且本轮开局人数 ≥3 时'
          : '未开启单零结算，仅池空时'
    }只剩 1 名参与者 0 鱿鱼。`,
    `结算方式：所有 0 鱿鱼（未上岸）参与者都要向每位已拿鱿鱼者按「对方折算倍数 × 单价」赔付，最多赔到自己的剩余筹码；多名未上岸者各赔各的，零和划转；全员都有鱿鱼则免罚。`,
    cfg.sevenTwoBonus > 0
      ? `7-2 彩头：若唯一主池赢家底牌是 7-2，其他每位入局玩家向其支付 ${cfg.sevenTwoBonus} 筹码（不超过自身剩余筹码），赢家亮牌。`
      : '7-2 彩头：本桌未启用。',
    `当前：第 ${squid.roundNumber} 轮 · 池余 ${squid.remainingSquids}/${squid.totalSquidsInRound} 只 · 未上岸 ${zeroCount} 人${
      isBubble ? ' · 当前处于鱿鱼泡沫期（未上岸 ≤2 人或池余 ≤2 只）' : ''
    }。`,
  );
  if (squid.pendingConfig) {
    lines.push('（提示：房主已保存新的鱿鱼规则，将在下一轮生效。）');
  }

  const sortedPlayers = [...view.players].sort(
    (a, b) => a.seatIndex - b.seatIndex,
  );
  const holdingsLines: string[] = [];
  for (const p of sortedPlayers) {
    const isYou = p.id === botId;
    const youTag = isYou ? '（你）' : '';
    if (squid.roundNumber === 0 || participants.length === 0) {
      holdingsLines.push(`- ${p.name}${youTag}：0 只（本轮尚未开轮）`);
      continue;
    }
    if (!participants.includes(p.id)) {
      holdingsLines.push(`- ${p.name}${youTag}：本轮未参与（下轮起参与）`);
      continue;
    }
    const count = squid.playerSquids[p.id] ?? 0;
    const units = computeWeightedSquidUnits(
      count,
      cfg.multiplierRule,
      cfg.maxMultiplier,
    );
    holdingsLines.push(
      `- ${p.name}${youTag}：${count} 只 · 折算 ${units}× · ${
        count > 0 ? '已上岸（结算可收赔付）' : '未上岸（结算需赔付）'
      }`,
    );
  }
  lines.push('当前玩家鱿鱼持仓：', ...holdingsLines);
  const myCount = squid.playerSquids[botId] ?? 0;
  const nextMarginal = computeNextSquidMarginalUnits(
    myCount,
    cfg.multiplierRule,
    cfg.maxMultiplier,
  );
  lines.push(
    `你的处境：持有 ${myCount} 只（当前折算 ${computeWeightedSquidUnits(
      myCount,
      cfg.multiplierRule,
      cfg.maxMultiplier,
    )}×）；再拿 1 只的边际倍数为 ${nextMarginal}×（约 ${nextMarginal * cfg.bountyPerSquid} 筹码价值）。`,
  );
  return lines.join('\n');
}

export function buildAgentPrompt(input: AgentPromptInput): string {
  const {
    view,
    botId,
    events = [],
    trigger,
    triggerDetail,
    includeHandMarker = false,
    isTurn,
  } = input;
  const own = view.players.find((p) => p.id === botId) ?? null;
  const ownPos = own ? getPositionInfo(view, botId) : { abbr: '-', label: '未知' };
  const marker = `【第 ${view.handNumber} 手开始】`;
  const eventsAlreadyMarkedCurrentHand = events.some((line) =>
    line.includes(marker),
  );

  const sections: string[] = [];
  if (includeHandMarker && !eventsAlreadyMarkedCurrentHand) {
    sections.push(`${marker}（盲注 ${view.smallBlind}/${view.bigBlind}）`);
  }

  if (trigger === 'mention' || trigger === 'nudge' || trigger === 'showdown') {
    if (triggerDetail) sections.push(triggerDetail);
  } else if (trigger === 'retry') {
    sections.push('上一轮决策失败，牌桌重试了你的行动。请根据当前局面重新决策。');
  }

  if (events.length > 0) {
    sections.push(
      `【自你上次收到消息以来牌桌发生的事件】\n${events
        .map((line, idx) => `${idx + 1}. ${line}`)
        .join('\n')}`,
    );
  } else {
    sections.push('【自你上次收到消息以来牌桌发生的事件】（无新增事件）');
  }

  const holeCardsText =
    own?.holeCards && own.holeCards.length === 2
      ? formatCards(own.holeCards)
      : '未知（你已弃牌或未参与本手）';
  const actionLines = getCurrentHandActionLines(view);
  const boardText = formatCards(view.communityCards);
  const situationLines = [
    `第 ${view.handNumber} 手 · ${PHASE_LABEL[view.phase]} · 盲注 ${view.smallBlind}/${view.bigBlind}`,
    `底池 ${view.pot} · 本街最大下注 ${view.currentBet} · 最小加注增量 ${view.minRaise}`,
    own
      ? `你：${own.name}｜位置 ${ownPos.label}｜筹码 ${own.chips}｜本街已下注 ${own.currentBet}`
      : `你：${botId}｜位置 ${ownPos.label}`,
    `你的底牌：${holeCardsText}`,
    `你的当前牌型：${formatHandEvaluation(view.myHandEvaluation)}`,
    `公共牌：${boardText}`,
  ];
  sections.push(`【当前牌局】\n${situationLines.join('\n')}`);

  sections.push(
    `【本手行动线】\n${
      actionLines.length > 0 ? actionLines.join('\n') : '（暂无行动）'
    }`,
  );

  sections.push(`【牌桌上的玩家】\n${formatPlayersLines(view, botId).join('\n')}`);

  const squidSection = buildSquidSection(view, botId);
  if (squidSection) sections.push(squidSection);

  sections.push(`【合法动作】\n${buildLegalActionsText(view)}`);

  const handInProgress =
    view.phase !== 'waiting' && view.phase !== 'showdown';
  const fairnessLine = handInProgress
    ? '牌局进行中：不要在聊天中提及任何底牌、手牌、牌型、点数或花色，也不要暗示自己拿到了什么牌。'
    : '本手已结束：你可以自由发言，也可以聊自己刚才的底牌。';

  if (isTurn && input.mode === 'playerCoach') {
    sections.push(
      [
        '【行动要求】',
        '现在轮到这位玩家行动。你是他脑海里的另一道声音：先用 1~4 句简短自然的中文说出你的决策解析（看到了什么、准备怎么做、为什么；不要在正文里写英文思考过程），并调用 suggest_action 工具给出你建议的动作与金额。提交工具后本轮不会立刻结束，请继续输出最终中文回复收尾；回复完成后本轮才结束。',
        '你只给建议，不能替玩家操作牌局，最终由玩家自己决定；建议动作必须符合上面的合法动作与金额范围。GTO 只是参考，请结合对手行动、赔率、筹码深度、位置与牌面自行判断。',
        '如果工具返回错误，请根据错误修正后重新调用 suggest_action。',
      ].join('\n'),
    );
  } else if (isTurn) {
    sections.push(
      [
        '【行动要求】',
        '现在轮到你行动。请调用 poker_action 提交一个合法动作；提交后动作立即生效但本轮不会立刻结束，你可以继续调用 table_chat 发言（次数不限），也可以直接输出最终文本回复。只有你的最终回复完整输出且不再调用工具时，本轮才结束。',
        ...(handInProgress ? [fairnessLine] : []),
        '如果 poker_action 返回错误，请根据错误信息修正后重新提交；动作成功后不要再次调用 poker_action，继续发言或输出最终回复即可。',
      ].join('\n'),
    );
  } else {
    sections.push(
      [
        '【行动要求】',
        '现在不是你的行动回合。发言是可选的，你可以用 table_chat 自由回应牌友，次数不限，也可以选择保持沉默（不调用任何工具，输出一句极短文本结束即可）。',
        '想说话时可以自然简短（通常不超过 25 字或表情），想多说几条也可以，按你的心意自由发言。',
        '不要调用 poker_action。',
        fairnessLine,
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

const SUIT_CN: Record<Card['suit'], string> = {
  spades: '黑桃',
  hearts: '红桃',
  diamonds: '方块',
  clubs: '梅花',
};

const FORBIDDEN_CHAT_TERMS_RE =
  /底牌|手牌|起手牌|我的牌|我拿|我手里|手里有|牌型|坚果|听牌|成牌|买花|买顺|一对|两对|三条|顺子|同花|葫芦|四条|皇家|高牌/;

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Fairness guard: Agent table chat must never mention its own hole cards,
 * hand strength, or explicit card ranks/suits. Checked server-side before a
 * chat message is broadcast.
 */
export function chatMentionsHoleCards(
  text: string,
  holeCards: Card[],
): boolean {
  if (!text) return false;
  if (FORBIDDEN_CHAT_TERMS_RE.test(text)) return true;
  if (!holeCards || holeCards.length === 0) return false;

  const normalized = text.toLowerCase();
  const compact = normalized.replace(/\s+/g, '');

  for (const card of holeCards) {
    if (card.joker) {
      if (text.includes('大王') || text.includes('小王')) return true;
      continue;
    }
    const rankLabel = (RANK_LABEL[card.rank] ?? String(card.rank)).toLowerCase();
    const suitSymbol = SUIT_SYMBOL[card.suit];
    const suitCn = SUIT_CN[card.suit];
    const tokens = [
      `${rankLabel}${suitSymbol}`,
      `${suitSymbol}${rankLabel}`,
      `${suitCn}${rankLabel}`,
      `${rankLabel}${suitCn}`,
    ];
    if (tokens.some((token) => compact.includes(token))) return true;
  }

  if (holeCards.length >= 2) {
    const holeKey = formatHoleCardsKey(holeCards).toLowerCase();
    const keyBase = holeKey.replace(/[os]$/, '');
    const holeKeyRe = new RegExp(
      `(^|[^a-z0-9])${escapeRegExp(keyBase)}[os]?([^a-z0-9]|$)`,
    );
    if (holeKeyRe.test(normalized)) return true;
    const rankA = (RANK_LABEL[holeCards[0].rank] ?? '').toLowerCase();
    const rankB = (RANK_LABEL[holeCards[1].rank] ?? '').toLowerCase();
    for (const rank of new Set([rankA, rankB])) {
      if (!rank) continue;
      const ownRankContext = new RegExp(
        `我[^a-z0-9]{0,4}(有|拿|抓|来|是|手里|这边)[^a-z0-9]{0,4}${escapeRegExp(rank)}([^a-z0-9]|$)`,
      );
      if (ownRankContext.test(normalized)) return true;
      if (new RegExp(`${escapeRegExp(rank)}\\s*高`).test(normalized)) {
        return true;
      }
    }
    if (rankA && rankB) {
      const sep = '[\\s,，、和跟与/+&-]*';
      const orders = [
        [rankA, rankB],
        [rankB, rankA],
      ];
      for (const [first, second] of orders) {
        const re = new RegExp(
          `(^|[^a-z0-9])${escapeRegExp(first)}${sep}${escapeRegExp(second)}([^a-z0-9]|$)`,
        );
        if (re.test(normalized)) return true;
      }
    }
  }

  return false;
}

export function buildTurnReminderPrompt(
  reminderNumber: number,
  totalReminders: number,
  view?: ClientTableView,
): string {
  const lines = [
    `【提醒 ${reminderNumber}/${totalReminders}】你刚刚结束了回合，但没有成功调用 poker_action，你的回合还没有结束。`,
    '现在必须调用 poker_action 提交一个合法动作（如果之前调用失败，请根据工具返回的错误修正参数）。',
  ];
  if (view) {
    lines.push(`【当前合法动作】\n${buildLegalActionsText(view)}`);
  }
  return lines.join('\n');
}

export function formatHandSummary(note: AgentHandNote): string {
  const actions =
    note.actions.length > 0 ? note.actions.join('、') : '未行动';
  let result = note.resultText ?? '';
  if (typeof note.netChips === 'number' && !result.includes('净')) {
    const sign = note.netChips > 0 ? '+' : '';
    const netText = `${sign}${note.netChips}`;
    result = result ? `${result} ${netText}` : `净 ${netText}`;
  }
  if (!result) result = '结果未知';
  const hole = note.holeCardsKey || '未知';
  return `#${note.handNumber} ${note.positionAbbr} 拿 ${hole}，${actions}，${result}`;
}
