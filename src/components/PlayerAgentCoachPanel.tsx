import type { AgentCoachView } from '../shared/types';

interface PlayerAgentCoachPanelProps {
  view: AgentCoachView | null;
  isMyTurn: boolean;
  isReconnecting?: boolean;
  onRequest?: () => void;
}

export function PlayerAgentCoachPanel({
  view,
  isMyTurn,
  isReconnecting = false,
  onRequest,
}: PlayerAgentCoachPanelProps) {
  if (!isMyTurn || !view || view.status === 'idle') {
    return (
      <div
        data-testid="player-agent-coach-waiting"
        className="pointer-events-none flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#A78BFA]/25 bg-[#0C0A14]/88 px-3.5 py-1.5 text-[11px] text-[#9A93AD] backdrop-blur-md"
      >
        <span className="font-semibold text-[#D9C7FF]">灵魂搭档</span>
        <span>
          {isMyTurn
            ? '正在准备你的耳语…仅给建议，出牌仍由你决定'
            : '轮到你的回合时，TA 会在你耳边分析这手牌'}
        </span>
      </div>
    );
  }

  const thinking = view.status === 'thinking';
  const canRequest = Boolean(onRequest) && !thinking && !isReconnecting;
  const analysis = view.text.trim();

  return (
    <div
      data-testid="player-agent-coach-panel"
      className="pointer-events-auto rounded-md border border-[#A78BFA]/40 bg-[#0D0A17]/94 px-3.5 py-2 text-xs shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded border border-[#A78BFA]/50 bg-[#221838] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#E2D4FF]">
            灵魂搭档
          </span>
          <span className="rounded border border-white/[0.1] bg-white/[0.03] px-1.5 py-0.5 text-[9.5px] text-[#A8A0BC]">
            仅建议 · 不代打
          </span>
          {thinking && (
            <span className="inline-flex items-center gap-1.5 text-[10.5px] text-[#C9B8F2]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[#B79CFF] animate-pulse"
              />
              正在琢磨这手牌…
            </span>
          )}
        </div>
        {view.suggestion && (
          <div
            data-testid="player-agent-coach-suggestion"
            className="font-semibold text-[#F5E4B8] whitespace-nowrap"
          >
            建议：{view.suggestion.label}
          </div>
        )}
      </div>

      {view.status === 'error' ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-1.5">
          <span
            data-testid="player-agent-coach-error"
            className="min-w-0 flex-1 break-words text-[11px] text-[#FCA5A5]"
          >
            {view.error ?? '分析失败，请重试'}
          </span>
          {onRequest && (
            <button
              type="button"
              data-testid="player-agent-coach-retry"
              disabled={!canRequest}
              onClick={onRequest}
              className="shrink-0 rounded border border-[#A78BFA]/45 bg-[#221838] px-2.5 py-1 text-[11px] font-medium text-[#E2D4FF] hover:bg-[#2C2047] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              重试
            </button>
          )}
        </div>
      ) : (
        <div
          data-testid="player-agent-coach-text"
          className="chat-scroll mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap break-words border-t border-white/[0.07] pt-1.5 text-[11.5px] leading-relaxed text-[#DDD6EC]"
        >
          {analysis || (thinking ? '正在读取牌面与行动历史…' : '')}
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#8B849E]">
        <span>只给建议，出牌由你决定</span>
        {onRequest && view.status !== 'error' && (
          <button
            type="button"
            data-testid="player-agent-coach-rerequest"
            disabled={!canRequest}
            onClick={onRequest}
            className="rounded border border-white/[0.12] bg-white/[0.03] px-2 py-0.5 text-[10px] text-[#C9C0DD] hover:border-[#A78BFA]/45 hover:text-[#EFE8FF] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {thinking ? '分析中…' : '再听一次'}
          </button>
        )}
      </div>
    </div>
  );
}
