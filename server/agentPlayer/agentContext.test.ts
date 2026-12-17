import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
} from '@mariozechner/pi-ai';
import {
  findHandBoundaries,
  trimAgentContext,
  trimAgentContextDetailed,
} from './agentContext';

const EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function userMarker(hand: number, extra = ''): UserMessage {
  return {
    role: 'user',
    content: `【第 ${hand} 手开始】（盲注 5/10）${extra}`,
    timestamp: hand * 1000,
  };
}

function assistantToolCall(id: string, hand: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id,
        name: 'poker_action',
        arguments: { action: 'call' },
      },
    ],
    api: 'faux',
    provider: 'faux',
    model: 'faux-model',
    usage: EMPTY_USAGE,
    stopReason: 'toolUse',
    timestamp: hand * 1000 + 1,
  };
}

function toolResult(id: string, hand: number): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: id,
    toolName: 'poker_action',
    content: [{ type: 'text', text: '已执行：跟注 5' }],
    details: {},
    isError: false,
    timestamp: hand * 1000 + 2,
  };
}

function buildHandMessages(hand: number): AgentMessage[] {
  return [
    userMarker(hand),
    assistantToolCall(`call_${hand}`, hand),
    toolResult(`call_${hand}`, hand),
  ];
}

test('findHandBoundaries scans hand-start markers in user messages in order', () => {
  const messages: AgentMessage[] = [
    userMarker(1),
    assistantToolCall('c1', 1),
    toolResult('c1', 1),
    {
      role: 'user',
      content: '【第 2 手开始】 以及【第 3 手开始】连在一起',
      timestamp: 3000,
    },
  ];
  const boundaries = findHandBoundaries(messages);
  assert.deepEqual(
    boundaries.map((b) => [b.handNumber, b.index]),
    [
      [1, 0],
      [2, 3],
      [3, 3],
    ],
  );
});

test('trimAgentContext keeps threshold + 5 hands, then trims once to latest N hands with summary first', () => {
  const contextHands = 30;
  const buildHistory = (hands: number) => {
    const all: AgentMessage[] = [];
    for (let h = 1; h <= hands; h++) all.push(...buildHandMessages(h));
    return all;
  };

  // 35 hands (N + 5) stays untouched.
  const atThreshold = buildHistory(contextHands + 5);
  const unchanged = trimAgentContextDetailed(atThreshold, {
    contextHands,
    summaryForHand: (h) => `#${h} 摘要`,
    now: () => 99,
  });
  assert.equal(unchanged.trimmed, false);
  assert.equal(unchanged.messages.length, atThreshold.length);
  assert.equal(unchanged.messages[0], atThreshold[0]);

  // 37 hands trims once to the latest 30 hands and prepends summaries for 1..7.
  const over = buildHistory(contextHands + 7);
  const result = trimAgentContextDetailed(over, {
    contextHands,
    summaryForHand: (h) => `#${h} 摘要行`,
    now: () => 99,
  });
  assert.equal(result.trimmed, true);
  assert.deepEqual(result.trimmedHandNumbers, [1, 2, 3, 4, 5, 6, 7]);
  // 1 summary message + 30 hands × 3 messages
  assert.equal(result.messages.length, 1 + contextHands * 3);

  const summary = result.messages[0];
  assert.equal(summary.role, 'user');
  if (summary.role === 'user') {
    assert.equal(typeof summary.content, 'string');
    const text = summary.content as string;
    assert.ok(text.startsWith('【此前手牌摘要'));
    for (let h = 1; h <= 7; h++) {
      assert.ok(text.includes(`#${h} 摘要行`));
    }
    assert.equal(
      text.indexOf('#1 摘要行') < text.indexOf('#7 摘要行'),
      true,
    );
  }

  const firstKept = result.messages[1];
  assert.equal(firstKept.role, 'user');
  if (firstKept.role === 'user') {
    assert.match(String(firstKept.content), /【第 8 手开始】/);
  }
});

test('trimAgentContext never splits a tool call from its tool result', () => {
  const messages: AgentMessage[] = [];
  for (let h = 1; h <= 12; h++) {
    messages.push(userMarker(h));
    messages.push(assistantToolCall(`call_${h}`, h));
    messages.push(toolResult(`call_${h}`, h));
    // Additional assistant/tool round within the same hand (no extra marker).
    messages.push({
      role: 'user',
      content: `【提醒 1/3】继续行动`,
      timestamp: h * 1000 + 3,
    });
    messages.push(assistantToolCall(`call_${h}_b`, h));
    messages.push(toolResult(`call_${h}_b`, h));
  }

  const trimmed = trimAgentContext(messages, {
    contextHands: 5,
    summaryForHand: (h) => `#${h} 摘要`,
    now: () => 1,
  });
  // 12 > 5+5 => trim to latest 5 hands, starting at hand 8 marker.
  const summary = trimmed[0];
  assert.equal(summary.role, 'user');
  if (summary.role === 'user') {
    assert.match(String(summary.content), /#7 摘要/);
    assert.equal(String(summary.content).includes('#8 摘要'), false);
  }
  const kept = trimmed.slice(1);
  assert.equal(kept.length, 5 * 6);
  const firstKept = kept[0];
  assert.equal(firstKept.role, 'user');
  if (firstKept.role === 'user') {
    assert.match(String(firstKept.content), /【第 8 手开始】/);
  }
  for (let i = 0; i < kept.length; i++) {
    const msg = kept[i];
    if (msg.role === 'assistant') {
      const toolCall = msg.content.find((b) => b.type === 'toolCall');
      assert.ok(toolCall);
      const next = kept[i + 1];
      assert.equal(next?.role, 'toolResult');
      if (next?.role === 'toolResult') {
        assert.equal(next.toolCallId, toolCall.id);
      }
    }
  }
});

test('trimAgentContext drops empty failed assistant artifacts before sending to the model', () => {
  const messages: AgentMessage[] = [
    userMarker(1),
    {
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'x',
      usage: EMPTY_USAGE,
      stopReason: 'error',
      errorMessage: 'boom',
      timestamp: 10,
    },
    {
      role: 'user',
      content: '重试提示',
      timestamp: 20,
    },
  ];
  const trimmed = trimAgentContext(messages, {
    contextHands: 30,
    summaryForHand: () => '',
  });
  assert.equal(trimmed.length, 2);
  assert.equal(
    trimmed.some(
      (m) => m.role === 'assistant' && m.stopReason === 'error',
    ),
    false,
  );
});
