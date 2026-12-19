import type {
  AchievementDatesMap,
  AchievementId,
  EquippedAchievementPref,
  PlayerAchievementStats,
} from './achievements';
import type { PlayerBehaviorStats } from './playerInsights';

export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';

export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14; // 11=J, 12=Q, 13=K, 14=A

export type JokerKind = 'little' | 'big';

export interface Card {
  suit: Suit;
  rank: Rank;
  joker?: JokerKind;
}

export type HandCategory =
  | 0 // High Card
  | 1 // One Pair
  | 2 // Two Pair
  | 3 // Three of a Kind
  | 4 // Straight
  | 5 // Flush
  | 6 // Full House
  | 7 // Four of a Kind
  | 8 // Straight Flush
  | 9; // Royal Flush

export interface HandEvaluation {
  category: HandCategory;
  categoryName: string;
  score: number;
  bestCards: Card[];
}

export type StreetPhase =
  | 'waiting'
  | 'preflop'
  | 'flop'
  | 'turn'
  | 'river'
  | 'showdown';

export type PlayerActionType = 'fold' | 'check' | 'call' | 'raise';

export interface PlayerAction {
  type: PlayerActionType;
  amount?: number; // Target total bet for the street when raising
}

export interface AvailableActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callAmount: number;
  canRaise: boolean;
  isOpeningBet: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export type BotEngine = 'gto' | 'agent';
export type RoomGameMode = 'cash' | 'tournament';
export type AgentStatus = 'idle' | 'thinking' | 'error';

export interface TablePlayer {
  id: string;
  name: string;
  avatar?: string;
  seatIndex: number;
  isBot: boolean;
  isAgent?: boolean;
  agentStatus?: AgentStatus;
  agentError?: string | null;
  connected: boolean;
  chips: number;
  holeCards: Card[];
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  revealed?: boolean;
  joinedAt?: number;
  currentBet: number;
  totalContributed: number;
  actedThisRound: boolean;
  lastActionLabel?: string;
  achievements?: AchievementId[];
  achievementDates?: AchievementDatesMap;
  equippedAchievement?: EquippedAchievementPref;
  winStreak?: number;
  level?: number;
}

export interface WinnerInfo {
  playerId: string;
  playerName: string;
  amount: number;
  handName: string;
  bestCards: Card[];
  netChange: number;
}

export interface SidePotInfo {
  amount: number;
  eligiblePlayerIds: string[];
  isMain: boolean;
}

export interface PotTimelinePoint {
  step: number;
  street: StreetPhase;
  actorId: string;
  actorName: string;
  actionType: string;
  actionLabel: string;
  amountAdded: number;
  potAfter: number;
  timestamp: number;
}

export interface HandReplayAction {
  street: StreetPhase;
  playerId: string;
  playerName: string;
  actionType?: string;
  actionLabel: string;
  amountAdded: number;
  potAfter: number;
  timestamp: number;
}

export interface HandReplayPlayerSnapshot {
  id: string;
  name: string;
  avatar?: string;
  seatIndex: number;
  chipsAfter: number;
  netChange: number;
  squidNetChange?: number;
  folded: boolean;
  allIn: boolean;
  revealed: boolean;
  holeCards: Card[] | null;
}

export type SquidGameMode = 'progressive' | 'classic' | 'standup';
export type SquidMultiplierRule = 'flat' | 'linear' | 'double';
export type SquidCountPreset = 'n_plus_1' | 'n_plus_3' | 'double_n' | 'custom';
export type SquidSplitPotRule = 'main_winner' | 'all_winners' | 'none';

export interface SquidGameConfig {
  enabled: boolean;
  mode: SquidGameMode;
  bountyPerSquid: number;
  squidCountPreset: SquidCountPreset;
  customSquidCount: number;
  multiplierRule: SquidMultiplierRule;
  maxMultiplier: number;
  endOnSingleZero: boolean;
  autoRestartRound: boolean;
  splitPotRule: SquidSplitPotRule;
  allowMultiplePerPlayer: boolean;
  sevenTwoBonus: number;
}

export interface SquidPlayerPayoutDetail {
  playerId: string;
  playerName: string;
  squids: number;
  weightedUnits: number;
  netChange: number;
  isLoser: boolean;
  cappedByStack?: boolean;
}

export interface SquidTransferItem {
  fromPlayerId: string;
  fromPlayerName: string;
  toPlayerId: string;
  toPlayerName: string;
  kind: 'squid' | 'seven_two' | 'leave_forfeit';
  rawAmount: number;
  cappedAmount: number;
  roundingDelta: number;
  finalAmount: number;
  receiverSquids: number;
  receiverWeightedUnits: number;
}

export interface SquidSettlementRecord {
  roundNumber: number;
  handNumber: number;
  timestamp: number;
  configVersion: number;
  triggerReason: 'single_zero' | 'pool_exhausted' | 'manual_settle' | 'player_leave';
  bountyPerSquid: number;
  mode: SquidGameMode;
  multiplierRule: SquidMultiplierRule;
  totalTransferred: number;
  loserIds: string[];
  details: SquidPlayerPayoutDetail[];
  transfers: SquidTransferItem[];
  zeroSumVerified: boolean;
}

export interface SquidSevenTwoAward {
  handNumber: number;
  playerId: string;
  playerName: string;
  totalBonus: number;
}

export interface SquidBubbleContext {
  isBubble: boolean;
  zeroSquidCount: number;
  remainingSquids: number;
  bountyPerSquid: number;
  expectedSquidEvChips: number;
}

export interface SquidGameState {
  config: SquidGameConfig;
  configVersion: number;
  handConfigSnapshot: SquidGameConfig | null;
  pendingConfig: SquidGameConfig | null;
  pendingResetRound: boolean;
  roundNumber: number;
  totalSquidsInRound: number;
  remainingSquids: number;
  playerSquids: Record<string, number>;
  activeParticipantIds: string[];
  /** Participant count when the current round opened (or was re-rostered before any award).
   * The single-zero settlement trigger keys off this so a round started 3-handed keeps
   * settling on single-zero even after mid-round attrition drops it to 2 players. */
  roundStartParticipantCount: number;
  lastAwardedPlayerIds: string[];
  lastAwardedHandNumber: number;
  lastProcessedHandNumber: number;
  settledRoundNumbers: number[];
  lastSevenTwoWinner: SquidSevenTwoAward | null;
  lastSettlement: SquidSettlementRecord | null;
  settlementHistory: SquidSettlementRecord[];
}

export interface HandReplayRecord {
  handNumber: number;
  timestamp: number;
  smallBlind: number;
  bigBlind: number;
  pot: number;
  dealerSeatIndex?: number;
  smallBlindSeatIndex?: number | null;
  bigBlindSeatIndex?: number | null;
  communityCards: Card[];
  winners: WinnerInfo[];
  players: HandReplayPlayerSnapshot[];
  actions: HandReplayAction[];
  potTimeline: PotTimelinePoint[];
  squidAwardedPlayerIds?: string[];
  squidSettlement?: SquidSettlementRecord | null;
  squidBubbleContext?: SquidBubbleContext | null;
}

export type DecisionVerdict = 'optimal' | 'acceptable' | 'inaccuracy' | 'mistake';

export interface HandReviewDecisionEvidence {
  potBefore: number;
  toCall: number;
  potOddsPct: number;
  mdfPct: number;
  estimatedEquityPct: number | null;
  preflopMix: { raise: number; call: number; fold: number } | null;
  betToPotPct: number | null;
  spr: number;
  facingRaises?: number;
  facingBetBB?: number;
  effectiveStackBB?: number;
  isHeadsUp?: boolean;
  heroIsPfa?: boolean;
  drawLabel?: string | null;
}

export interface HandReviewHeroDecision {
  step: number;
  street: StreetPhase;
  actualActionType: string;
  actualActionLabel: string;
  recommendedAction: 'raise' | 'call' | 'check' | 'fold';
  recommendedLabel: string;
  verdict: DecisionVerdict;
  verdictLabel: string;
  evidence: HandReviewDecisionEvidence;
  analysis: string;
  suggestion: string;
}

export interface HandReviewStreetSection {
  street: 'preflop' | 'flop' | 'turn' | 'river';
  streetLabel: string;
  boardCards: Card[];
  boardSummary: string;
  potStart: number;
  potEnd: number;
  events: Array<{
    step: number;
    actorId: string;
    actorName: string;
    actorPosition?: string;
    isHero: boolean;
    actionType: string;
    actionLabel: string;
    amountAdded: number;
    potAfter: number;
    betToPotPct: number | null;
  }>;
  heroDecisions: HandReviewHeroDecision[];
}

export interface HandReviewTeachingPoint {
  topic: string;
  principle: string;
  formulaOrRule: string;
  nextHandDrill: string;
}

export interface HandReviewSessionOpponentRead {
  playerId: string;
  playerName: string;
  handsObserved: number;
  archetypeLabel: string;
  vpipPct: number;
  pfrPct: number;
  foldToBetPct: number;
  aggressionFactor: number;
  exploitativeAdvice: string;
}

export interface HandReviewHeroTableImage {
  handsObserved: number;
  archetype: string;
  archetypeLabel: string;
  confidencePct: number;
  botCounterSummary: string;
  antiExploitTip: string;
}

export interface HandReviewSessionContext {
  heroTableImage: HandReviewHeroTableImage | null;
  opponentReads: HandReviewSessionOpponentRead[];
  exploitativeNotes: string[];
}

export interface HandReviewReport {
  handNumber: number;
  timestamp: number;
  outcome: 'win' | 'loss' | 'split';
  wonByFold: boolean;
  netChips: number;
  netBB: number;
  pot: number;
  smallBlind: number;
  bigBlind: number;
  heroId: string;
  heroName: string;
  heroPosition: string;
  heroHoleCards: Card[] | null;
  canonicalHand: string | null;
  heroFinalHandName: string | null;
  communityCards: Card[];
  showdownOpponents: Array<{
    id: string;
    name: string;
    position?: string;
    holeCards: Card[];
    handName: string;
    netChange: number;
    isWinner: boolean;
  }>;
  participants?: Array<{
    id: string;
    name: string;
    position: string;
    isHero: boolean;
    folded: boolean;
    netChange: number;
  }>;
  headline: string;
  overallSummary: string;
  streets: HandReviewStreetSection[];
  strengthsFound: string[];
  lessonsLearned: string[];
  teaching: HandReviewTeachingPoint;
  sessionProfileContext?: HandReviewSessionContext;
}

export interface PlayerMatchStats {
  playerId: string;
  playerName: string;
  handsPlayed: number;
  vpipHands: number;
  handsWon: number;
  showdownReached: number;
  showdownWon: number;
  sessionNetChips: number;
}

export interface RoomAnalyticsView {
  currentPotTimeline: PotTimelinePoint[];
  handHistory: HandReplayRecord[];
  playerStats: Record<string, PlayerMatchStats>;
}

export type BlindRoleTarget = 'dealer' | 'sb' | 'bb';

export interface ManualBlindTarget {
  role: BlindRoleTarget;
  seatIndex: number;
}

export interface BlindPair {
  smallBlind: number;
  bigBlind: number;
}

export interface NextBlindPreview {
  dealerSeatIndex: number | null;
  smallBlindSeatIndex: number | null;
  bigBlindSeatIndex: number | null;
}

export type CoachActionType =
  | 'fold'
  | 'check'
  | 'call'
  | 'bet'
  | 'raise'
  | 'all_in';

export interface GtoCoachSizing {
  minRaiseTo: number;
  maxRaiseTo: number;
  suggestedTo?: number;
}

export interface GtoCoachOption {
  action: CoachActionType;
  label: string;
  /** Exact preflop GTO mixed-strategy frequency; null when postflop only gives a recommended action. */
  frequencyPct: number | null;
  recommended: boolean;
  sizingTo?: number;
}

export interface GtoCoachAdvice {
  street: 'preflop' | 'flop' | 'turn' | 'river';
  position: string;
  canonicalHand: string;
  recommendedAction: CoachActionType;
  recommendedLabel: string;
  options: GtoCoachOption[];
  effectiveStackBB: number;
  potOddsPct: number;
  equityPct: number | null;
  rationale: string;
  sizing?: GtoCoachSizing | null;
}

export type AgentCoachStatus = 'idle' | 'thinking' | 'done' | 'error';
export type AgentCoachTrigger = 'turn' | 'manual' | 'retry';

export interface AgentCoachSuggestion {
  action: CoachActionType;
  label: string;
  amount?: number;
}

export interface AgentCoachView {
  requestId: string;
  status: AgentCoachStatus;
  trigger: AgentCoachTrigger;
  handNumber: number;
  street: StreetPhase;
  turnKey: string;
  startedAt: number;
  endedAt?: number;
  /** Non-thinking assistant text: the concise decision analysis shown to the player. */
  text: string;
  suggestion: AgentCoachSuggestion | null;
  error?: string | null;
}

export interface TableState {
  roomId: string;
  hostId: string | null;
  botEngine?: BotEngine;
  coachMode?: boolean;
  agentCoachMode?: boolean;
  gameMode?: RoomGameMode;
  tournamentLevel?: number;
  tournamentLevelStartedAt?: number | null;
  tournamentLevelEndsAt?: number | null;
  tournamentBaseDurationSec?: number;
  phase: StreetPhase;
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
  allowRebuy: boolean;
  botAutoReveal?: boolean;
  dealerSeatIndex: number;
  smallBlindSeatIndex: number | null;
  bigBlindSeatIndex: number | null;
  manualBlindTarget: ManualBlindTarget | null;
  pendingBlinds: BlindPair | null;
  currentTurnPlayerId: string | null;
  turnTimeoutSec: number;
  turnDeadline: number | null;
  allInRunout: boolean;
  nextHandAt: number | null;
  autoNextHandEnabled: boolean;
  pot: number;
  deadContributions?: number[];
  currentBet: number;
  lastFullBet: number;
  minRaise: number;
  raiseLockedPlayerIds: string[];
  communityCards: Card[];
  deck: Card[];
  players: TablePlayer[];
  winners: WinnerInfo[];
  mainPotWinnerIds?: string[];
  actionLog: string[];
  currentPotTimeline: PotTimelinePoint[];
  currentHandActions: HandReplayAction[];
  handHistory: HandReplayRecord[];
  playerStats: Record<string, PlayerMatchStats>;
  currentHandVpipIds: string[];
  currentHandRecorded: boolean;
  squidGame: SquidGameState;
}

export interface ClientPlayerView {
  id: string;
  name: string;
  avatar?: string;
  seatIndex: number;
  isBot: boolean;
  isAgent?: boolean;
  agentStatus?: AgentStatus;
  agentError?: string | null;
  connected: boolean;
  chips: number;
  holeCards: Card[] | null; // null if hidden from viewer
  cardCount: number;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  revealed?: boolean;
  joinedAt?: number;
  currentBet: number;
  totalContributed: number;
  lastActionLabel?: string;
  handEvaluation?: HandEvaluation | null;
  achievements?: AchievementId[];
  achievementDates?: AchievementDatesMap;
  equippedAchievement?: EquippedAchievementPref;
  winStreak?: number;
  level?: number;
  squids?: number;
  squidWeightedUnits?: number;
}

export interface ClientTableView {
  roomId: string;
  hostId: string | null;
  botEngine?: BotEngine;
  coachMode?: boolean;
  agentCoachMode?: boolean;
  gameMode?: RoomGameMode;
  agentDebugEnabled?: boolean;
  tournamentLevel?: number;
  tournamentLevelStartedAt?: number | null;
  tournamentLevelEndsAt?: number | null;
  tournamentBaseDurationSec?: number;
  phase: StreetPhase;
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
  allowRebuy: boolean;
  botAutoReveal?: boolean;
  dealerSeatIndex: number;
  smallBlindSeatIndex: number | null;
  bigBlindSeatIndex: number | null;
  manualBlindTarget: ManualBlindTarget | null;
  pendingBlinds: BlindPair | null;
  previewNextBlinds: NextBlindPreview;
  currentTurnPlayerId: string | null;
  turnTimeoutSec: number;
  turnDeadline: number | null;
  allInRunout: boolean;
  nextHandAt: number | null;
  autoNextHandEnabled: boolean;
  canRevealMyCards: boolean;
  pot: number;
  sidePots?: SidePotInfo[];
  currentBet: number;
  minRaise: number;
  communityCards: Card[];
  players: ClientPlayerView[];
  winners: WinnerInfo[];
  actionLog: string[];
  analytics: RoomAnalyticsView;
  myAvailableActions: AvailableActions | null;
  myHandEvaluation: HandEvaluation | null;
  myGtoCoach: GtoCoachAdvice | null;
  myAgentCoach: AgentCoachView | null;
  squidGame: SquidGameState;
}

export interface LeaderboardEntry {
  playerName: string;
  avatar?: string;
  level?: number;
  points: number;
  netChips: number;
  handsPlayed: number;
  handsWon: number;
  bestHandName: string;
  bestHandScore: number;
  updatedAt: number;
  achievements?: AchievementId[];
  achievementDates?: AchievementDatesMap;
  equippedAchievement?: EquippedAchievementPref;
  currentWinStreak?: number;
  maxWinStreak?: number;
  stats?: PlayerAchievementStats;
  behaviorStats?: PlayerBehaviorStats;
}

export interface RoomSummary {
  roomId: string;
  tableName: string;
  playerCount: number;
  botEngine?: BotEngine;
  coachMode?: boolean;
  agentCoachMode?: boolean;
  gameMode?: RoomGameMode;
  tournamentLevel?: number;
  phase: StreetPhase;
  smallBlind: number;
  bigBlind: number;
  startingChips: number;
  turnTimeoutSec: number;
  allowRebuy: boolean;
  botAutoReveal?: boolean;
  createdAt: number;
  squidEnabled?: boolean;
  squidMode?: SquidGameMode;
  squidBounty?: number;
  squidMultiplierRule?: SquidMultiplierRule;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  playerId: string;
  playerName: string;
  text: string;
  createdAt: number;
  isBot?: boolean;
}

export interface BotChatStatus {
  enabled: boolean;
  configured: boolean;
  source: 'room' | 'server' | 'none';
}

export interface PlayerNudgeEvent {
  fromPlayerId: string;
  fromPlayerName: string;
  targetPlayerId: string;
  targetPlayerName: string;
  message: string;
  createdAt: number;
}

// Agent decision traces (debug mode)
export type AgentTrigger =
  | 'turn'
  | 'manual'
  | 'mention'
  | 'nudge'
  | 'showdown'
  | 'retry';

export type AgentTraceEventKind =
  | 'prompt'
  | 'thinking'
  | 'text'
  | 'tool_call'
  | 'tool_result'
  | 'action'
  | 'error'
  | 'usage';

export interface AgentTraceEvent {
  kind: AgentTraceEventKind;
  at: number;
  data: unknown;
}

export interface AgentTraceUsage {
  input: number;
  output: number;
  cacheRead: number;
  costUsd: number;
}

export interface AgentDecisionTrace {
  id: string;
  roomId: string;
  botId: string;
  botName: string;
  /** 'playerCoach' = player-side soul agent (灵魂搭档); omitted = table Agent bot. */
  kind?: 'agent' | 'playerCoach';
  trigger: AgentTrigger;
  handNumber: number;
  street: StreetPhase;
  startedAt: number;
  endedAt?: number;
  systemPrompt: string;
  llmContext: unknown[];
  observation: string;
  holeCards?: string;
  events: AgentTraceEvent[];
  finalAction?: PlayerAction;
  /** Last non-empty assistant reply text (shown prominently in debug drawer). */
  finalText?: string;
  /** Human-readable final suggestion label for player-coach traces. */
  finalLabel?: string;
  error?: string;
  usage?: AgentTraceUsage;
}

// WebSocket protocol messages
export type ClientWsMessage =
    | {
        type: 'join_room';
        roomId: string;
        playerId: string;
        playerName: string;
        seatSecret?: string;
        authToken?: string;
        avatar?: string;
        achievements?: AchievementId[];
        achievementDates?: AchievementDatesMap;
        equippedAchievement?: EquippedAchievementPref;
      }
  | {
      type: 'update_profile';
      playerName?: string;
      avatar?: string;
      equippedAchievement?: EquippedAchievementPref;
    }
  | {
      type: 'create_room';
      tableName?: string;
      roomId?: string;
      smallBlind?: number;
      bigBlind?: number;
      startingChips?: number;
      turnTimeoutSec?: number;
      allowRebuy?: boolean;
      botAutoReveal?: boolean;
      botEngine?: BotEngine;
      coachMode?: boolean;
      agentCoachMode?: boolean;
      gameMode?: RoomGameMode;
      tournamentBaseMinutes?: number;
      squidConfig?: Partial<SquidGameConfig>;
    }
  | { type: 'delete_room'; roomId: string }
  | { type: 'leave_room' }
  | { type: 'start_hand' }
  | { type: 'player_action'; action: PlayerAction }
  | { type: 'reveal_cards' }
  | { type: 'nudge_player'; targetPlayerId: string }
  | { type: 'toggle_auto_next'; enabled: boolean }
  | { type: 'toggle_bot_auto_reveal'; enabled: boolean }
  | { type: 'toggle_coach_mode'; enabled: boolean }
  | { type: 'toggle_agent_coach_mode'; enabled: boolean }
  | { type: 'agent_coach_request' }
  | { type: 'add_bot' }
  | { type: 'fill_bots'; targetCount?: number }
  | { type: 'remove_bot'; botId: string }
  | { type: 'rebuy' }
  | {
      type: 'update_blind_settings';
      smallBlind?: number;
      bigBlind?: number;
      manualBlindTarget?: ManualBlindTarget | null;
    }
  | {
      type: 'update_squid_settings';
      config: Partial<SquidGameConfig>;
      resetCurrentRound?: boolean;
    }
  | { type: 'send_chat'; text: string }
  | { type: 'agent_retry'; botId: string }
  | { type: 'agent_debug_subscribe'; enabled: boolean }
  | { type: 'ping' };

export type ServerWsMessage =
  | { type: 'table_state'; state: ClientTableView }
  | { type: 'leaderboard_update'; entries: LeaderboardEntry[] }
  | { type: 'rooms_update'; rooms: RoomSummary[] }
  | { type: 'room_deleted'; roomId: string; reason: string }
  | { type: 'chat_history'; roomId: string; messages: ChatMessage[] }
  | { type: 'chat_message'; message: ChatMessage }
  | { type: 'bot_chat_status'; roomId: string; status: BotChatStatus }
  | { type: 'player_nudged'; nudge: PlayerNudgeEvent }
  | { type: 'achievement_unlocked'; achievementIds: AchievementId[] }
  | {
      type: 'agent_debug_snapshot';
      roomId: string;
      enabled: boolean;
      traces: AgentDecisionTrace[];
    }
  | {
      type: 'agent_debug_event';
      roomId: string;
      traceId: string;
      botId: string;
      event: AgentTraceEvent;
    }
  | {
      type: 'agent_debug_trace_done';
      roomId: string;
      trace: AgentDecisionTrace;
    }
  | {
      type: 'agent_coach_update';
      roomId: string;
      playerId: string;
      coach: AgentCoachView | null;
    }
  | {
      type: 'agent_coach_text';
      roomId: string;
      playerId: string;
      requestId: string;
      delta: string;
    }
  | { type: 'error'; message: string }
  | { type: 'pong' };

