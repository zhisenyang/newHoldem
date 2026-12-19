import { useEffect, useMemo, useState } from 'react';
import { Bot, Download, X } from 'lucide-react';
import type {
  AgentDecisionTrace,
  AgentTraceEvent,
  ClientPlayerView,
  StreetPhase,
} from '../shared/types';

interface AgentDebugDrawerProps {
  open: boolean;
  onClose: () => void;
  roomId: string;
  enabled: boolean;
  traces: AgentDecisionTrace[];
  players: ClientPlayerView[];
}

const TRIGGER_LABEL: Record<AgentDecisionTrace['trigger'], string> = {
  turn: '行动回合',
  manual: '手动请求',
  retry: '重试',
  mention: '被 @',
  nudge: '被敲桌',
  showdown: '摊牌',
};

const STREET_LABEL: Record<StreetPhase, string> = {
  waiting: '等待开局',
  preflop: '翻前',
  flop: '翻牌',
  turn: '转牌',
  river: '河牌',
  showdown: '摊牌',
};

function buildEventText(event: AgentTraceEvent): { text: string; tone: string } {
  const data =
    event.data && typeof event.data === 'object'
      ? (event.data as Record<string, unknown>)
      : null;
  switch (event.kind) {
    case 'prompt':
      return {
        text: `提示词输入${data?.trigger ? `（${String(data.trigger)}）` : ''}`,
        tone: 'text-[#BFCBD7]',
      };
    case 'thinking':
      return {
        text: `思考：${String(data?.text ?? '')}`,
        tone: 'text-[#C4A6F0]',
      };
    case 'text':
      return {
        text: `文本：${String(data?.text ?? '')}`,
        tone: 'text-[#D6DDD9]',
      };
    case 'tool_call':
      return {
        text: `调用工具 ${String(data?.name ?? '')}(${JSON.stringify(data?.args ?? {})})`,
        tone: 'text-[#E8CF96]',
      };
    case 'tool_result': {
      const result = data?.result as
        | { content?: string; details?: unknown }
        | undefined;
      return {
        text: `工具结果 ${String(data?.name ?? '')}${data?.isError ? '（错误）' : ''}：${
          result?.content ?? JSON.stringify(result ?? '')
        }`,
        tone: data?.isError ? 'text-[#FCA5A5]' : 'text-[#8CC9AA]',
      };
    }
    case 'action':
      return {
        text: `${data?.playerCoach ? '建议动作' : '最终动作'}：${String(data?.label ?? JSON.stringify(data?.action ?? ''))}`,
        tone: 'text-[#F5E4B8]',
      };
    case 'error':
      return {
        text: `错误：${String(data?.message ?? JSON.stringify(data ?? ''))}`,
        tone: 'text-[#FCA5A5]',
      };
    case 'usage': {
      const usage = (data ?? {}) as Record<string, unknown>;
      return {
        text: `用量：input ${Number(usage.input ?? 0)} / output ${Number(usage.output ?? 0)} / cacheRead ${Number(usage.cacheRead ?? 0)} / $${Number(usage.costUsd ?? 0).toFixed(4)}`,
        tone: 'text-[#9AA5A0]',
      };
    }
    default:
      return { text: `${event.kind}: ${JSON.stringify(event.data)}`, tone: 'text-[#9AA5A0]' };
  }
}

function mergeConsecutiveTextEvents(events: AgentTraceEvent[]): AgentTraceEvent[] {
  const merged: AgentTraceEvent[] = [];
  for (const event of events) {
    const last = merged[merged.length - 1];
    if (event.kind === 'text' && last?.kind === 'text') {
      const prevData =
        last.data && typeof last.data === 'object'
          ? (last.data as Record<string, unknown>)
          : {};
      const nextData =
        event.data && typeof event.data === 'object'
          ? (event.data as Record<string, unknown>)
          : {};
      const prevText =
        typeof prevData.text === 'string' ? prevData.text : '';
      const nextText =
        typeof nextData.text === 'string' ? nextData.text : '';
      merged[merged.length - 1] = {
        ...last,
        data: { ...prevData, ...nextData, text: prevText + nextText },
      };
      continue;
    }
    merged.push(event);
  }
  return merged;
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function AgentDebugDrawer({
  open,
  onClose,
  roomId,
  enabled,
  traces,
  players,
}: AgentDebugDrawerProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  const agents = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; kind: 'agent' | 'playerCoach' }
    >();
    for (const trace of traces) {
      const existing = map.get(trace.botId);
      if (!existing) {
        map.set(trace.botId, {
          id: trace.botId,
          name: trace.botName,
          kind: trace.kind === 'playerCoach' ? 'playerCoach' : 'agent',
        });
      } else if (trace.kind === 'playerCoach') {
        existing.kind = 'playerCoach';
      }
    }
    for (const player of players) {
      if (player.isAgent && !map.has(player.id)) {
        map.set(player.id, { id: player.id, name: player.name, kind: 'agent' });
      }
    }
    return [...map.values()];
  }, [traces, players]);

  const effectiveBotId = useMemo(() => {
    if (selectedBotId && agents.some((a) => a.id === selectedBotId)) {
      return selectedBotId;
    }
    return agents[0]?.id ?? null;
  }, [agents, selectedBotId]);

  const botTraces = useMemo(
    () =>
      traces
        .filter((t) => t.botId === effectiveBotId)
        .sort((a, b) => b.startedAt - a.startedAt),
    [traces, effectiveBotId],
  );

  const selectedTrace = useMemo(() => {
    if (selectedTraceId) {
      const found = traces.find((t) => t.id === selectedTraceId);
      if (found) return found;
    }
    return botTraces[0] ?? null;
  }, [botTraces, selectedTraceId, traces]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const thinkingText = useMemo(() => {
    if (!selectedTrace) return '';
    return selectedTrace.events
      .filter((e) => e.kind === 'thinking')
      .map((e) => {
        const data = e.data as { text?: string } | null;
        return data?.text ?? '';
      })
      .join('');
  }, [selectedTrace]);

  const timelineEvents = useMemo(() => {
    if (!selectedTrace) return [];
    // Thinking stream has its own section above; consecutive text chunks are
    // merged into one timeline entry so streamed replies read as one message.
    return mergeConsecutiveTextEvents(
      selectedTrace.events.filter((event) => event.kind !== 'thinking'),
    );
  }, [selectedTrace]);

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(traces, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agent-traces-${roomId || 'room'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Agent 调试面板"
      data-testid="agent-debug-drawer"
    >
      <aside
        className="flex h-full w-full max-w-none flex-col border-l border-white/[0.1] bg-[#0A0C0E] text-[#E8EDE9] shadow-2xl sm:max-w-[720px] lg:max-w-[980px]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-[#C4A6F0]" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-[#F5F2EB]">Agent 调试面板</h2>
              <p className="truncate text-[11px] text-[#7D8883]">
                房间 {roomId || '—'} · {enabled ? '实时追踪中：Agent 牌手 / 灵魂搭档（含底牌与思考过程）' : '未启用 AGENT_DEBUG'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={handleExport}
              disabled={traces.length === 0}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-white/[0.12] px-2 py-1 text-[11px] text-[#C8D0CC] hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              导出 JSON
            </button>
            <button
              type="button"
              aria-label="关闭调试面板"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded border border-white/[0.08] text-[#9AA5A0] hover:bg-white/[0.05] hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {!enabled ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-[#9AA5A0]">
            <div>
              <p className="font-medium text-[#C8D0CC]">
                调试模式已关闭
              </p>
              <p className="mt-2 leading-relaxed">
                在服务端环境变量设置 <code className="text-[#E8CF96]">AGENT_DEBUG=true</code> 后重启，即可查看 Agent 的 system prompt、上下文、思考过程与工具调用。
              </p>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <div className="chat-scroll flex max-h-[42vh] shrink-0 flex-col overflow-y-auto border-b border-white/[0.08] p-2 md:max-h-none md:w-56 md:border-b-0 md:border-r lg:w-64">
              <div className="shrink-0">
                <div className="mb-1.5 px-1 text-[10px] uppercase tracking-wider text-[#6F7A75]">
                  Agent
                </div>
                <div className="hide-scrollbar flex gap-1 overflow-x-auto pb-0.5 md:flex-col md:overflow-visible md:pb-0">
                  {agents.map((agent) => {
                    const player = players.find((p) => p.id === agent.id);
                    const isCoach = agent.kind === 'playerCoach';
                    const runningCoach = traces.some(
                      (t) =>
                        t.botId === agent.id &&
                        t.kind === 'playerCoach' &&
                        !t.endedAt,
                    );
                    const status = isCoach
                      ? runningCoach
                        ? 'thinking'
                        : 'idle'
                      : (player?.agentStatus ?? 'idle');
                    const active = agent.id === effectiveBotId;
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() => {
                          setSelectedBotId(agent.id);
                          setSelectedTraceId(null);
                        }}
                        className={`flex min-w-[92px] shrink-0 items-center justify-between gap-1 rounded px-2 py-1.5 text-left text-xs transition-colors cursor-pointer md:w-full md:min-w-0 ${
                          active
                            ? 'bg-[#2A1E3F]/70 text-[#E3D4FF]'
                            : 'text-[#B5C0BA] hover:bg-white/[0.05]'
                        }`}
                      >
                        <span className="min-w-0 truncate">
                          <span className="block truncate">{agent.name}</span>
                          <span
                            className={`block text-[9px] whitespace-nowrap ${
                              status === 'thinking'
                                ? 'text-[#E8CF96]'
                                : status === 'error'
                                  ? 'text-[#FCA5A5]'
                                  : 'text-[#7D8883]'
                            }`}
                          >
                            {isCoach
                              ? status === 'thinking'
                                ? '灵魂搭档 · 思考中'
                                : '灵魂搭档'
                              : status === 'thinking'
                                ? '思考中'
                                : status === 'error'
                                  ? '出错'
                                  : '空闲'}
                          </span>
                        </span>
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            status === 'thinking'
                              ? 'animate-pulse bg-[#E8CF96]'
                              : status === 'error'
                                ? 'bg-[#EF4444]'
                                : 'bg-[#5E9E82]'
                          }`}
                          title={status}
                        />
                      </button>
                    );
                  })}
                  {agents.length === 0 && (
                    <p className="px-1 text-[11px] text-[#7D8883]">暂无 Agent</p>
                  )}
                </div>
              </div>

              <div className="mt-3 flex min-h-0 flex-1 flex-col">
                <div className="mb-1.5 shrink-0 px-1 text-[10px] uppercase tracking-wider text-[#6F7A75]">
                  决策时间线
                </div>
                <div className="chat-scroll flex min-h-0 gap-1.5 overflow-x-auto pb-0.5 md:flex-col md:space-y-1 md:overflow-y-auto md:pb-0 md:pr-1">
                  {botTraces.map((trace) => {
                    const active = trace.id === selectedTrace?.id;
                    const running = !trace.endedAt;
                    return (
                      <button
                        key={trace.id}
                        type="button"
                        onClick={() => setSelectedTraceId(trace.id)}
                        className={`w-40 shrink-0 rounded border px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer md:w-full ${
                          active
                            ? 'border-[#9B7BD4]/60 bg-[#221A30] text-[#E8DFFF]'
                            : 'border-white/[0.06] bg-[#0D1012] text-[#9AA5A0] hover:border-white/[0.14]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 whitespace-nowrap">
                          <span className="font-medium text-[#E8EDE9]">
                            {TRIGGER_LABEL[trace.trigger]}
                          </span>
                          <span className="font-mono-num text-[10px]">
                            {formatTime(trace.startedAt)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-[10px]">
                          <span>第{trace.handNumber}手</span>
                          <span>·</span>
                          <span>{STREET_LABEL[trace.street] ?? trace.street}</span>
                        </div>
                        <div
                          className="mt-0.5 truncate text-[10px]"
                          title={trace.error ?? undefined}
                        >
                          {running ? (
                            <span className="text-[#E8CF96]">思考中…</span>
                          ) : trace.error ? (
                            <span className="text-[#FCA5A5]">错误：{trace.error}</span>
                          ) : trace.finalLabel ? (
                            <span className="text-[#8CC9AA]">
                              建议：{trace.finalLabel}
                            </span>
                          ) : trace.finalAction ? (
                            <span className="text-[#8CC9AA]">
                              {trace.finalAction.type}
                              {trace.finalAction.amount
                                ? ` ${trace.finalAction.amount}`
                                : ''}
                            </span>
                          ) : (
                            <span className="text-[#7D8883]">完成</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {botTraces.length === 0 && (
                    <p className="px-1 text-[11px] text-[#7D8883]">暂无决策记录</p>
                  )}
                </div>
              </div>
            </div>

            <div className="chat-scroll min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto p-3 sm:p-4">
              {!selectedTrace ? (
                <p className="text-xs text-[#9AA5A0]">选择左侧的一条决策记录查看详情。</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9AA5A0]">
                    <span className="rounded border border-[#9B7BD4]/40 px-1.5 py-0.5 text-[#D8C4FF]">
                      {selectedTrace.botName}
                    </span>
                    {selectedTrace.kind === 'playerCoach' && (
                      <span className="rounded border border-[#A78BFA]/45 bg-[#221838] px-1.5 py-0.5 text-[#E2D4FF]">
                        灵魂搭档（玩家侧）
                      </span>
                    )}
                    <span>{TRIGGER_LABEL[selectedTrace.trigger]}</span>
                    <span>第 {selectedTrace.handNumber} 手 · {STREET_LABEL[selectedTrace.street]}</span>
                    {selectedTrace.endedAt ? (
                      <span>耗时 {Math.max(0, selectedTrace.endedAt - selectedTrace.startedAt)} ms</span>
                    ) : (
                      <span className="text-[#E8CF96]">进行中…</span>
                    )}
                    {selectedTrace.usage && (
                      <span>
                        tokens {selectedTrace.usage.input + selectedTrace.usage.output} / ${selectedTrace.usage.costUsd.toFixed(4)}
                      </span>
                    )}
                  </div>

                  {selectedTrace.holeCards && (
                    <section>
                      <h3 className="mb-1 text-[11px] font-semibold text-[#BFCBD7]">底牌</h3>
                      <div className="rounded border border-white/[0.08] bg-[#0D1012] px-2.5 py-1.5 font-mono-num text-xs text-[#F5E4B8]">
                        {selectedTrace.holeCards}
                      </div>
                    </section>
                  )}

                  <section>
                    <h3 className="mb-1 text-[11px] font-semibold text-[#BFCBD7]">本次输入</h3>
                    <pre className="chat-scroll max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border border-white/[0.08] bg-[#0D1012] p-2 text-[11px] leading-relaxed text-[#C8D0CC]">
                      {selectedTrace.observation}
                    </pre>
                  </section>

                  {selectedTrace.finalText && (
                    <section data-testid="agent-debug-final-text">
                      <h3 className="mb-1 text-[11px] font-semibold text-[#8CC9AA]">
                        LLM 最终回复
                      </h3>
                      <pre className="chat-scroll max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-[#8CC9AA]/25 bg-[#0B1511] p-2 text-[11px] leading-relaxed text-[#D6F0E2]">
                        {selectedTrace.finalText}
                      </pre>
                    </section>
                  )}

                  {thinkingText && (
                    <section>
                      <h3 className="mb-1 text-[11px] font-semibold text-[#C4A6F0]">思考过程</h3>
                      <pre className="chat-scroll max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-[#9B7BD4]/25 bg-[#141020] p-2 text-[11px] leading-relaxed text-[#D8C4FF]">
                        {thinkingText}
                      </pre>
                    </section>
                  )}

                  <section>
                    <h3 className="mb-1 text-[11px] font-semibold text-[#BFCBD7]">事件与工具调用</h3>
                    <div className="space-y-1">
                      {timelineEvents.length === 0 && (
                        <p className="text-[11px] text-[#7D8883]">暂无事件</p>
                      )}
                      {timelineEvents.map((event, idx) => {
                        const formatted = buildEventText(event);
                        return (
                          <div
                            key={`${event.at}-${idx}`}
                            className={`rounded border border-white/[0.05] bg-[#0D1012] px-2 py-1 text-[11px] leading-relaxed ${formatted.tone}`}
                          >
                            <span className="mr-1.5 font-mono-num text-[10px] text-[#6F7A75]">
                              {formatTime(event.at)}
                            </span>
                            <span className="break-words whitespace-pre-wrap">{formatted.text}</span>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  <section>
                    <h3 className="mb-1 text-[11px] font-semibold text-[#BFCBD7]">
                      System Prompt
                    </h3>
                    <pre className="chat-scroll max-h-52 overflow-auto whitespace-pre-wrap break-words rounded border border-white/[0.08] bg-[#0D1012] p-2 text-[11px] leading-relaxed text-[#AEB8B3]">
                      {selectedTrace.systemPrompt}
                    </pre>
                  </section>

                  <section>
                    <h3 className="mb-1 text-[11px] font-semibold text-[#BFCBD7]">
                      完整上下文（发给 LLM 的裁剪后版本）
                    </h3>
                    <pre className="chat-scroll max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-white/[0.08] bg-[#0D1012] p-2 text-[10px] leading-relaxed text-[#98A49F]">
                      {formatJson(selectedTrace.llmContext)}
                    </pre>
                  </section>
                </>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
