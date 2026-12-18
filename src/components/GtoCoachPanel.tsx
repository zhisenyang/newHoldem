import type { GtoCoachAdvice } from '../shared/types';

interface GtoCoachPanelProps {
  advice: GtoCoachAdvice | null;
  isMyTurn: boolean;
}

const STREET_LABEL: Record<GtoCoachAdvice['street'], string> = {
  preflop: '翻前',
  flop: '翻牌',
  turn: '转牌',
  river: '河牌',
};

export function GtoCoachPanel({ advice, isMyTurn }: GtoCoachPanelProps) {
  if (!advice) {
    return (
      <div
        data-testid="gto-coach-waiting"
        className="pointer-events-none flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-[#0B0E10]/86 px-3.5 py-1.5 text-[11px] text-[#8B9691] backdrop-blur-md"
      >
        <span className="font-semibold text-[#C8A153]">GTO 教练</span>
        <span>
          {isMyTurn
            ? '当前暂无可计算的 GTO 建议'
            : '等待轮到你行动时显示当前 GTO 选项'}
        </span>
      </div>
    );
  }

  return (
    <div
      data-testid="gto-coach-panel"
      className="pointer-events-auto rounded-md border border-[#D4A853]/35 bg-[#0C0F10]/94 px-3.5 py-2 text-xs shadow-[0_10px_28px_rgba(0,0,0,0.5)] backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded border border-[#D4A853]/50 bg-[#1B160C] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#F2DFAA]">
            GTO 教练
          </span>
          <span className="font-mono-num text-[10.5px] text-[#A5AFA9]">
            {STREET_LABEL[advice.street]} · {advice.position} · {advice.canonicalHand} · 有效 {advice.effectiveStackBB}BB
          </span>
        </div>
        <div
          data-testid="gto-coach-recommended"
          className="font-semibold text-[#F5E4B8] whitespace-nowrap"
        >
          推荐：{advice.recommendedLabel}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {advice.options.map((option) => (
          <span
            key={`${option.action}-${option.label}`}
            data-testid={`gto-coach-option-${option.action}`}
            className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] whitespace-nowrap ${
              option.recommended
                ? 'border-[#D4A853]/85 bg-[#D4A853]/18 font-semibold text-[#FAF0D7]'
                : 'border-white/[0.1] bg-white/[0.03] text-[#B5C0BA]'
            }`}
          >
            <span>{option.label}</span>
            {option.frequencyPct !== null && (
              <span className="font-mono-num text-[10px] opacity-85">
                {option.frequencyPct}%
              </span>
            )}
            {option.recommended && (
              <span className="text-[9px] font-bold tracking-wider text-[#E8CF96]">
                推荐
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-[#8E9893]">
        {advice.equityPct !== null && (
          <span className="font-mono-num">胜率 {advice.equityPct}%</span>
        )}
        <span className="font-mono-num">底池赔率 {advice.potOddsPct}%</span>
        {advice.sizing && (
          <span className="font-mono-num">
            {advice.sizing.suggestedTo !== undefined
              ? `建议尺度 ${advice.sizing.suggestedTo}（范围 ${advice.sizing.minRaiseTo}–${advice.sizing.maxRaiseTo}）`
              : `加注范围 ${advice.sizing.minRaiseTo}–${advice.sizing.maxRaiseTo}`}
          </span>
        )}
        <span
          className="basis-full break-words leading-relaxed text-[#7D8883]"
          title={advice.rationale}
        >
          {advice.rationale}
        </span>
      </div>
    </div>
  );
}
