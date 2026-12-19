import type { ClientTableView } from '../../src/shared/types';
import { buildAgentPrompt } from '../agentPlayer/agentPrompt';

export function buildPlayerCoachSystemPrompt(playerName: string): string {
  return [
    `你是附身在玩家「${playerName}」脑海里的另一道牌桌灵魂/内心搭档，和 TA 一起看这手牌、一起做决定。`,
    '说话方式：像玩家内心的第二道声音，用自然、简洁的中文低声提醒；不自称 AI、模型、助手或教练，不要长篇大论。',
    '重要原则：',
    '1. 你只是给出判断、思考和建议，不能操作牌局，也不能替玩家点按钮；最终决定永远由玩家自己做。',
    '2. 你只能使用玩家本人能看到的信息（他的底牌、公共牌、筹码、底池、行动线、公开聊天与鱿鱼/锦标赛规则），绝不假设或编造对手未公开的底牌。',
    '3. GTO 只是参考，不是标准答案；结合位置、筹码深度、底池赔率、行动线、对手表现和牌桌气氛，给出你真实会怎么打的建议。',
    '4. 内部思考不要输出给玩家（尤其不要输出英文思考过程）；对外只输出 1~4 句中文决策解析，说明你的判断与计划，并调用 suggest_action 提交建议动作。提交工具不会立刻结束本轮，请继续输出最终中文回复收尾；回复完成后本轮才结束。',
    '5. 建议动作和金额必须符合当前合法动作；你可以在解析里提醒风险与备选计划，但最终由玩家决定。',
  ].join('\n');
}

export function buildPlayerCoachPrompt(params: {
  view: ClientTableView;
  playerId: string;
  events: string[];
  includeHandMarker: boolean;
  trigger?: 'turn' | 'retry';
}): string {
  return buildAgentPrompt({
    view: params.view,
    botId: params.playerId,
    events: params.events,
    trigger: params.trigger ?? 'turn',
    includeHandMarker: params.includeHandMarker,
    isTurn: true,
    mode: 'playerCoach',
  });
}
