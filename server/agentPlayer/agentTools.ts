import { StringEnum } from '@mariozechner/pi-ai';
import type { AgentTool } from '@mariozechner/pi-agent-core';
import { Type, type Static } from 'typebox';
import { getAvailableActions } from '../../src/shared/pokerEngine';
import type { PlayerAction, TableState } from '../../src/shared/types';

export type LogicalAgentAction =
  | 'fold'
  | 'check'
  | 'call'
  | 'bet'
  | 'raise'
  | 'all_in';

export interface AgentActionParams {
  action: LogicalAgentAction;
  amount?: number;
}

export interface ValidatedAgentAction {
  ok: true;
  logicalAction: LogicalAgentAction;
  action: PlayerAction;
}

export interface InvalidAgentAction {
  ok: false;
  error: string;
}

export function validateAgentPokerAction(
  state: TableState,
  botId: string,
  params: AgentActionParams,
  options: { activationHandNumber?: number } = {},
): ValidatedAgentAction | InvalidAgentAction {
  if (
    options.activationHandNumber !== undefined &&
    state.handNumber !== options.activationHandNumber
  ) {
    return {
      ok: false,
      error: `手牌已变化（当前第 ${state.handNumber} 手），这次动作已失效，请重新行动`,
    };
  }

  const available = getAvailableActions(state, botId);
  if (!available) {
    if (state.currentTurnPlayerId !== botId) {
      return { ok: false, error: '当前不是你的行动回合' };
    }
    return { ok: false, error: '当前牌局状态不允许你行动' };
  }

  const validateAmount = (
    logical: 'bet' | 'raise',
  ): { ok: true; amount: number } | { ok: false; error: string } => {
    const amount = params.amount;
    if (amount === undefined || amount === null) {
      return {
        ok: false,
        error: `使用 ${logical} 时必须提供 amount（本街累计下注总额，范围 ${available.minRaiseTo}–${available.maxRaiseTo}）`,
      };
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      return {
        ok: false,
        error: `amount 必须是数字（当前范围 ${available.minRaiseTo}–${available.maxRaiseTo}）`,
      };
    }
    if (!Number.isInteger(amount)) {
      return {
        ok: false,
        error: `amount 必须是整数（当前范围 ${available.minRaiseTo}–${available.maxRaiseTo}）`,
      };
    }
    if (amount < available.minRaiseTo) {
      return {
        ok: false,
        error: `amount 太小：${logical} 的最低总额是 ${available.minRaiseTo}（合法范围 ${available.minRaiseTo}–${available.maxRaiseTo}）`,
      };
    }
    if (amount > available.maxRaiseTo) {
      return {
        ok: false,
        error: `amount 超过最大可下注总额 ${available.maxRaiseTo}（合法范围 ${available.minRaiseTo}–${available.maxRaiseTo}），全下请使用 all_in`,
      };
    }
    return { ok: true, amount };
  };

  switch (params.action) {
    case 'fold':
      return { ok: true, logicalAction: 'fold', action: { type: 'fold' } };
    case 'check':
      if (!available.canCheck) {
        return {
          ok: false,
          error: '当前不能过牌，需要跟注或弃牌',
        };
      }
      return { ok: true, logicalAction: 'check', action: { type: 'check' } };
    case 'call':
      if (!available.canCall) {
        return {
          ok: false,
          error: '当前无需跟注，可以直接过牌（check）',
        };
      }
      return { ok: true, logicalAction: 'call', action: { type: 'call' } };
    case 'bet': {
      if (!available.canRaise) {
        return { ok: false, error: '当前筹码不足或已被加注锁定，不能下注' };
      }
      if (!available.isOpeningBet) {
        return {
          ok: false,
          error: '本街已经有人下注，不能使用 bet，请改用 raise',
        };
      }
      const parsed = validateAmount('bet');
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        logicalAction: 'bet',
        action: { type: 'raise', amount: parsed.amount },
      };
    }
    case 'raise': {
      if (!available.canRaise) {
        return { ok: false, error: '当前筹码不足或已被加注锁定，不能加注' };
      }
      const parsed = validateAmount('raise');
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        logicalAction: 'raise',
        action: { type: 'raise', amount: parsed.amount },
      };
    }
    case 'all_in': {
      if (available.canRaise) {
        return {
          ok: true,
          logicalAction: 'all_in',
          action: { type: 'raise', amount: available.maxRaiseTo },
        };
      }
      if (available.canCall) {
        return {
          ok: true,
          logicalAction: 'all_in',
          action: { type: 'call' },
        };
      }
      return { ok: false, error: '当前无法全下（没有可跟注或加注的筹码）' };
    }
    default:
      return {
        ok: false,
        error: `未知动作类型：${String(params.action)}`,
      };
  }
}

const ActionSchema = Type.Object({
  action: StringEnum(
    ['fold', 'check', 'call', 'bet', 'raise', 'all_in'] as const,
    {
      description:
        '你的行动：fold 弃牌 / check 过牌 / call 跟注 / bet 下注 / raise 加注 / all_in 全下',
    },
  ),
  amount: Type.Optional(
    Type.Number({
      description:
        '仅 bet/raise 需要：你行动后在本街的累计下注总额（整数），不是本次新增筹码',
    }),
  ),
});

const ChatSchema = Type.Object({
  text: Type.String({
    maxLength: 80,
    description:
      '要在牌桌公开聊天里说的话（尽量 1~25 字或表情，不超过 40 字）；可自由多次调用，不限制发言条数；牌局进行中禁止提及底牌、手牌、牌型、点数或花色，本手结束后可自由聊',
  }),
});

export type ActionSchemaType = Static<typeof ActionSchema>;
export type ChatSchemaType = Static<typeof ChatSchema>;

export interface AgentToolBridge {
  submitAction(
    params: AgentActionParams,
  ):
    | { ok: true; label: string; appliedAction: PlayerAction }
    | { ok: false; error: string };
  sendChat(
    text: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
}

export function createAgentTools(
  bridge: AgentToolBridge,
): AgentTool<any>[] {
  const pokerAction: AgentTool<typeof ActionSchema> = {
    name: 'poker_action',
    label: '出牌',
    description:
      '提交你本轮的动作，只能在轮到你行动时使用。amount = 本街加注到的累计总额。动作提交成功后立即生效，但不会结束本轮：你可以继续调用 table_chat 发言，或输出最终文本回复；回复完成后本轮才结束。同一回合只能提交一次。',
    parameters: ActionSchema,
    execute: async (_toolCallId, params) => {
      const normalized: AgentActionParams = {
        action: params.action as LogicalAgentAction,
        amount: params.amount,
      };
      const result = bridge.submitAction(normalized);
      if (!result.ok) {
        throw new Error(result.error);
      }
      return {
        content: [
          {
            type: 'text',
            text: `已执行：${result.label}（动作已生效；可继续发言或直接输出最终回复，回复完成后本轮结束）`,
          },
        ],
        details: {
          action: normalized.action,
          amount: normalized.amount,
          label: result.label,
          appliedAction: result.appliedAction,
        },
      };
    },
  };

  const tableChat: AgentTool<typeof ChatSchema> = {
    name: 'table_chat',
    label: '牌桌聊天',
    description:
      '可选工具：在牌桌公开聊天说一句简短自然的话（1~25 字或表情，不超过 40 字）。可自由多次调用，不限制发言条数，不必每次都说；牌局进行中禁止提及自己的底牌、手牌、牌型、点数或花色，本手结束后可自由发言。',
    parameters: ChatSchema,
    execute: async (_toolCallId, params, signal) => {
      const result = await bridge.sendChat(params.text, signal);
      if (!result.ok) {
        throw new Error(result.error);
      }
      return {
        content: [{ type: 'text', text: '已发送' }],
        details: { text: result.text },
      };
    },
  };

  return [pokerAction, tableChat];
}

export interface ChatLimiterOptions {
  maxPerActivation?: number;
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ChatLimiter {
  reset(): void;
  acquire(
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(new Error('aborted'));
  };
  if (signal?.aborted) {
    clearTimeout(timer);
    reject(new Error('aborted'));
    return promise;
  }
  signal?.addEventListener('abort', onAbort, { once: true });
  return promise;
}

export function createChatLimiter(options: ChatLimiterOptions = {}): ChatLimiter {
  const rawMax = options.maxPerActivation ?? Number.POSITIVE_INFINITY;
  const maxPerActivation = Number.isFinite(rawMax)
    ? Math.max(1, rawMax)
    : Number.POSITIVE_INFINITY;
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  let count = 0;
  let lastSentAt = 0;

  return {
    reset() {
      count = 0;
    },
    async acquire(signal) {
      if (count >= maxPerActivation) {
        return {
          ok: false,
          error: `每次激活最多发送 ${maxPerActivation} 条聊天，请专注牌局`,
        };
      }
      const current = now();
      const waitMs =
        lastSentAt > 0 ? minIntervalMs - (current - lastSentAt) : 0;
      if (waitMs > 0) {
        try {
          await sleep(waitMs, signal);
        } catch {
          return { ok: false, error: '发言已中止' };
        }
      }
      if (signal?.aborted) {
        return { ok: false, error: '发言已中止' };
      }
      count += 1;
      lastSentAt = now();
      return { ok: true };
    },
  };
}
