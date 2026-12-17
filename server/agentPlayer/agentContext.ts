import type { AgentMessage } from '@mariozechner/pi-agent-core';
import type { UserMessage } from '@mariozechner/pi-ai';

export const HAND_START_MARKER_RE = /【第\s*(\d+)\s*手开始】/;

export interface HandBoundary {
  handNumber: number;
  index: number;
}

function messageText(message: AgentMessage): string {
  if (message.role === 'user') {
    const content = message.content;
    if (typeof content === 'string') return content;
    return content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
  }
  if (message.role === 'assistant') {
    return message.content
      .map((block) => {
        if (block.type === 'text') return block.text;
        if (block.type === 'thinking') return block.thinking;
        return '';
      })
      .join('\n');
  }
  if (message.role === 'toolResult') {
    return message.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
  }
  return '';
}

export function extractUserText(message: AgentMessage): string {
  if (message.role !== 'user') return '';
  return messageText(message);
}

/**
 * Scans user prompt messages for hand-start markers. A single message may carry
 * multiple markers when pending events span several hands; each occurrence is
 * recorded in chronological order.
 */
export function findHandBoundaries(messages: AgentMessage[]): HandBoundary[] {
  const boundaries: HandBoundary[] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const text = extractUserText(message);
    const re = new RegExp(HAND_START_MARKER_RE.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const handNumber = Number.parseInt(match[1], 10);
      if (Number.isFinite(handNumber) && handNumber >= 0) {
        boundaries.push({ handNumber, index });
      }
    }
  }
  return boundaries;
}

function isFailedAssistantArtifact(message: AgentMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (message.stopReason !== 'error' && message.stopReason !== 'aborted') {
    return false;
  }
  return !message.content.some((block) => {
    if (block.type === 'toolCall') return true;
    if (block.type === 'text') return block.text.trim().length > 0;
    if (block.type === 'thinking') return block.thinking.trim().length > 0;
    return false;
  });
}

export function sanitizeFailedArtifacts(
  messages: AgentMessage[],
): AgentMessage[] {
  const filtered = messages.filter((m) => !isFailedAssistantArtifact(m));
  return filtered.length === messages.length ? messages : filtered;
}

export interface TrimContextOptions {
  contextHands: number;
  summaryForHand?: (handNumber: number) => string | undefined;
  now?: () => number;
}

export function buildTrimmedSummaryMessage(
  handNumbers: number[],
  summaryForHand: (handNumber: number) => string,
  timestamp: number,
): UserMessage {
  const lines = handNumbers.map((handNumber) => summaryForHand(handNumber));
  return {
    role: 'user',
    content: `【此前手牌摘要（已从上下文裁剪，仅供记忆）】\n${lines.join('\n')}`,
    timestamp,
  };
}

export interface TrimResult {
  messages: AgentMessage[];
  trimmed: boolean;
  trimmedHandNumbers: number[];
  keptHandCount: number;
}

export function trimAgentContext(
  messages: AgentMessage[],
  options: TrimContextOptions,
): AgentMessage[] {
  return trimAgentContextDetailed(messages, options).messages;
}

export function trimAgentContextDetailed(
  messages: AgentMessage[],
  options: TrimContextOptions,
): TrimResult {
  const contextHands = Math.max(1, Math.floor(options.contextHands || 1));
  const boundaries = findHandBoundaries(messages);
  const threshold = contextHands + 5;
  if (boundaries.length <= threshold) {
    const sanitized = sanitizeFailedArtifacts(messages);
    return {
      messages: sanitized,
      trimmed: false,
      trimmedHandNumbers: [],
      keptHandCount: boundaries.length,
    };
  }

  const keepHands = contextHands;
  const cutBoundaryIdx = boundaries.length - keepHands;
  const cutMessageIdx = boundaries[cutBoundaryIdx]?.index ?? 0;
  if (cutMessageIdx <= 0) {
    const sanitized = sanitizeFailedArtifacts(messages);
    return {
      messages: sanitized,
      trimmed: false,
      trimmedHandNumbers: [],
      keptHandCount: boundaries.length,
    };
  }

  const droppedHandNumbers: number[] = [];
  for (let i = 0; i < cutBoundaryIdx; i++) {
    const hn = boundaries[i].handNumber;
    if (!droppedHandNumbers.includes(hn)) droppedHandNumbers.push(hn);
  }
  const summaryForHand = (handNumber: number) =>
    options.summaryForHand?.(handNumber) ?? `#${handNumber}（无摘要）`;
  const summaryMessage = buildTrimmedSummaryMessage(
    droppedHandNumbers,
    summaryForHand,
    options.now?.() ?? Date.now(),
  );
  const kept = sanitizeFailedArtifacts(messages.slice(cutMessageIdx));
  return {
    messages: [summaryMessage, ...kept],
    trimmed: true,
    trimmedHandNumbers: droppedHandNumbers,
    keptHandCount: keepHands,
  };
}

export function createTransformContext(options: {
  contextHands: number;
  summaryForHand: (handNumber: number) => string | undefined;
  now?: () => number;
}) {
  return async (messages: AgentMessage[]): Promise<AgentMessage[]> =>
    trimAgentContext(messages, options);
}
