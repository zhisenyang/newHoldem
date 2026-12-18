import { useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import {
  computeRoundSquidPool,
  createDefaultSquidConfig,
  sanitizeSquidConfig,
  simulateSquidSettlementPreview,
} from '../shared/squidGame';
import type {
  ClientPlayerView,
  SquidCountPreset,
  SquidGameConfig,
  SquidGameMode,
  SquidGameState,
  SquidMultiplierRule,
  SquidSplitPotRule,
} from '../shared/types';

interface SquidConfigFieldsProps {
  value: SquidGameConfig;
  bigBlind: number;
  disabled?: boolean;
  showSplitPotRule?: boolean;
  tablePlayers?: ClientPlayerView[];
  activeSquidState?: SquidGameState;
  dealerSeatIndex?: number;
  onChange: (next: SquidGameConfig) => void;
}

const MODE_OPTIONS: Array<{ value: SquidGameMode; label: string; desc: string }> = [
  { value: 'progressive', label: '多鱿鱼累进', desc: '可囤多只 · 阶梯翻倍' },
  { value: 'classic', label: '经典多鱿鱼', desc: '可拿多只 · 默认平价' },
  { value: 'standup', label: '站立模式', desc: '每人限1只 · 最后买单' },
];

const BOUNTY_BB_PRESETS = [1, 2, 3, 5, 10] as const;

const POOL_PRESETS: Array<{ value: SquidCountPreset; label: string }> = [
  { value: 'n_plus_1', label: '人数+1' },
  { value: 'n_plus_3', label: '人数+3' },
  { value: 'double_n', label: '人数×2' },
  { value: 'custom', label: '自定义' },
];

const MULTIPLIER_OPTIONS: Array<{ value: SquidMultiplierRule; label: string }> = [
  { value: 'double', label: '翻倍 1/2/4×' },
  { value: 'linear', label: '阶梯 1/2/3×' },
  { value: 'flat', label: '平价 1×' },
];

const MAX_MULT_OPTIONS = [4, 8, 16] as const;

const SPLIT_POT_OPTIONS: Array<{ value: SquidSplitPotRule; label: string }> = [
  { value: 'main_winner', label: '主池最大赢家' },
  { value: 'all_winners', label: '平分各得1只' },
  { value: 'none', label: '平分不发' },
];

function buildNaturalRuleSummary(
  value: SquidGameConfig,
  playerCount: number,
  effectiveStartCount: number = playerCount
): string {
  const pool = computeRoundSquidPool(value, playerCount);
  const multDesc =
    value.mode === 'standup' || value.multiplierRule === 'flat'
      ? '每只固定 1× 单价'
      : value.multiplierRule === 'linear'
        ? `第 1/2/3 只按 1×/2×/3× 阶梯递增（单只封顶 ${value.maxMultiplier}×）`
        : `第 1/2/3 只按 1×/2×/4× 翻倍递增（单只封顶 ${value.maxMultiplier}×）`;
  const triggerDesc =
    value.mode === 'standup'
      ? '仅剩 1 人 0 鱿鱼或池空时结算'
      : effectiveStartCount === 2
        ? '双人开局仅在池空时统一结算'
        : value.endOnSingleZero
          ? '仅剩 1 人 0 鱿鱼或池空时结算'
          : '池空时统一结算';
  const sevenTwoDesc =
    value.sevenTwoBonus > 0 ? `；用 7-2 独赢主池另收每人 ${value.sevenTwoBonus} 彩头` : '';
  return `当前 ${playerCount} 人局每轮 ${pool} 只鱿鱼，单价 ${value.bountyPerSquid} 筹码；${multDesc}；${triggerDesc}${sevenTwoDesc}。`;
}

export function SquidConfigFields({
  value,
  bigBlind,
  disabled = false,
  showSplitPotRule = false,
  tablePlayers,
  activeSquidState,
  dealerSeatIndex = 0,
  onChange,
}: SquidConfigFieldsProps) {
  const safeBb = Math.max(2, Math.floor(bigBlind || 20));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [lobbyPreviewSeats, setLobbyPreviewSeats] = useState<6 | 8>(6);
  const [bountyDraft, setBountyDraft] = useState<string | null>(null);
  const [bountyError, setBountyError] = useState<string | null>(null);
  const [countError, setCountError] = useState<string | null>(null);

  const update = (partial: Partial<SquidGameConfig>) => {
    onChange(sanitizeSquidConfig(partial, safeBb, value));
  };

  const hasLiveTablePlayers = Boolean(tablePlayers && tablePlayers.length >= 2);
  const previewPlayers = hasLiveTablePlayers
    ? tablePlayers!.map((p) => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        seatIndex: p.seatIndex,
      }))
    : Array.from({ length: lobbyPreviewSeats }, (_, i) => ({
        id: `sim_${i}`,
        name: `座位 ${i + 1}`,
        chips: safeBb * 100,
        seatIndex: i,
      }));

  const effectiveRoundStartCount =
    hasLiveTablePlayers &&
    activeSquidState &&
    activeSquidState.roundNumber > 0 &&
    activeSquidState.remainingSquids > 0 &&
    activeSquidState.roundStartParticipantCount >= 2
      ? activeSquidState.roundStartParticipantCount
      : previewPlayers.length;

  const previewSettlement = simulateSquidSettlementPreview({
    config: value,
    players: previewPlayers,
    currentSquids: hasLiveTablePlayers ? activeSquidState?.playerSquids : undefined,
    roundStartParticipantCount: effectiveRoundStartCount,
    dealerSeatIndex,
    configVersion: activeSquidState?.configVersion ?? 1,
    roundNumber: activeSquidState?.roundNumber || 1,
  });

  const anyCapped = previewSettlement.details.some((d) => d.cappedByStack);
  const bountyInBb = (value.bountyPerSquid / safeBb).toFixed(
    value.bountyPerSquid % safeBb === 0 ? 0 : 1
  );

  return (
    <div className="space-y-3.5 text-xs">
      {/* Natural-language Rule Summary (I-01) */}
      <div
        data-testid="squid-rule-summary"
        className="rounded border border-[#D4A853]/25 bg-[#12100B]/85 px-3 py-2 text-[11px] leading-relaxed text-[#E5DEC9]"
      >
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <span className="font-semibold text-[#E8CF96]">规则摘要</span>
          {!disabled && (
            <button
              type="button"
              onClick={() => {
                setBountyDraft(null);
                setBountyError(null);
                setCountError(null);
                onChange(createDefaultSquidConfig(safeBb, { enabled: value.enabled }));
              }}
              className="inline-flex items-center gap-1 text-[10px] text-[#98A49E] hover:text-white transition-colors cursor-pointer"
            >
              <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
              <span>恢复默认</span>
            </button>
          )}
        </div>
        <p>{buildNaturalRuleSummary(value, previewPlayers.length, effectiveRoundStartCount)}</p>
      </div>

      {/* Tier 1: Basic Settings (Mode + Unit Bounty) */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#A8B2AD]">基础模式</span>
          <span className="text-[11px] text-[#7D8882]">
            {MODE_OPTIONS.find((m) => m.value === value.mode)?.desc}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {MODE_OPTIONS.map((opt) => {
            const active = value.mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={disabled}
                data-testid={`squid-mode-${opt.value}`}
                onClick={() => update({ mode: opt.value })}
                className={`touch-manipulation h-8 rounded border px-2 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                  active
                    ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                    : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#A8B2AD]">
            单只鱿鱼单价（内部按筹码结算 · 范围 1–100,000）
          </span>
          <span className="font-mono-num text-[11px] text-[#E8CF96]">
            {value.bountyPerSquid.toLocaleString()} ({bountyInBb} BB)
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {BOUNTY_BB_PRESETS.map((mult) => {
            const target = safeBb * mult;
            const active = value.bountyPerSquid === target;
            return (
              <button
                key={mult}
                type="button"
                disabled={disabled}
                data-testid={`squid-bounty-${mult}bb`}
                onClick={() => {
                  setBountyDraft(null);
                  setBountyError(null);
                  update({ bountyPerSquid: target });
                }}
                className={`touch-manipulation font-mono-num h-8 rounded border text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                  active
                    ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                    : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                }`}
              >
                {mult}BB
              </button>
            );
          })}
          <input
            type="number"
            min={1}
            max={100000}
            disabled={disabled}
            aria-label="自定义单只鱿鱼单价（筹码）"
            data-testid="squid-bounty-input"
            value={bountyDraft ?? String(value.bountyPerSquid)}
            onChange={(e) => {
              const raw = e.target.value;
              setBountyDraft(raw);
              if (!raw.trim()) {
                setBountyError('请输入 1–100,000 之间的整数筹码');
                return;
              }
              const v = Math.floor(Number(raw));
              if (!Number.isFinite(v) || v < 1 || v > 100_000) {
                setBountyError('单价须在 1–100,000 筹码之间');
                return;
              }
              setBountyError(null);
              update({ bountyPerSquid: v });
            }}
            onBlur={() => setBountyDraft(null)}
            className={`font-mono-num h-8 w-full rounded border bg-[#080A0B] px-1.5 text-center text-xs text-[#E8CF96] focus:outline-none disabled:opacity-50 ${
              bountyError
                ? 'border-[#EF4444]/80 focus:border-[#EF4444]'
                : 'border-white/[0.14] focus:border-[#D4A853]'
            }`}
          />
        </div>
        {bountyError && (
          <p role="alert" className="mt-1 text-[11px] text-[#FCA5A5]">
            {bountyError}
          </p>
        )}
      </div>

      {/* Tier 2: Collapsible Advanced Settings (I-01) */}
      <div className="rounded border border-white/[0.08] bg-[#080A0C]/65">
        <button
          type="button"
          data-testid="squid-advanced-toggle"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-3 py-2 text-[11px] font-medium text-[#C8D0CC] hover:text-white transition-colors cursor-pointer"
        >
          <span>高级规则（池总数 · 累进倍率 · 封顶 · 平分与 7-2 彩头）</span>
          {advancedOpen ? (
            <ChevronUp className="h-3.5 w-3.5 text-[#D4A853]" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-[#D4A853]" aria-hidden="true" />
          )}
        </button>

        {advancedOpen && (
          <div className="space-y-3 border-t border-white/[0.06] p-3">
            {value.mode !== 'standup' && (
              <>
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#A8B2AD]">每轮鱿鱼池总数</span>
                    <span className="font-mono-num text-[11px] text-[#8CC9AA]">
                      {previewPlayers.length}人桌 = {computeRoundSquidPool(value, previewPlayers.length)} 只
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {POOL_PRESETS.map((preset) => {
                      const active = value.squidCountPreset === preset.value;
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          disabled={disabled}
                          data-testid={`squid-pool-${preset.value}`}
                          onClick={() => {
                            setCountError(null);
                            update({ squidCountPreset: preset.value });
                          }}
                          className={`touch-manipulation h-8 rounded border text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                            active
                              ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                              : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  {value.squidCountPreset === 'custom' && (
                    <div className="mt-2 space-y-1">
                      <div className="flex items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#080A0B] px-3 py-1.5">
                        <span className="text-[11px] text-[#8E9893]">自定义每轮只数 (2–30)</span>
                        <input
                          type="number"
                          min={2}
                          max={30}
                          disabled={disabled}
                          data-testid="squid-custom-count-input"
                          value={value.customSquidCount}
                          onChange={(e) => {
                            const v = Math.floor(Number(e.target.value));
                            if (!Number.isFinite(v) || v < 2 || v > 30) {
                              setCountError('自定义鱿鱼总数须在 2–30 只之间');
                              return;
                            }
                            setCountError(null);
                            update({ customSquidCount: v });
                          }}
                          className="font-mono-num h-7 w-20 rounded border border-white/[0.14] bg-[#0C1012] px-2 text-right text-xs text-[#E8CF96] focus:border-[#D4A853] focus:outline-none disabled:opacity-50"
                        />
                      </div>
                      {countError && (
                        <p role="alert" className="text-[11px] text-[#FCA5A5]">
                          {countError}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#A8B2AD]">多鱿鱼累进倍率</span>
                    {value.multiplierRule !== 'flat' && (
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] text-[#7D8882]">单只上限</span>
                        {MAX_MULT_OPTIONS.map((cap) => (
                          <button
                            key={cap}
                            type="button"
                            disabled={disabled}
                            onClick={() => update({ maxMultiplier: cap })}
                            className={`font-mono-num h-5 rounded border px-1.5 text-[10px] transition-colors disabled:opacity-50 cursor-pointer ${
                              value.maxMultiplier === cap
                                ? 'border-[#D4A853]/75 bg-[#D4A853]/18 text-[#F5E4B8]'
                                : 'border-white/[0.08] bg-[#080A0B] text-[#8B9590] hover:text-white'
                            }`}
                          >
                            {cap}×
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {MULTIPLIER_OPTIONS.map((opt) => {
                      const active = value.multiplierRule === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={disabled}
                          data-testid={`squid-mult-${opt.value}`}
                          onClick={() => update({ multiplierRule: opt.value })}
                          className={`touch-manipulation h-8 rounded border text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                            active
                              ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                              : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(() => {
                // Keep checkbox editable so hosts can pre-configure before filling seats,
                // while noting when a 2-player heads-up start defers settlement to pool exhaustion.
                const singleZeroInert = value.mode !== 'standup' && effectiveRoundStartCount === 2;
                return (
                  <label
                    title={singleZeroInert ? '双人开局仅在鱿鱼池分完时结算（补人后开新轮即可生效）' : undefined}
                    className="flex items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#080A0B] px-2.5 py-2 cursor-pointer"
                  >
                    <span className="text-[11px] text-[#D6DDD9]">
                      仅剩 1 人 0 鱿鱼即结算
                      {singleZeroInert && (
                        <span className="ml-1 text-[10px] text-[#8B9691]">（双人开局不生效）</span>
                      )}
                    </span>
                    <input
                      type="checkbox"
                      disabled={disabled || value.mode === 'standup'}
                      checked={value.mode === 'standup' ? true : value.endOnSingleZero}
                      onChange={(e) => update({ endOnSingleZero: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[#D4A853] cursor-pointer disabled:cursor-not-allowed"
                    />
                  </label>
                );
              })()}
              <label className="flex items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#080A0B] px-2.5 py-2 cursor-pointer">
                <span className="text-[11px] text-[#D6DDD9]">结算后自动开新轮（清空计数）</span>
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={value.autoRestartRound}
                  onChange={(e) => update({ autoRestartRound: e.target.checked })}
                  className="h-3.5 w-3.5 accent-[#D4A853] cursor-pointer"
                />
              </label>
            </div>

            {showSplitPotRule && (
              <div>
                <span className="mb-1.5 block text-[11px] font-medium text-[#A8B2AD]">
                  主池平分归属
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {SPLIT_POT_OPTIONS.map((opt) => {
                    const active = value.splitPotRule === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={disabled}
                        onClick={() => update({ splitPotRule: opt.value })}
                        className={`touch-manipulation h-7 rounded border text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                          active
                            ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                            : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#A8B2AD]">
                  7-2 彩头（需独赢主池并亮牌，按现存筹码封顶）
                </span>
                <span className="font-mono-num text-[11px] text-[#8E9893]">
                  {value.sevenTwoBonus > 0 ? `每人 ${value.sevenTwoBonus}` : '已关闭'}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[0, 1, 2, 5].map((mult) => {
                  const target = mult * safeBb;
                  const active = value.sevenTwoBonus === target;
                  return (
                    <button
                      key={mult}
                      type="button"
                      disabled={disabled}
                      onClick={() => update({ sevenTwoBonus: target })}
                      className={`touch-manipulation font-mono-num h-7 rounded border text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                        active
                          ? 'border-[#D4A853] bg-[#D4A853]/18 text-[#F5E4B8]'
                          : 'border-white/[0.1] bg-[#080A0B] text-[#949E99] hover:text-white'
                      }`}
                    >
                      {mult === 0 ? '关闭' : `${mult}BB`}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Real-Table / 6P-8P Live Zero-Sum Payout Preview (3.2 & I-04) */}
      <div
        data-testid="squid-payout-preview"
        className="rounded border border-white/[0.08] bg-[#090C0E] p-3 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px]">
            <span className="font-semibold text-[#E8CF96]">
              {hasLiveTablePlayers
                ? `实桌结算模拟（${previewPlayers.length} 人 · R${previewSettlement.roundNumber} · v${previewSettlement.configVersion}）`
                : `标准桌结算模拟（${previewPlayers.length} 人）`}
            </span>
            <span className="font-mono-num text-[10px] text-[#6EE7B7]">
              {previewSettlement.zeroSumVerified ? '零和校验 ✓' : '待校验'}
            </span>
          </div>

          {!hasLiveTablePlayers && (
            <div className="flex items-center gap-1">
              {([6, 8] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  data-testid={`squid-preview-seats-${cnt}`}
                  onClick={() => setLobbyPreviewSeats(cnt)}
                  className={`font-mono-num h-5 rounded border px-1.5 text-[10px] transition-colors cursor-pointer ${
                    lobbyPreviewSeats === cnt
                      ? 'border-[#D4A853]/75 bg-[#D4A853]/18 text-[#F5E4B8]'
                      : 'border-white/[0.1] text-[#8E9893] hover:text-white'
                  }`}
                >
                  {cnt}人
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {previewSettlement.details.map((d) => (
            <div
              key={d.playerId}
              className={`rounded border px-2 py-1 text-[10.5px] font-mono-num ${
                d.isLoser
                  ? 'border-[#EF4444]/40 bg-[#201012]/70 text-[#FCA5A5]'
                  : 'border-white/[0.06] bg-[#0D1114] text-[#D8DFDB]'
              }`}
            >
              <div className="truncate font-sans text-[10.5px] font-medium">{d.playerName}</div>
              <div className="flex items-center justify-between gap-1 mt-0.5">
                <span className="text-[#8E9893]">
                  {d.squids}🦑{d.weightedUnits > d.squids ? `·${d.weightedUnits}×` : ''}
                </span>
                <span className={d.netChange >= 0 ? 'text-[#8CC9AA]' : 'text-[#FCA5A5]'}>
                  {d.netChange >= 0 ? `+${d.netChange}` : d.netChange}
                </span>
              </div>
              {d.cappedByStack && (
                <div className="text-[9.5px] text-[#F59E0B]">短码封顶</div>
              )}
            </div>
          ))}
        </div>

        {anyCapped && (
          <p className="text-[10.5px] text-[#F59E0B]">
            ⚠ 有玩家当前筹码低于模拟最大赔付，结算时将按其现存筹码按比例封顶分配并保持严格零和。
          </p>
        )}
      </div>
    </div>
  );
}
