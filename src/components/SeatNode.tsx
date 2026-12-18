import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BellRing, X } from 'lucide-react';
import { computeChatBubbleOffset, isEmojiOnlyMessage } from '../shared/chatUtils';
import {
  resolvePlayerAvatarProfile,
  type ResolvedPlayerAvatarProfile,
} from '../shared/playerProfile';
import type { Card, ChatMessage, ClientPlayerView } from '../shared/types';
import type { AvatarImpactEvent } from '../utils/avatarImpactFx';
import { AvatarAchievementShowcase } from './AchievementBadge';
import { AvatarImpactBubbleCanvas } from './AvatarImpactBubbleCanvas';
import { ChipStackVisual2D } from './ChipStack2D';
import { PlayerAvatar } from './PlayerAvatar';
import { PlayingCard } from './PlayingCard';

export interface SeatNudgeFx {
  id: string;
  message: string;
}

interface SeatNodeProps {
  player: ClientPlayerView;
  positionLabel?: string;
  isSelf: boolean;
  isTurn: boolean;
  isDealer: boolean;
  isSmallBlind: boolean;
  isBigBlind: boolean;
  isWinner: boolean;
  winAmount?: number;
  highlightedCards: Card[];
  secondsRemaining: number | null;
  turnTimeoutSec?: number;
  chatBubble?: ChatMessage | null;
  impactFx?: AvatarImpactEvent | null;
  nudgeFx?: SeatNudgeFx | null;
  isNewlyJoined?: boolean;
  compact?: boolean;
  canRemoveBot?: boolean;
  syncedProfile?: ResolvedPlayerAvatarProfile | null;
  squidEnabled?: boolean;
  squidInRound?: boolean;
  squidCount?: number;
  squidWeightedUnits?: number;
  squidIsBubble?: boolean;
  squidJustAwarded?: boolean;
  onRemoveBot?: (botId: string) => void;
  onNudgePlayer?: (playerId: string) => void;
  onInspectPlayer?: (playerId: string) => void;
  onOpenAchievements?: () => void;
}

function isCardInSet(card: Card, set: Card[]): boolean {
  return set.some((c) => c.rank === card.rank && c.suit === card.suit);
}

export function SeatNode({
  player,
  positionLabel,
  isSelf,
  isTurn,
  isDealer,
  isSmallBlind,
  isBigBlind,
  isWinner,
  winAmount,
  highlightedCards,
  secondsRemaining,
  turnTimeoutSec = 30,
  chatBubble = null,
  impactFx = null,
  nudgeFx = null,
  isNewlyJoined = false,
  compact = false,
  canRemoveBot = false,
  syncedProfile = null,
  squidEnabled = false,
  squidInRound = true,
  squidCount = 0,
  squidWeightedUnits = 0,
  squidIsBubble = false,
  squidJustAwarded = false,
  onRemoveBot,
  onNudgePlayer,
  onInspectPlayer,
  onOpenAchievements,
}: SeatNodeProps) {
  const resolved = syncedProfile ?? resolvePlayerAvatarProfile(player, []);
  const clickTimerRef = useRef<number | null>(null);
  const [avatarHoverPulse, setAvatarHoverPulse] = useState(0);

  const triggerAvatarRipple = () => {
    if (impactFx) {
      setAvatarHoverPulse((n) => n + 1);
    }
  };

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  const handleOpponentAvatarClick = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      onInspectPlayer?.(player.id);
    }, 220);
  };

  const handleOpponentAvatarDoubleClick = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    onNudgePlayer?.(player.id);
  };

  const isFolded = player.inHand && player.folded && !isWinner;
  const dimmed = player.folded || !player.inHand;
  const showNonBlindPosition = Boolean(positionLabel && !isDealer && !isSmallBlind && !isBigBlind);
  const persistentActionText = (() => {
    if (!player.inHand || isFolded || isWinner) return null;
    if (player.allIn) {
      return player.currentBet > 0 ? `全下 ${player.currentBet.toLocaleString()}` : '全下';
    }
    if (player.lastActionLabel) {
      return player.lastActionLabel;
    }
    if (player.currentBet > 0) {
      return `下注 ${player.currentBet.toLocaleString()}`;
    }
    return null;
  })();
  const persistentActionTone = (() => {
    if (!persistentActionText) return '';
    if (player.allIn || persistentActionText.includes('全下')) {
      return 'border-[#D4A853]/70 bg-[#21180B]/94 text-[#F6DF9F]';
    }
    if (persistentActionText.includes('加注') || persistentActionText.includes('下注')) {
      return 'border-[#C98574]/60 bg-[#201311]/94 text-[#F2CFC5]';
    }
    if (persistentActionText.includes('跟注')) {
      return 'border-[#579D7E]/55 bg-[#0F1E18]/94 text-[#A7DFC4]';
    }
    if (persistentActionText.includes('小盲') || persistentActionText.includes('大盲')) {
      return 'border-white/[0.12] bg-[#0B0E10]/90 text-[#A8B4AE]';
    }
    return 'border-[#64829E]/50 bg-[#0F171E]/94 text-[#B8D0E4]';
  })();
  const hasTimedTurn = turnTimeoutSec > 0 && secondsRemaining !== null;
  const isAgentPlayer = Boolean(player.isAgent);
  const agentThinking = isTurn && player.agentStatus === 'thinking';
  const agentErrored =
    player.agentStatus === 'error' || Boolean(player.agentError);
  const turnPct =
    isTurn && hasTimedTurn
      ? Math.max(0, Math.min(100, (secondsRemaining / turnTimeoutSec) * 100))
      : 0;

  const bubbleJitter = chatBubble
    ? computeChatBubbleOffset(chatBubble.id, player.seatIndex)
    : null;
  const bubbleStyle: CSSProperties | undefined = bubbleJitter
    ? ({
        '--bubble-x': `${bubbleJitter.offsetX}px`,
        '--bubble-y': `${-bubbleJitter.liftY}px`,
        '--bubble-rot': `${bubbleJitter.tiltDeg}deg`,
      } as CSSProperties)
    : undefined;

  if (isSelf) {
    return (
      <div
        data-testid={`seat-${player.id}`}
        className={`relative flex items-end justify-center gap-3 sm:gap-4 ${
          impactFx ? 'z-50' : ''
        } ${isNewlyJoined ? 'animate-seat-enter' : ''}`}
      >
        {/* Crisp 2D Hero Hole Cards (refined proportion complementing the 3D table) */}
        <div
          data-seat-cards={player.id}
          className="flex items-center gap-1.5"
        >
          {player.holeCards && player.holeCards.length > 0 ? (
            player.holeCards.map((card, idx) => (
              <PlayingCard
                key={`${card.suit}-${card.rank}-${idx}`}
                card={card}
                size="md"
                dimmed={player.folded && !player.revealed}
                highlighted={
                  highlightedCards.length > 0 && isCardInSet(card, highlightedCards)
                }
              />
            ))
          ) : (
            <div className="flex h-[68px] sm:h-[90px] items-center rounded border border-dashed border-white/[0.1] bg-[#0B0E10]/74 px-4 text-xs text-[#7D8782]">
              等待发牌
            </div>
          )}
        </div>

        {/* Sleek Self Nameplate */}
        <div
          data-seat-anchor={player.id}
          data-folded={isFolded ? 'true' : undefined}
          className={`relative overflow-visible min-w-[196px] sm:min-w-[238px] rounded-md px-3 py-2.5 backdrop-blur-md transition-all ${
            impactFx ? 'z-50' : ''
          } ${
            isWinner
              ? 'border border-[#D4A853]/85 bg-[#121613]/92 animate-chip-impact'
              : isTurn
              ? 'border border-[#E8CF96]/80 bg-[#121614]/94 animate-turn-glow'
              : isFolded
              ? 'border border-dashed border-[#EF4444]/35 bg-[#090A0C]/72'
              : 'border border-white/[0.08] bg-[#0B0E10]/86'
          } ${dimmed && !isWinner && !isFolded ? 'opacity-70' : ''}`}
        >
          {nudgeFx && (
            <div
              key={nudgeFx.id}
              role="status"
              data-testid={`nudge-bubble-${player.id}`}
              className="pointer-events-none absolute -top-9 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded border border-[#D4A853]/55 bg-[#12100C]/98 px-2.5 py-1 text-[11px] font-medium text-[#EED9A5] shadow-lg animate-chip-impact flex items-center gap-1.5"
            >
              <BellRing className="h-3 w-3 text-[#D4A853]" aria-hidden="true" />
              <span>{nudgeFx.message}</span>
            </div>
          )}

          {chatBubble &&
            (isEmojiOnlyMessage(chatBubble.text) ? (
              <div
                key={chatBubble.id}
                role="status"
                data-testid={`chat-bubble-${player.id}`}
                data-bubble-offset-x={bubbleJitter?.offsetX ?? 0}
                style={bubbleStyle}
                className="pointer-events-none absolute bottom-full left-7 z-30 mb-2.5 select-none text-[32px] leading-none tracking-tight drop-shadow-[0_6px_14px_rgba(0,0,0,0.82)] animate-emote-pop"
              >
                {chatBubble.text}
              </div>
            ) : (
              <div
                key={chatBubble.id}
                role="status"
                data-testid={`chat-bubble-${player.id}`}
                data-bubble-offset-x={bubbleJitter?.offsetX ?? 0}
                style={bubbleStyle}
                className="pointer-events-none absolute bottom-full left-2 z-30 mb-3 w-max max-w-[228px] rounded-xl border border-white/[0.16] bg-[#0D1114]/94 backdrop-blur-md px-3 py-1.5 text-xs font-medium text-[#F5F2EB] shadow-[0_10px_28px_rgba(0,0,0,0.65)] animate-chat-bubble"
              >
                <span className="block break-words leading-snug">{chatBubble.text}</span>
                <span
                  aria-hidden="true"
                  className="absolute -bottom-1 left-6 h-2 w-2 rotate-45 border-b border-r border-white/[0.16] bg-[#0D1114]"
                />
              </div>
            ))}

          {(isDealer || isSmallBlind || isBigBlind || showNonBlindPosition || squidEnabled) && (
            <div className="absolute -top-2.5 right-2.5 z-20 flex items-center gap-1">
              {squidEnabled &&
                (!squidInRound ? (
                  <span
                    data-testid={`badge-squid-${player.id}`}
                    title="本轮鱿鱼进行中，当前为中途入座，下一轮自动参与"
                    className="inline-flex h-5 items-center gap-1 rounded-full border border-white/[0.14] bg-[#121619]/90 px-2 font-mono-num text-[10px] font-medium text-[#8B9691] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                  >
                    <span>🦑</span>
                    <span>下轮入局</span>
                  </span>
                ) : (
                  <span
                    data-testid={`badge-squid-${player.id}`}
                    title={
                      squidCount > 0
                        ? `已获 ${squidCount} 只鱿鱼（结算折算 ${squidWeightedUnits} 倍单价）`
                        : squidIsBubble
                          ? '尚未上岸（鱿鱼泡沫期高危！）'
                          : '尚未上岸（0 只鱿鱼）'
                    }
                    className={`inline-flex h-5 items-center gap-1 rounded-full border px-2 font-mono-num text-[10px] font-semibold shadow-[0_2px_6px_rgba(0,0,0,0.55)] ${
                      squidCount > 0
                        ? squidJustAwarded
                          ? 'border-[#F0C86E] bg-[#2B210B]/95 text-[#FFEBA8] animate-chip-impact motion-reduce:animate-none'
                          : 'border-[#D4A853]/75 bg-[#1B160C]/95 text-[#F2DFAA]'
                        : squidIsBubble
                          ? 'border-[#EF4444]/65 bg-[#2A1012]/95 text-[#FCA5A5]'
                          : 'border-white/[0.16] bg-[#121619]/95 text-[#9AA6A0]'
                    }`}
                  >
                    <span>{squidIsBubble && squidCount === 0 ? '⚠' : '🦑'}</span>
                    <span>
                      {squidCount > 0
                        ? squidWeightedUnits > squidCount
                          ? `×${squidCount} (${squidWeightedUnits}×)`
                          : `×${squidCount}`
                        : squidIsBubble
                          ? '0 泡沫'
                          : '0 未上岸'}
                    </span>
                  </span>
                ))}
              {isDealer && (
                <span
                  title="庄位 / 按钮位 (Dealer / Button)"
                  data-testid={`badge-dealer-${player.id}`}
                  className="inline-flex h-5 items-center gap-1 rounded-full border border-[#D4A853]/75 bg-[#1B160C]/95 px-2 text-[10px] font-semibold tracking-tight text-[#F2DFAA] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                >
                  <span className="font-mono-num font-bold text-[#E8C56E]">D</span>
                  <span>庄位</span>
                </span>
              )}
              {isSmallBlind && (
                <span
                  title="小盲位 (Small Blind)"
                  data-testid={`badge-sb-${player.id}`}
                  className="inline-flex h-5 items-center gap-1 rounded-full border border-[#7BA6B8]/55 bg-[#0D1A21]/95 px-2 text-[10px] font-semibold tracking-tight text-[#C7E0EB] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                >
                  <span className="font-mono-num font-bold text-[#95C7DC]">SB</span>
                  <span>小盲</span>
                </span>
              )}
              {isBigBlind && (
                <span
                  title="大盲位 (Big Blind)"
                  data-testid={`badge-bb-${player.id}`}
                  className="inline-flex h-5 items-center gap-1 rounded-full border border-[#C98574]/55 bg-[#221110]/95 px-2 text-[10px] font-semibold tracking-tight text-[#F0D3C8] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                >
                  <span className="font-mono-num font-bold text-[#E8CF96]">BB</span>
                  <span>大盲</span>
                </span>
              )}
              {showNonBlindPosition && (
                <span
                  title={`当前位置 (${positionLabel})`}
                  data-testid={`badge-pos-${player.id}`}
                  className="inline-flex h-5 items-center rounded-full border border-white/[0.18] bg-[#121619]/95 px-2 font-mono-num text-[10px] font-semibold tracking-tight text-[#D5DDD8] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                >
                  {positionLabel}
                </span>
              )}
            </div>
          )}

          <div className="flex items-center gap-3">
            {/* Self Avatar: Clean portrait with zero overlapping corner clutter */}
            <div className="relative shrink-0 overflow-visible">
              <AvatarImpactBubbleCanvas
                event={impactFx}
                playerId={player.id}
                placement="self"
                interactiveNonce={avatarHoverPulse}
              />
              <button
                type="button"
                onMouseEnter={triggerAvatarRipple}
                onClick={() => {
                  triggerAvatarRipple();
                  if (onInspectPlayer) onInspectPlayer(player.id);
                  else onOpenAchievements?.();
                }}
                data-testid={`profile-avatar-${player.id}`}
                title="单击查看我的档案与成就"
                aria-label={`查看 ${player.name} 的档案与成就`}
                className="group relative flex rounded-full focus-visible:outline-2 focus-visible:outline-[#D4A853] active:scale-95 transition-transform cursor-pointer"
              >
                {nudgeFx && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-1 rounded-full border-2 border-[#D4A853] animate-nudge-pulse"
                  />
                )}
                <PlayerAvatar
                  avatar={resolved.avatar}
                  name={player.name}
                  size="lg"
                  rankTier={resolved.rankTier}
                  showRankAura={!isFolded}
                  className={`group-hover:border-[#E8CF96] transition-all ${
                    isFolded ? 'grayscale brightness-60 opacity-65' : ''
                  }`}
                />
              </button>
              {isFolded && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-1.5 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[#EF4444]/55 bg-[#241012]/95 px-2 py-[1px] font-mono-num text-[9px] font-bold tracking-wider text-[#FCA5A5] shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
                >
                  FOLD
                </span>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`truncate text-xs sm:text-sm font-semibold max-w-[120px] sm:max-w-[152px] ${
                      isFolded ? 'line-through text-[#6E7772]' : 'text-[#F3F1EC]'
                    }`}
                  >
                    {player.name}
                  </span>
                  {resolved.equippedAchievement && (
                    <AvatarAchievementShowcase
                      equippedAchievement={resolved.equippedAchievement}
                      achievementDates={resolved.achievementDates}
                      size="xs"
                      tooltipPlacement="top"
                      onOpenAchievements={() =>
                        onInspectPlayer ? onInspectPlayer(player.id) : onOpenAchievements?.()
                      }
                      className="shrink-0"
                    />
                  )}
                  {isAgentPlayer && (
                    <span
                      title="LLM Agent 牌手"
                      className="shrink-0 rounded border border-[#9B7BD4]/50 bg-[#2A1E3F]/80 px-1 py-[0.5px] text-[9px] font-bold tracking-wider text-[#D8C4FF]"
                    >
                      AI
                    </span>
                  )}
                  {agentErrored && (
                    <span
                      title={player.agentError ?? 'Agent 决策失败'}
                      data-testid={`agent-error-mark-${player.id}`}
                      className="shrink-0 rounded border border-[#EF4444]/55 bg-[#2A1215]/90 px-1 py-[0.5px] text-[9px] font-bold tracking-wider text-[#FCA5A5]"
                    >
                      出错
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-1 flex items-center justify-between gap-2">
                <span
                  className={`font-mono-num text-sm sm:text-base font-bold ${
                    isFolded ? 'text-[#7C847F]' : 'text-[#E8CF96]'
                  }`}
                >
                  {player.chips.toLocaleString()}
                </span>
                {isFolded ? null : agentThinking ? (
                  <span
                    data-testid={`agent-thinking-${player.id}`}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C4A6F0]"
                  >
                    {player.currentBet > 0 && (
                      <span className="font-mono-num text-[11px] font-normal text-[#9AA5A0]">
                        注 {player.currentBet}
                      </span>
                    )}
                    <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#C4A6F0]" />
                    <span>思考中…</span>
                  </span>
                ) : isTurn && hasTimedTurn ? (
                  <span className="inline-flex items-center gap-1.5 font-mono-num text-xs font-semibold">
                    {player.currentBet > 0 && (
                      <span className="text-[11px] font-normal text-[#9AA5A0]">
                        注 {player.currentBet}
                      </span>
                    )}
                    <span
                      className={
                        secondsRemaining <= 5 ? 'text-[#F87171]' : 'text-[#E8CF96]'
                      }
                    >
                      行动 {secondsRemaining}s
                    </span>
                  </span>
                ) : isTurn ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E8CF96]">
                    {player.currentBet > 0 && (
                      <span className="font-mono-num text-[11px] font-normal text-[#9AA5A0]">
                        注 {player.currentBet}
                      </span>
                    )}
                    <span>行动中</span>
                  </span>
                ) : isWinner && winAmount ? (
                  <span className="font-mono-num text-xs font-semibold text-[#8CC9AA]">
                    +{winAmount}
                  </span>
                ) : player.currentBet > 0 ? (
                  <span className="inline-flex items-center gap-1 font-mono-num text-[11px] text-[#9AA5A0]">
                    <span className="md:hidden">
                      <ChipStackVisual2D amount={player.currentBet} maxLayers={4} />
                    </span>
                    <span>下注 {player.currentBet}</span>
                  </span>
                ) : player.lastActionLabel ? (
                  <span className="text-[11px] text-[#9AA5A0]">{player.lastActionLabel}</span>
                ) : null}
              </div>
            </div>
          </div>

          {isTurn && hasTimedTurn && (
            <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className={`h-full transition-[width] duration-250 ease-linear ${
                  secondsRemaining <= 5 ? 'bg-[#EF4444]' : 'bg-[#D4A853]'
                }`}
                style={{ width: `${turnPct}%` }}
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  // Opponent Plate positioned in upper perimeter
  return (
    <div
      data-testid={`seat-${player.id}`}
      className={`relative flex flex-col items-center gap-1 transition-opacity duration-200 ${
        impactFx ? 'z-50' : ''
      } ${!player.connected && !player.isBot ? 'opacity-60' : ''} ${
        isNewlyJoined ? 'animate-seat-enter' : ''
      }`}
    >
      <div
        data-seat-anchor={player.id}
        data-folded={isFolded ? 'true' : undefined}
        className={`relative overflow-visible ${impactFx ? 'z-50' : ''} ${
          compact ? 'min-w-[152px] sm:min-w-[172px]' : 'min-w-[168px] sm:min-w-[206px]'
        } rounded-md px-2.5 py-2 backdrop-blur-md transition-all ${
          isWinner
            ? 'border border-[#D4A853]/85 bg-[#121613]/92 animate-chip-impact'
            : isTurn
            ? 'border border-[#E8CF96]/80 bg-[#121614]/94 animate-turn-glow'
            : isFolded
            ? 'border border-dashed border-[#EF4444]/35 bg-[#090A0C]/68'
            : 'border border-white/[0.08] bg-[#0B0E10]/84'
        } ${dimmed && !isWinner && !isFolded ? 'opacity-65' : ''}`}
      >
        {nudgeFx && (
          <div
            key={nudgeFx.id}
            role="status"
            data-testid={`nudge-bubble-${player.id}`}
            className="pointer-events-none absolute top-full left-1/2 z-40 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded border border-[#D4A853]/55 bg-[#12100C]/98 px-2.5 py-0.5 text-[11px] font-medium text-[#EED9A5] shadow-lg animate-chip-impact flex items-center gap-1.5"
          >
            <BellRing className="h-3 w-3 text-[#D4A853]" aria-hidden="true" />
            <span>{nudgeFx.message}</span>
          </div>
        )}

        {(isDealer || isSmallBlind || isBigBlind || showNonBlindPosition || squidEnabled) && (
          <div className="absolute -top-2.5 right-2 z-20 flex items-center gap-1">
            {squidEnabled &&
              (!squidInRound ? (
                <span
                  data-testid={`badge-squid-${player.id}`}
                  title="本轮鱿鱼进行中，当前为中途入座，下一轮自动参与"
                  className="inline-flex h-[19px] items-center gap-0.5 rounded-full border border-white/[0.14] bg-[#121619]/90 px-1.5 font-mono-num text-[9.5px] font-medium text-[#8B9691] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
                >
                  <span>🦑</span>
                  <span>下轮</span>
                </span>
              ) : (
                <span
                  data-testid={`badge-squid-${player.id}`}
                  title={
                    squidCount > 0
                      ? `已获 ${squidCount} 只鱿鱼（结算折算 ${squidWeightedUnits} 倍单价）`
                      : squidIsBubble
                        ? '尚未上岸（鱿鱼泡沫期高危！）'
                        : '尚未上岸（0 只鱿鱼）'
                  }
                  className={`inline-flex h-[19px] items-center gap-0.5 rounded-full border px-1.5 font-mono-num text-[9.5px] font-semibold shadow-[0_2px_6px_rgba(0,0,0,0.55)] ${
                    squidCount > 0
                      ? squidJustAwarded
                        ? 'border-[#F0C86E] bg-[#2B210B]/95 text-[#FFEBA8] animate-chip-impact motion-reduce:animate-none'
                        : 'border-[#D4A853]/75 bg-[#1B160C]/95 text-[#F2DFAA]'
                      : squidIsBubble
                        ? 'border-[#EF4444]/65 bg-[#2A1012]/95 text-[#FCA5A5]'
                        : 'border-white/[0.16] bg-[#121619]/95 text-[#9AA6A0]'
                  }`}
                >
                  <span>{squidIsBubble && squidCount === 0 ? '⚠' : '🦑'}</span>
                  <span>
                    {squidCount > 0
                      ? squidWeightedUnits > squidCount
                        ? `×${squidCount}·${squidWeightedUnits}×`
                        : `×${squidCount}`
                      : squidIsBubble
                        ? '0泡沫'
                        : '0'}
                  </span>
                </span>
              ))}
            {isDealer && (
              <span
                title="庄位 / 按钮位 (Dealer / Button)"
                data-testid={`badge-dealer-${player.id}`}
                className="inline-flex h-[19px] items-center gap-0.5 rounded-full border border-[#D4A853]/75 bg-[#1B160C]/95 px-2 text-[9.5px] font-semibold tracking-tight text-[#F2DFAA] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
              >
                <span className="font-mono-num font-bold text-[#E8C56E]">D</span>
                <span>庄位</span>
              </span>
            )}
            {isSmallBlind && (
              <span
                title="小盲位 (Small Blind)"
                data-testid={`badge-sb-${player.id}`}
                className="inline-flex h-[19px] items-center gap-0.5 rounded-full border border-[#7BA6B8]/55 bg-[#0D1A21]/95 px-2 text-[9.5px] font-semibold tracking-tight text-[#C7E0EB] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
              >
                <span className="font-mono-num font-bold text-[#95C7DC]">SB</span>
                <span>小盲</span>
              </span>
            )}
            {isBigBlind && (
              <span
                title="大盲位 (Big Blind)"
                data-testid={`badge-bb-${player.id}`}
                className="inline-flex h-[19px] items-center gap-0.5 rounded-full border border-[#C98574]/55 bg-[#221110]/95 px-2 text-[9.5px] font-semibold tracking-tight text-[#F0D3C8] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
              >
                <span className="font-mono-num font-bold text-[#E8CF96]">BB</span>
                <span>大盲</span>
              </span>
            )}
            {showNonBlindPosition && (
              <span
                title={`当前位置 (${positionLabel})`}
                data-testid={`badge-pos-${player.id}`}
                className="inline-flex h-[19px] items-center rounded-full border border-white/[0.18] bg-[#121619]/95 px-2 font-mono-num text-[9.5px] font-semibold tracking-tight text-[#D5DDD8] shadow-[0_2px_6px_rgba(0,0,0,0.55)]"
              >
                {positionLabel}
              </span>
            )}
          </div>
        )}

        {canRemoveBot && player.isBot && onRemoveBot && (
          <button
            type="button"
            onClick={() => onRemoveBot(player.id)}
            aria-label={`移除机器人 ${player.name}`}
            className="absolute -top-2 -left-2 flex h-5 w-5 items-center justify-center rounded-full border border-white/15 bg-[#14181A] text-[#9AA6A1] hover:text-white transition-colors"
          >
            <X className="h-3 w-3" />
          </button>
        )}

        <div className="flex items-center gap-2.5">
          {/* Opponent Avatar: Clean portrait with zero overlapping corner clutter */}
          <div className="relative shrink-0 overflow-visible">
            <AvatarImpactBubbleCanvas
              event={impactFx}
              playerId={player.id}
              placement="opponent"
              interactiveNonce={avatarHoverPulse}
            />
            <button
              type="button"
              onMouseEnter={triggerAvatarRipple}
              onClick={() => {
                triggerAvatarRipple();
                handleOpponentAvatarClick();
              }}
              onDoubleClick={handleOpponentAvatarDoubleClick}
              data-testid={`nudge-avatar-${player.id}`}
              title={`单击查看 ${player.name} 的档案与成就 · 双击提醒`}
              aria-label={`单击查看 ${player.name} 档案与成就，双击提醒`}
              className="group relative flex rounded-full focus-visible:outline-2 focus-visible:outline-[#D4A853] active:scale-95 transition-transform cursor-pointer"
            >
              {nudgeFx && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-1 rounded-full border-2 border-[#D4A853] animate-nudge-pulse"
                />
              )}
              <PlayerAvatar
                avatar={resolved.avatar}
                name={player.name}
                size="sm"
                rankTier={resolved.rankTier}
                showRankAura={!isFolded}
                className={`group-hover:border-[#E8CF96] transition-all ${
                  isFolded ? 'grayscale brightness-60 opacity-60' : ''
                }`}
              />
            </button>

            {isFolded && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-1.5 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[#EF4444]/55 bg-[#241012]/95 px-1.5 py-[0.5px] font-mono-num text-[8px] font-bold tracking-wider text-[#FCA5A5] shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
              >
                FOLD
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`truncate text-xs font-semibold max-w-[78px] sm:max-w-[98px] ${
                    isFolded ? 'line-through text-[#6E7772]' : 'text-[#F3F1EC]'
                  }`}
                >
                  {player.name}
                </span>
                {resolved.equippedAchievement && (
                  <AvatarAchievementShowcase
                    equippedAchievement={resolved.equippedAchievement}
                    achievementDates={resolved.achievementDates}
                    size="xs"
                    tooltipPlacement="bottom"
                    onOpenAchievements={() => onInspectPlayer?.(player.id)}
                    className="shrink-0"
                  />
                )}
                {player.isBot && (
                  <span
                    className={`shrink-0 text-[10px] font-normal ${
                      isAgentPlayer
                        ? 'rounded border border-[#9B7BD4]/45 bg-[#2A1E3F]/70 px-1 py-[0.5px] font-bold tracking-wider text-[#D8C4FF]'
                        : 'text-[#7B8580]'
                    }`}
                    title={isAgentPlayer ? 'LLM Agent 牌手' : 'GTO 规则陪练'}
                  >
                    {isAgentPlayer ? 'AI' : '陪练'}
                  </span>
                )}
                {agentErrored && (
                  <span
                    title={player.agentError ?? 'Agent 决策失败'}
                    data-testid={`agent-error-mark-${player.id}`}
                    className="shrink-0 rounded border border-[#EF4444]/55 bg-[#2A1215]/90 px-1 py-[0.5px] text-[9px] font-bold tracking-wider text-[#FCA5A5]"
                  >
                    出错
                  </span>
                )}
              </div>
            </div>

            <div className="mt-1 flex items-center justify-between gap-1.5">
              <span
                className={`font-mono-num text-xs font-bold ${
                  isFolded ? 'text-[#7C847F]' : 'text-[#E8CF96]'
                }`}
              >
                {player.chips.toLocaleString()}
              </span>

              {isFolded ? null : agentThinking ? (
                <span
                  data-testid={`agent-thinking-${player.id}`}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C4A6F0]"
                >
                  {player.currentBet > 0 && (
                    <span className="font-normal text-[#9AA5A0]">注 {player.currentBet}</span>
                  )}
                  <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#C4A6F0]" />
                  <span>思考中…</span>
                </span>
              ) : isTurn && secondsRemaining !== null ? (
                <span className="inline-flex items-center gap-1 font-mono-num text-[11px] font-semibold">
                  {player.currentBet > 0 && (
                    <span className="font-normal text-[#9AA5A0]">注 {player.currentBet}</span>
                  )}
                  <span
                    className={
                      secondsRemaining <= 5 ? 'text-[#F87171]' : 'text-[#E8CF96]'
                    }
                  >
                    {secondsRemaining}s
                  </span>
                </span>
              ) : isWinner && winAmount ? (
                <span className="font-mono-num text-[11px] font-semibold text-[#8CC9AA]">
                  +{winAmount}
                </span>
              ) : player.currentBet > 0 ? (
                <span className="inline-flex items-center gap-1 font-mono-num text-[11px] text-[#9AA5A0]">
                  <span className="md:hidden">
                    <ChipStackVisual2D amount={player.currentBet} maxLayers={4} />
                  </span>
                  <span>注 {player.currentBet}</span>
                </span>
              ) : player.lastActionLabel ? (
                <span className="text-[11px] text-[#9AA5A0] whitespace-nowrap">
                  {player.lastActionLabel}
                </span>
              ) : !player.connected && !player.isBot ? (
                <span className="text-[11px] text-[#E07A7A]">离线</span>
              ) : null}
            </div>
          </div>
        </div>

        {isTurn && hasTimedTurn && (
          <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className={`h-full transition-[width] duration-250 ease-linear ${
                secondsRemaining <= 5 ? 'bg-[#EF4444]' : 'bg-[#D4A853]'
              }`}
              style={{ width: `${turnPct}%` }}
            />
          </div>
        )}
      </div>

      {/* Opponent Floating Chat Bubble / Emote Pop emerging above avatar with bounce-in & random X jitter */}
      {chatBubble &&
        (isEmojiOnlyMessage(chatBubble.text) ? (
          <div
            key={chatBubble.id}
            role="status"
            data-testid={`chat-bubble-${player.id}`}
            data-bubble-offset-x={bubbleJitter?.offsetX ?? 0}
            style={bubbleStyle}
            className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 -translate-x-1/2 select-none text-[30px] leading-none tracking-tight drop-shadow-[0_6px_14px_rgba(0,0,0,0.82)] animate-emote-pop"
          >
            {chatBubble.text}
          </div>
        ) : (
          <div
            key={chatBubble.id}
            role="status"
            data-testid={`chat-bubble-${player.id}`}
            data-bubble-offset-x={bubbleJitter?.offsetX ?? 0}
            style={bubbleStyle}
            className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-max max-w-[200px] -translate-x-1/2 rounded-xl border border-white/[0.16] bg-[#0D1114]/94 backdrop-blur-md px-3 py-1.5 text-xs font-medium text-[#F5F2EB] shadow-[0_10px_28px_rgba(0,0,0,0.65)] animate-chat-bubble"
          >
            <span className="block break-words leading-snug text-center">{chatBubble.text}</span>
            <span
              aria-hidden="true"
              className="absolute -bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-b border-r border-white/[0.16] bg-[#0D1114]"
            />
          </div>
        ))}

      {/* Persistent Current-Street Action & Bet Pill (remains readable throughout the street) */}
      {persistentActionText && (
        <div
          data-testid={`seat-street-action-${player.id}`}
          className={`pointer-events-none inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-num text-[10.5px] font-semibold shadow-[0_3px_10px_rgba(0,0,0,0.5)] backdrop-blur-sm ${persistentActionTone}`}
        >
          <span>{persistentActionText}</span>
          {player.currentBet > 0 && !persistentActionText.includes(String(player.currentBet)) && (
            <span className="text-[#E8CF96]">· {player.currentBet.toLocaleString()}</span>
          )}
        </div>
      )}

      {/* Showdown / All-in / Manually Revealed Opponent Cards + Hand Category */}
      {player.holeCards && player.holeCards.length > 0 ? (
        <div className="flex flex-col items-center gap-1 animate-deal">
          <div className="flex items-center gap-1">
            {player.holeCards.map((card, idx) => (
              <PlayingCard
                key={`${card.suit}-${card.rank}-${idx}`}
                card={card}
                size="sm"
                dimmed={player.folded}
                highlighted={
                  !player.folded &&
                  highlightedCards.length > 0 &&
                  isCardInSet(card, highlightedCards)
                }
              />
            ))}
          </div>
          {player.folded ? (
            <span className="rounded bg-[#0A0D0F]/85 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[#8C9691]">
              弃牌亮牌
            </span>
          ) : player.handEvaluation?.categoryName ? (
            <span
              data-testid={`opponent-hand-cat-${player.id}`}
              className={`rounded bg-[#0A0D0F]/90 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${
                isWinner ? 'text-[#F3DFAC]' : 'text-[#A5B0AA]'
              }`}
            >
              {player.handEvaluation.categoryName}
            </span>
          ) : null}
        </div>
      ) : player.inHand && !player.folded && player.cardCount > 0 ? (
        <div className="md:hidden flex items-center gap-0.5" aria-hidden="true">
          <div className="h-6 w-4 rounded-[3px] border border-[#D4A853]/50 bg-[#12382A]" />
          <div className="h-6 w-4 rounded-[3px] border border-[#D4A853]/50 bg-[#12382A]" />
        </div>
      ) : null}
    </div>
  );
}
