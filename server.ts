import "dotenv/config";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocket, WebSocketServer } from "ws";
import { EmailAuthStore } from "./server/authStore";
import {
  describeAgentBotHealth,
  isAgentDebugEnabled,
  validateAgentBotStartup,
} from "./server/agentPlayer/agentConfig";
import { AgentDebugStore } from "./server/agentPlayer/agentDebugStore";
import { AgentManager } from "./server/agentPlayer/agentManager";
import {
  formatHoleCardsKey,
  getPositionInfo,
} from "./server/agentPlayer/agentPrompt";
import { PlayerCoachManager } from "./server/playerCoach/playerCoachManager";
import {
  normalizeAgentTurnDeadline,
  shouldTurnWatchdogAct,
} from "./server/agentPlayer/agentTurn";
import { chooseBotAction } from "./server/botAi";
import { computeGtoCoachAdvice } from "./server/coachAdvice";
import { chooseBotActionWithAiEnhancement } from "./server/botAiAdvisor";
import {
  buildBotChatMessages,
  requestDeepSeekReply,
  selectRespondingBot,
  type BotChatTrigger,
} from "./server/botChat";
import { getSharedDatabase } from "./server/db";
import { sharedGtoSpotCache } from "./server/gtoSolver";
import {
  persistCompletedHandRecord,
  resolveCompletedHandRecord,
} from "./server/handPersistence";
import { generateHandReview } from "./server/handReview";
import { registerAuthRoutes } from "./server/http/authRoutes";
import { registerGtoAndPersonaRoutes } from "./server/http/gtoRoutes";
import { LeaderboardStore, type LeaderboardMode } from "./server/leaderboard";
import { SessionOpponentProfiler } from "./server/opponentProfiler";
import { SlidingWindowRateLimiter } from "./server/rateLimiter";
import { authorizeRoomDeletion, secretsMatch } from "./server/roomAuth";
import { buildSessionReviewSummary } from "./src/shared/sessionReview";
import {
  createInitialSquidState,
  updateTableSquidConfig,
} from "./src/shared/squidGame";
import {
  DEFAULT_TOURNAMENT_BASE_MINUTES,
  MAX_TOURNAMENT_BASE_MINUTES,
  MIN_TOURNAMENT_BASE_MINUTES,
  TOURNAMENT_INITIAL_BIG_BLIND,
  TOURNAMENT_INITIAL_SMALL_BLIND,
  TOURNAMENT_STARTING_CHIPS,
} from "./src/shared/tournament";
import {
  addPlayerToTable,
  advanceAllInRunoutStep,
  advanceTournamentLevel,
  applyPlayerAction,
  AUTO_NEXT_HAND_DELAY_MS,
  canStartHand,
  createTableState,
  DEFAULT_BIG_BLIND,
  DEFAULT_SMALL_BLIND,
  STARTING_CHIPS,
  rebuyPlayerChips,
  rebindPlayerIdInTable,
  removePlayerFromTable,
  resolveNextHandSeats,
  resolveNextHandStarter,
  revealAllBotCardsInShowdown,
  revealPlayerCards,
  sanitizeTableForPlayer,
  startNewHand,
  updateTableBlindSettings,
} from "./src/shared/pokerEngine";
import { evaluateBestHand } from "./src/shared/handEvaluator";
import { sanitizeAvatar } from "./src/shared/avatarUtils";
import {
  appendChatHistory,
  MAX_CHAT_HISTORY,
  NUDGE_PHRASES,
  sanitizeChatText,
} from "./src/shared/chatUtils";
import {
  applyHandToAchievementStats,
  mergeAchievementDates,
  sanitizeAchievementDates,
  sanitizeAchievementIds,
  sanitizeEquippedAchievement,
  type AchievementDatesMap,
  type AchievementId,
  type PlayerAchievementStats,
} from "./src/shared/achievements";
import {
  buildBotInitialStats,
  computePlayerLevel,
  getBotClubPreset,
} from "./src/shared/playerProfile";
import {
  createEmptyPatternCounts,
  extractHandBehaviorDeltas,
  sanitizeBehaviorStats,
  type PlayerBehaviorStats,
  type SessionPatternTag,
} from "./src/shared/playerInsights";
import type {
  BotChatStatus,
  BotEngine,
  ChatMessage,
  ClientWsMessage,
  HandCategory,
  PlayerAction,
  PlayerNudgeEvent,
  RoomGameMode,
  RoomSummary,
  ServerWsMessage,
  SquidGameConfig,
  TablePlayer,
  TableState,
} from "./src/shared/types";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const TRUST_PROXY =
  process.env.TRUST_PROXY === "1" ||
  process.env.TRUST_PROXY?.toLowerCase() === "true";
const RAW_CORS_ORIGIN = (process.env.CORS_ORIGIN ?? "*").trim();
const ALLOWED_CORS_ORIGINS =
  RAW_CORS_ORIGIN === "*"
    ? null
    : new Set(
        RAW_CORS_ORIGIN.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );

const MAX_CUSTOM_ROOMS = 60;
const EMPTY_ROOM_IDLE_TTL_MS = 30 * 60 * 1000;
const AFK_MAX_CONSECUTIVE_TIMEOUTS = 3;
const SERVER_STARTED_AT = Date.now();

const BOT_NAMES = [
  "陈默",
  "林澈",
  "周屿",
  "苏砚",
  "陆沉",
  "沈舟",
  "顾言",
  "许嘉",
];

interface DepartedHandContributor {
  playerId: string;
  playerName: string;
  uid: string | null;
  totalContributed: number;
  handNumber: number;
}

interface RoomContext {
  tableName: string;
  createdAt: number;
  lastActivityAt: number;
  isDefault: boolean;
  creatorId: string | null;
  creatorSecret: string | null;
  creatorUid: string | null;
  state: TableState;
  chatHistory: ChatMessage[];
  seatSecrets: Map<string, string>;
  playerUids: Map<string, string>;
  departedChips: Map<string, number>;
  departedContributors: DepartedHandContributor[];
  consecutiveTimeouts: Map<string, number>;
  botStats: Map<
    string,
    {
      stats: PlayerAchievementStats;
      achievements: AchievementId[];
      achievementDates: AchievementDatesMap;
    }
  >;
  botTimer: NodeJS.Timeout | null;
  allInTimer: NodeJS.Timeout | null;
  autoNextTimer: NodeJS.Timeout | null;
  tournamentTimer: NodeJS.Timeout | null;
  botChatTimer: NodeJS.Timeout | null;
  botChatEnabled: boolean;
  deepseekApiKey: string | null;
  lastBotChatAt: number;
  lastBotChatSpeakerId: string | null;
  botChatInFlight: boolean;
  handRecordedForHandNumber: number;
  opponentProfiler: SessionOpponentProfiler;
  agentManager: AgentManager | null;
  agentDebugSubscribers: Set<WebSocket>;
  agentDebugStore: AgentDebugStore | null;
  playerCoachManager: PlayerCoachManager | null;
}

interface ClientSession {
  ws: WebSocket;
  isAlive: boolean;
  roomId: string | null;
  playerId: string | null;
  verifiedUid: string | null;
  lastChatAt: number;
  nudgeCooldowns: Map<string, number>;
}

const runtimeMetrics = {
  handsCompleted: 0,
  wsMessagesHandled: 0,
  rateLimitRejections: 0,
  botDecisionsCount: 0,
  botDecisionTotalMs: 0,
};

const sharedDb = getSharedDatabase();
const leaderboard = new LeaderboardStore({ database: sharedDb });
const authStore = new EmailAuthStore({ database: sharedDb });

const otpSendLimiter = new SlidingWindowRateLimiter({
  maxRequests: 6,
  windowMs: 10 * 60 * 1000,
});
const otpVerifyLimiter = new SlidingWindowRateLimiter({
  maxRequests: 15,
  windowMs: 10 * 60 * 1000,
});
const roomCreateLimiter = new SlidingWindowRateLimiter({
  maxRequests: 10,
  windowMs: 10 * 60 * 1000,
});
const gtoEvalLimiter = new SlidingWindowRateLimiter({
  maxRequests: 30,
  windowMs: 60 * 1000,
});
const personaAiLimiter = new SlidingWindowRateLimiter({
  maxRequests: 12,
  windowMs: 60 * 1000,
});
const wsMessageLimiter = new SlidingWindowRateLimiter({
  maxRequests: 45,
  windowMs: 10 * 1000,
});

const rooms = new Map<string, RoomContext>();
const sessions = new Map<WebSocket, ClientSession>();
const disconnectTimers = new Map<string, NodeJS.Timeout>();

function getClientIp(req: express.Request): string {
  if (TRUST_PROXY) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return xff.split(",")[0].trim().slice(0, 64);
    }
  }
  return (req.socket?.remoteAddress ?? req.ip ?? "unknown").slice(0, 64);
}

function resolveDistDir(): string {
  // Only treat __dirname as the built dist directory when running from a compiled
  // bundle alongside Vite's built assets/ folder (not the repo root's source index.html).
  if (
    fs.existsSync(path.resolve(__dirname, "index.html")) &&
    fs.existsSync(path.resolve(__dirname, "assets"))
  ) {
    return __dirname;
  }
  return path.resolve(process.cwd(), "dist");
}

function normalizeRoomId(raw?: string): string {
  const cleaned = (raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  return cleaned.slice(0, 12);
}

function cryptoRng(): number {
  return crypto.randomInt(0, 0x100000000) / 0x100000000;
}

function generateRoomId(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return rooms.has(code) ? generateRoomId() : code;
}

function autoRebuyBustedBots(state: TableState): boolean {
  let rebought = false;
  for (const p of state.players) {
    if (p.isBot && p.chips < state.bigBlind) {
      if (rebuyPlayerChips(state, p.id)) {
        rebought = true;
      }
    }
  }
  return rebought;
}

function ensureDefaultClubRoom(): RoomContext {
  let ctx = rooms.get("CLUB01");
  if (!ctx) {
    const now = Date.now();
    const hasServerKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
    ctx = {
      tableName: "俱乐部大厅桌",
      createdAt: now,
      lastActivityAt: now,
      isDefault: true,
      creatorId: null,
      creatorSecret: null,
      creatorUid: null,
      state: createTableState(
        "CLUB01",
        DEFAULT_SMALL_BLIND,
        DEFAULT_BIG_BLIND,
        STARTING_CHIPS,
      ),
      chatHistory: [],
      seatSecrets: new Map(),
      playerUids: new Map(),
      departedChips: new Map(),
      departedContributors: [],
      consecutiveTimeouts: new Map(),
      botStats: new Map(),
      botTimer: null,
      allInTimer: null,
      autoNextTimer: null,
      tournamentTimer: null,
      botChatTimer: null,
      botChatEnabled: hasServerKey,
      deepseekApiKey: null,
      lastBotChatAt: 0,
      lastBotChatSpeakerId: null,
      botChatInFlight: false,
      handRecordedForHandNumber: 0,
      opponentProfiler: new SessionOpponentProfiler(),
      agentManager: null,
      agentDebugSubscribers: new Set(),
      agentDebugStore: null,
      playerCoachManager: null,
    };
    ctx.state.botEngine = "gto";
    const savedSettlements = sharedDb.getRoomSquidSettlements("CLUB01", 20);
    if (savedSettlements.length > 0 && ctx.state.squidGame) {
      ctx.state.squidGame.settlementHistory = savedSettlements;
      ctx.state.squidGame.lastSettlement = savedSettlements[0];
    }
    rooms.set("CLUB01", ctx);
  }
  return ctx;
}

ensureDefaultClubRoom();

function createCustomRoom(params: {
  roomId?: string;
  tableName?: string;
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
  creatorId?: string | null;
  creatorSecret?: string | null;
  creatorUid?: string | null;
}): { ok: true; ctx: RoomContext } | { ok: false; error: string } {
  const id = normalizeRoomId(params.roomId) || generateRoomId();
  const existing = rooms.get(id);
  if (existing) {
    existing.lastActivityAt = Date.now();
    return { ok: true, ctx: existing };
  }

  if (rooms.size >= MAX_CUSTOM_ROOMS + 1) {
    let oldestEmptyId: string | null = null;
    let oldestTs = Infinity;
    for (const [rid, rctx] of rooms.entries()) {
      if (rctx.isDefault || rid === "CLUB01") continue;
      const hasHuman = rctx.state.players.some((p) => !p.isBot && p.connected);
      if (!hasHuman && rctx.lastActivityAt < oldestTs) {
        oldestTs = rctx.lastActivityAt;
        oldestEmptyId = rid;
      }
    }
    if (oldestEmptyId) {
      deleteRoomById(oldestEmptyId);
    } else {
      return { ok: false, error: "当前在线牌桌数量已达上限，请稍后再试" };
    }
  }

  const gameMode: RoomGameMode =
    params.gameMode === "tournament" ? "tournament" : "cash";
  const isTournament = gameMode === "tournament";
  const sb = isTournament
    ? TOURNAMENT_INITIAL_SMALL_BLIND
    : Math.max(
        1,
        Math.min(
          5000,
          Math.floor(Number(params.smallBlind) || DEFAULT_SMALL_BLIND),
        ),
      );
  const rawBb = Math.floor(Number(params.bigBlind) || sb * 2);
  const bb = isTournament
    ? TOURNAMENT_INITIAL_BIG_BLIND
    : Math.max(sb + 1, Math.min(10000, rawBb));
  const startingChips = isTournament
    ? TOURNAMENT_STARTING_CHIPS
    : Math.max(
        bb * 10,
        Math.min(
          200_000,
          Math.floor(Number(params.startingChips) || STARTING_CHIPS),
        ),
      );
  const allowRebuy = isTournament ? false : params.allowRebuy !== false;
  const rawBaseMinutes = Math.floor(Number(params.tournamentBaseMinutes));
  const tournamentBaseMinutes = Number.isFinite(rawBaseMinutes)
    ? Math.max(
        MIN_TOURNAMENT_BASE_MINUTES,
        Math.min(MAX_TOURNAMENT_BASE_MINUTES, rawBaseMinutes),
      )
    : DEFAULT_TOURNAMENT_BASE_MINUTES;
  const tournamentBaseDurationSec = tournamentBaseMinutes * 60;
  const cleanName =
    (params.tableName ?? "").trim().slice(0, 24) || `牌桌 ${id}`;
  const hasServerKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  const cleanCreatorId = params.creatorId?.trim().slice(0, 48) || null;
  const cleanCreatorSecret = params.creatorSecret?.trim().slice(0, 64) || null;
  const cleanCreatorUid = params.creatorUid?.trim().slice(0, 64) || null;
  const botEngine: BotEngine = params.botEngine === "agent" ? "agent" : "gto";
  const now = Date.now();

  const ctx: RoomContext = {
    tableName: cleanName,
    createdAt: now,
    lastActivityAt: now,
    isDefault: id === "CLUB01",
    creatorId: cleanCreatorId && cleanCreatorSecret ? cleanCreatorId : null,
    creatorSecret:
      cleanCreatorId && cleanCreatorSecret ? cleanCreatorSecret : null,
    creatorUid: cleanCreatorUid,
    state: createTableState(
      id,
      sb,
      bb,
      startingChips,
      typeof params.turnTimeoutSec === "number"
        ? params.turnTimeoutSec
        : undefined,
      allowRebuy,
      Boolean(params.botAutoReveal),
      gameMode,
      {
        squidConfig: params.squidConfig,
        tournamentBaseDurationSec,
        coachMode: Boolean(params.coachMode),
        agentCoachMode: Boolean(params.agentCoachMode),
      },
    ),
    chatHistory: [],
    seatSecrets: new Map(),
    playerUids: new Map(),
    departedChips: new Map(),
    departedContributors: [],
    consecutiveTimeouts: new Map(),
    botStats: new Map(),
    botTimer: null,
    allInTimer: null,
    autoNextTimer: null,
    tournamentTimer: null,
    botChatTimer: null,
    botChatEnabled: hasServerKey,
    deepseekApiKey: null,
    lastBotChatAt: 0,
    lastBotChatSpeakerId: null,
    botChatInFlight: false,
    handRecordedForHandNumber: 0,
    opponentProfiler: new SessionOpponentProfiler(),
    agentManager: null,
    agentDebugSubscribers: new Set(),
    agentDebugStore: null,
    playerCoachManager: null,
  };
  ctx.state.botEngine = botEngine;
  rooms.set(id, ctx);
  if (botEngine === "agent") {
    ctx.agentManager = createAgentManagerForContext(ctx);
  }
  if (params.agentCoachMode) {
    ensurePlayerCoachManager(ctx);
  }
  return { ok: true, ctx };
}

function ensureRoomAgentDebugStore(ctx: RoomContext): AgentDebugStore | null {
  if (!isAgentDebugEnabled()) return null;
  if (ctx.agentDebugStore) return ctx.agentDebugStore;
  const dataDirRaw = (process.env.DATA_DIR ?? "./data").trim() || "./data";
  const store = new AgentDebugStore({
    roomId: ctx.state.roomId,
    dataDir: dataDirRaw,
    liveEmit: (message) => {
      for (const ws of ctx.agentDebugSubscribers) {
        sendJson(ws, message);
      }
    },
  });
  ctx.agentDebugStore = store;
  return store;
}

function createAgentManagerForContext(ctx: RoomContext): AgentManager {
  const debugEnabled = isAgentDebugEnabled();
  const dataDirRaw = (process.env.DATA_DIR ?? "./data").trim() || "./data";
  const debugStore = ensureRoomAgentDebugStore(ctx);
  return new AgentManager({
    roomId: ctx.state.roomId,
    getState: () => ctx.state,
    applyAction: (botId, action) => {
      const player = ctx.state.players.find((p) => p.id === botId);
      if (!player) return { ok: false, error: "座位不存在" };
      if (ctx.state.currentTurnPlayerId !== botId) {
        return { ok: false, error: "当前不是你的行动回合" };
      }
      const label = (() => {
        if (action.type === "fold") return "弃牌";
        if (action.type === "check") return "让牌";
        if (action.type === "call") {
          const toCall = Math.max(
            0,
            ctx.state.currentBet - player.currentBet,
          );
          return toCall >= player.chips
            ? `全下 ${player.currentBet + player.chips}`
            : `跟注 ${Math.min(toCall, player.chips)}`;
        }
        if (action.type === "raise") {
          const target = Math.floor(
            action.amount ?? ctx.state.currentBet,
          );
          const isOpening = ctx.state.currentBet === 0;
          const goesAllIn = player.chips <= target - player.currentBet;
          if (goesAllIn) return `全下 ${target}`;
          return isOpening ? `下注 ${target}` : `加注至 ${target}`;
        }
        return "已行动";
      })();
      ctx.opponentProfiler.observeAction(ctx.state, botId, action);
      const res = applyPlayerAction(
        ctx.state,
        botId,
        action,
        Date.now(),
        { stepAllIn: true },
      );
      if (!res.ok) {
        return { ok: false, error: res.error ?? "操作无效" };
      }
      runtimeMetrics.botDecisionsCount += 1;
      broadcastRoomState(ctx);
      return { ok: true, label };
    },
    sendChat: (botId, text) => {
      const now = Date.now();
      const player = ctx.state.players.find((p) => p.id === botId);
      const message: ChatMessage = {
        id: `chat_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
        roomId: ctx.state.roomId,
        playerId: botId,
        playerName: player?.name ?? botId,
        text,
        createdAt: now,
        isBot: true,
      };
      ctx.chatHistory = appendChatHistory(
        ctx.chatHistory,
        message,
        MAX_CHAT_HISTORY,
      );
      broadcastRoomChat(ctx, message);
      return message;
    },
    onStatusChange: () => {
      if (!rooms.has(ctx.state.roomId)) return;
      normalizeAgentTurnDeadline(ctx.state);
      pushRoomStateToClients(ctx);
    },
    debugStore: debugStore ?? undefined,
    debugEmit: (message) => {
      for (const ws of ctx.agentDebugSubscribers) {
        sendJson(ws, message);
      }
    },
    dataDir: debugEnabled ? dataDirRaw : null,
  });
}

function sendToPlayerInRoom(
  ctx: RoomContext,
  playerId: string,
  payload: ServerWsMessage,
): void {
  for (const session of sessions.values()) {
    if (
      session.roomId === ctx.state.roomId &&
      session.playerId === playerId
    ) {
      sendJson(session.ws, payload);
    }
  }
}

function ensurePlayerCoachManager(ctx: RoomContext): PlayerCoachManager | null {
  if (!ctx.state.agentCoachMode) return null;
  if (ctx.playerCoachManager) return ctx.playerCoachManager;
  const debugStore = ensureRoomAgentDebugStore(ctx);
  const manager = new PlayerCoachManager({
    roomId: ctx.state.roomId,
    getState: () => ctx.state,
    debugStore,
    onUpdate: (playerId, coach) => {
      if (!rooms.has(ctx.state.roomId)) return;
      sendToPlayerInRoom(ctx, playerId, {
        type: "agent_coach_update",
        roomId: ctx.state.roomId,
        playerId,
        coach,
      });
    },
    onTextDelta: (playerId, requestId, delta) => {
      if (!rooms.has(ctx.state.roomId)) return;
      sendToPlayerInRoom(ctx, playerId, {
        type: "agent_coach_text",
        roomId: ctx.state.roomId,
        playerId,
        requestId,
        delta,
      });
    },
  });
  ctx.playerCoachManager = manager;
  return manager;
}

function getOrCreateRoom(roomId: string): RoomContext | null {
  const id = normalizeRoomId(roomId) || "CLUB01";
  const existing = rooms.get(id);
  if (existing) {
    existing.lastActivityAt = Date.now();
    return existing;
  }
  const created = createCustomRoom({ roomId: id });
  return created.ok ? created.ctx : null;
}

function canRequesterDeleteRoom(
  ctx: RoomContext,
  requesterPlayerId: string | null | undefined,
  requesterSeatSecret?: string | null,
  requireSecretCheck = false,
  requesterUid: string | null = null,
): { ok: boolean; status?: number; error?: string } {
  return authorizeRoomDeletion(
    {
      isDefault: ctx.isDefault,
      roomId: ctx.state.roomId,
      hostId: ctx.state.hostId,
      hasAnyHumanPlayer: ctx.state.players.some((p) => !p.isBot),
      creatorId: ctx.creatorId,
      creatorSecret: ctx.creatorSecret,
      creatorUid: ctx.creatorUid,
      seatSecrets: ctx.seatSecrets,
    },
    requesterPlayerId,
    requesterSeatSecret,
    requireSecretCheck,
    requesterUid,
  );
}

function clearRoomTimers(ctx: RoomContext): void {
  if (ctx.botTimer) {
    clearTimeout(ctx.botTimer);
    ctx.botTimer = null;
  }
  if (ctx.allInTimer) {
    clearTimeout(ctx.allInTimer);
    ctx.allInTimer = null;
  }
  if (ctx.autoNextTimer) {
    clearTimeout(ctx.autoNextTimer);
    ctx.autoNextTimer = null;
  }
  if (ctx.tournamentTimer) {
    clearTimeout(ctx.tournamentTimer);
    ctx.tournamentTimer = null;
  }
  if (ctx.botChatTimer) {
    clearTimeout(ctx.botChatTimer);
    ctx.botChatTimer = null;
  }
  if (ctx.agentManager) {
    ctx.agentManager.disposeAll();
    ctx.agentManager = null;
  }
  if (ctx.playerCoachManager) {
    ctx.playerCoachManager.disposeAll();
    ctx.playerCoachManager = null;
  }
  if (ctx.agentDebugStore) {
    ctx.agentDebugStore.dispose();
    ctx.agentDebugStore = null;
  }
  ctx.agentDebugSubscribers.clear();
}

function detachAgentDebugSubscriber(ws: WebSocket): void {
  for (const ctx of rooms.values()) {
    ctx.agentDebugSubscribers.delete(ws);
  }
}

function deleteRoomById(roomId: string): { ok: boolean; error?: string } {
  const id = normalizeRoomId(roomId);
  const ctx = rooms.get(id);
  if (!ctx) {
    return { ok: false, error: "牌桌不存在或已被删除" };
  }

  clearRoomTimers(ctx);
  ctx.deepseekApiKey = null;

  for (const [key, timer] of disconnectTimers.entries()) {
    if (key.startsWith(`${id}:`)) {
      clearTimeout(timer);
      disconnectTimers.delete(key);
    }
  }

  for (const session of sessions.values()) {
    if (session.roomId === id) {
      session.roomId = null;
      session.playerId = null;
      sendJson(session.ws, {
        type: "room_deleted",
        roomId: id,
        reason: `牌桌「${ctx.tableName}」已被删除`,
      });
    }
  }

  rooms.delete(id);
  broadcastRoomsList();
  return { ok: true };
}

function sendJson(ws: WebSocket, payload: ServerWsMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function toRoomSummary(ctx: RoomContext): RoomSummary {
  const sq = (ctx.state.squidGame ?? createInitialSquidState(ctx.state.bigBlind)).config;
  return {
    roomId: ctx.state.roomId,
    tableName: ctx.tableName,
    playerCount: ctx.state.players.length,
    botEngine: ctx.state.botEngine ?? "gto",
    coachMode: Boolean(ctx.state.coachMode),
    agentCoachMode: Boolean(ctx.state.agentCoachMode),
    gameMode: ctx.state.gameMode ?? "cash",
    tournamentLevel: ctx.state.tournamentLevel ?? 1,
    phase: ctx.state.phase,
    smallBlind: ctx.state.smallBlind,
    bigBlind: ctx.state.bigBlind,
    startingChips: ctx.state.startingChips,
    turnTimeoutSec: ctx.state.turnTimeoutSec,
    allowRebuy: ctx.state.allowRebuy,
    botAutoReveal: Boolean(ctx.state.botAutoReveal),
    createdAt: ctx.createdAt,
    squidEnabled: sq.enabled,
    squidMode: sq.mode,
    squidBounty: sq.bountyPerSquid,
    squidMultiplierRule: sq.multiplierRule,
  };
}

function addSingleBotToRoom(ctx: RoomContext): { ok: boolean; error?: string } {
  const usedNames = new Set(ctx.state.players.map((p) => p.name));
  const nextName =
    BOT_NAMES.find((n) => !usedNames.has(n)) ??
    `陪练 Bot ${ctx.state.players.length + 1}`;
  const botId = `bot_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const botAvatarPool = ["spade", "owl", "fox", "lion", "crown", "phoenix"];
  const fallbackAvatar =
    botAvatarPool[ctx.state.players.length % botAvatarPool.length];
  const botPreset = getBotClubPreset(nextName);
  const lbBotProfile = leaderboard.getPlayerProfile(nextName);
  const botInit = botPreset ? buildBotInitialStats(botPreset) : null;
  const botAchievements = sanitizeAchievementIds([
    ...(lbBotProfile.achievements ?? []),
    ...(botInit?.achievements ?? []),
  ]);
  const botDates: AchievementDatesMap = {
    ...(botInit?.achievementDates ?? {}),
    ...(lbBotProfile.achievementDates ?? {}),
  };
  const botAvatar =
    (lbBotProfile.avatar &&
    sanitizeAvatar(lbBotProfile.avatar) !== "default"
      ? sanitizeAvatar(lbBotProfile.avatar)
      : botPreset?.avatar) ?? fallbackAvatar;
  const botLevel = computePlayerLevel({
    achievements: botAchievements,
    handsPlayed: Math.max(
      lbBotProfile.handsPlayed,
      botPreset?.handsPlayed ?? 0,
    ),
    handsWon: Math.max(lbBotProfile.handsWon, botPreset?.handsWon ?? 0),
    points:
      lbBotProfile.handsPlayed > 0
        ? lbBotProfile.points
        : (botPreset?.points ?? 1000),
    explicitLevel: Math.max(lbBotProfile.level, botInit?.level ?? 1),
  }).level;
  const botWinStreak = Math.max(
    lbBotProfile.currentWinStreak,
    botPreset?.currentWinStreak ?? 0,
  );
  if (botInit) {
    ctx.botStats.set(botId, {
      stats: botInit.stats,
      achievements: botAchievements,
      achievementDates: botDates,
    });
  }
  const added = addPlayerToTable(ctx.state, {
    id: botId,
    name: nextName,
    avatar: botAvatar,
    achievements: botAchievements,
    achievementDates: botDates,
    winStreak: botWinStreak,
    level: botLevel,
    isBot: true,
  });
  if (added.ok && ctx.state.botEngine === "agent") {
    const botPlayer = ctx.state.players.find((p) => p.id === botId);
    if (botPlayer) {
      botPlayer.isAgent = true;
      botPlayer.agentStatus = "idle";
      botPlayer.agentError = null;
      ctx.agentManager?.registerBot(botPlayer);
    }
  }
  return added;
}

function getRoomSummaries(): RoomSummary[] {
  const list: RoomSummary[] = [];
  for (const ctx of rooms.values()) {
    list.push(toRoomSummary(ctx));
  }
  return list.sort((a, b) => {
    if (a.roomId === "CLUB01") return -1;
    if (b.roomId === "CLUB01") return 1;
    return b.createdAt - a.createdAt;
  });
}

function broadcastRoomsList(): void {
  const summary = getRoomSummaries();
  for (const session of sessions.values()) {
    sendJson(session.ws, { type: "rooms_update", rooms: summary });
  }
}

function broadcastLeaderboard(): void {
  const entries = leaderboard.getRankedList(30);
  for (const session of sessions.values()) {
    sendJson(session.ws, { type: "leaderboard_update", entries });
  }
}

function broadcastRoomChat(ctx: RoomContext, message: ChatMessage): void {
  for (const session of sessions.values()) {
    if (session.roomId === ctx.state.roomId && session.playerId) {
      sendJson(session.ws, { type: "chat_message", message });
    }
  }
}

function getEffectiveDeepSeekKey(ctx: RoomContext): string | null {
  const roomKey = ctx.deepseekApiKey?.trim();
  if (roomKey) return roomKey;
  const envKey = process.env.DEEPSEEK_API_KEY?.trim();
  return envKey || null;
}

function getBotChatStatus(ctx: RoomContext): BotChatStatus {
  if (ctx.state.botEngine === "agent") {
    return { enabled: false, configured: false, source: "none" };
  }
  const hasRoomKey = Boolean(ctx.deepseekApiKey?.trim());
  const hasServerKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  const source: BotChatStatus["source"] = hasRoomKey
    ? "room"
    : hasServerKey
      ? "server"
      : "none";
  const configured = source !== "none";
  return {
    enabled: ctx.botChatEnabled && configured,
    configured,
    source,
  };
}

function broadcastBotChatStatus(ctx: RoomContext): void {
  const status = getBotChatStatus(ctx);
  for (const session of sessions.values()) {
    if (session.roomId === ctx.state.roomId && session.playerId) {
      sendJson(session.ws, {
        type: "bot_chat_status",
        roomId: ctx.state.roomId,
        status,
      });
    }
  }
}

function scheduleBotChatReaction(
  ctx: RoomContext,
  trigger: BotChatTrigger,
): void {
  if (ctx.state.botEngine === "agent") return;
  if (!ctx.botChatEnabled) return;
  const apiKey = getEffectiveDeepSeekKey(ctx);
  if (!apiKey) return;
  if (ctx.botChatInFlight) return;
  if (!ctx.state.players.some((p) => p.isBot)) return;

  const now = Date.now();
  const minCooldownMs = trigger.kind === "nudge" ? 2800 : 4500;
  if (now - ctx.lastBotChatAt < minCooldownMs) return;

  const bot = selectRespondingBot(
    ctx.state.players,
    trigger,
    ctx.lastBotChatSpeakerId,
    cryptoRng,
  );
  if (!bot) return;

  if (ctx.botChatTimer) {
    clearTimeout(ctx.botChatTimer);
    ctx.botChatTimer = null;
  }

  const delayMs =
    trigger.kind === "nudge"
      ? 750 + crypto.randomInt(0, 750)
      : trigger.kind === "showdown"
        ? 1100 + crypto.randomInt(0, 900)
        : 900 + crypto.randomInt(0, 1100);

  ctx.botChatTimer = setTimeout(() => {
    ctx.botChatTimer = null;
    const activeKey = getEffectiveDeepSeekKey(ctx);
    if (!ctx.botChatEnabled || !activeKey || ctx.botChatInFlight) return;
    if (!rooms.has(ctx.state.roomId)) return;
    const stillSeated = ctx.state.players.find(
      (p) => p.id === bot.id && p.isBot,
    );
    if (!stillSeated) return;

    ctx.botChatInFlight = true;
    const messages = buildBotChatMessages({
      bot: stillSeated,
      table: ctx.state,
      recentChat: ctx.chatHistory,
      trigger,
    });

    void requestDeepSeekReply({
      apiKey: activeKey,
      messages,
      botName: stillSeated.name,
      timeoutMs: 9000,
    })
      .then((reply) => {
        if (!rooms.has(ctx.state.roomId)) return;
        const sentAt = Date.now();
        ctx.lastBotChatAt = sentAt;
        ctx.lastBotChatSpeakerId = stillSeated.id;
        const chatMsg: ChatMessage = {
          id: `chat_${sentAt.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
          roomId: ctx.state.roomId,
          playerId: stillSeated.id,
          playerName: stillSeated.name,
          text: reply,
          createdAt: sentAt,
          isBot: true,
        };
        ctx.chatHistory = appendChatHistory(
          ctx.chatHistory,
          chatMsg,
          MAX_CHAT_HISTORY,
        );
        broadcastRoomChat(ctx, chatMsg);
      })
      .catch(() => {
        // Silent graceful degradation if DeepSeek fails or times out
      })
      .finally(() => {
        ctx.botChatInFlight = false;
      });
  }, delayMs);
}

function broadcastRoomNudge(ctx: RoomContext, nudge: PlayerNudgeEvent): void {
  for (const session of sessions.values()) {
    if (session.roomId === ctx.state.roomId && session.playerId) {
      sendJson(session.ws, { type: "player_nudged", nudge });
    }
  }
}

function recordShowdownIfNeeded(ctx: RoomContext): void {
  const { state } = ctx;
  if (state.phase !== "showdown") return;
  if (ctx.handRecordedForHandNumber === state.handNumber) return;
  ctx.handRecordedForHandNumber = state.handNumber;
  runtimeMetrics.handsCompleted += 1;

  const winnerMap = new Map(state.winners.map((w) => [w.playerId, w]));
  const nonFoldedCount = state.players.filter(
    (p) => p.inHand && !p.folded,
  ).length;
  const wonByFoldOnly = nonFoldedCount <= 1;
  const isPracticeWithBots = state.players.some((p) => p.isBot && p.inHand);
  const newlyUnlockedToNotify: Array<{
    playerId: string;
    ids: AchievementId[];
  }> = [];

  // Update strictly session-scoped opponent profiler with showdown reveals & hand completion
  ctx.opponentProfiler.observeHandEnd(state);

  const matchedHandRecord = resolveCompletedHandRecord(
    state.handHistory,
    state.handNumber,
  );
  const rawBehaviorDeltas = matchedHandRecord
    ? extractHandBehaviorDeltas(matchedHandRecord)
    : {};

  leaderboard.runBatch(() => {
    persistCompletedHandRecord(
      sharedDb,
      state.roomId,
      state.handHistory,
      state.handNumber,
    );

    const handDeparted = ctx.departedContributors.filter(
      (d) => d.handNumber === state.handNumber && d.totalContributed > 0,
    );
    ctx.departedContributors = [];
    for (const dep of handDeparted) {
      const depOutcome = leaderboard.recordHandOutcome({
        playerName: dep.playerName,
        uid: dep.uid,
        isPracticeWithBots,
        netChips: -dep.totalContributed,
        won: false,
        potWon: 0,
        wasAllIn: false,
        wonByFold: false,
        currentChips: 0,
        startingChips: state.startingChips,
        bigBlind: state.bigBlind,
      });
      if (dep.uid) {
        authStore.recordAuthoritativeHandOutcome(dep.uid, {
          netChips: -dep.totalContributed,
          normalizedPointsDelta: depOutcome.pointsDelta,
          won: false,
          potWon: 0,
          wasAllIn: false,
          wonByFold: false,
          currentChips: 0,
          startingChips: state.startingChips,
          bigBlind: state.bigBlind,
        });
      }
    }

    for (const p of state.players) {
      if (!p.inHand) continue;
      const winInfo = winnerMap.get(p.id);
      const won = Boolean(winInfo);
      const potWon = winInfo?.amount ?? 0;
      const netChips = won ? winInfo!.netChange : -p.totalContributed;

      let handName: string | undefined;
      let handScore: number | undefined;
      let handCategory: HandCategory | undefined;
      if (
        !p.folded &&
        p.holeCards.length === 2 &&
        state.communityCards.length === 5
      ) {
        const ev = evaluateBestHand([...p.holeCards, ...state.communityCards]);
        handName = ev.categoryName;
        handScore = ev.score;
        handCategory = ev.category;
      }

      const reachedShowdown =
        !p.folded && !wonByFoldOnly && state.communityCards.length === 5;
      const wasSplitPot = state.winners.length > 1;
      const isBigBlind = p.seatIndex === state.bigBlindSeatIndex;
      const startingHandChips = Math.max(
        0,
        p.chips + p.totalContributed - potWon,
      );

      if (p.isBot) {
        const prevBot = ctx.botStats.get(p.id);
        const botRes = applyHandToAchievementStats(
          prevBot?.stats,
          prevBot?.achievements,
          {
            won,
            potWon,
            netChips,
            wasAllIn: p.allIn,
            wonByFold: won && wonByFoldOnly,
            handCategory: handCategory ?? null,
            currentChips: p.chips,
            startingChips: state.startingChips,
            bigBlind: state.bigBlind,
            holeCards: p.holeCards,
            communityCardsCount: state.communityCards.length,
            wasSplitPot,
            isBigBlind,
            startingHandChips,
            reachedShowdown,
          },
        );
        const botDates = mergeAchievementDates(
          prevBot?.achievementDates,
          botRes.unlocked,
          botRes.newlyUnlocked,
        );
        ctx.botStats.set(p.id, {
          stats: botRes.nextStats,
          achievements: botRes.unlocked,
          achievementDates: botDates,
        });
        p.achievements = botRes.unlocked;
        p.achievementDates = botDates;
        p.winStreak = botRes.nextStats.currentWinStreak;
        p.level = computePlayerLevel({
          achievements: botRes.unlocked,
          handsPlayed: botRes.nextStats.handsPlayed,
          handsWon: botRes.nextStats.handsWon,
          points:
            1000 + botRes.nextStats.netChips + botRes.nextStats.handsWon * 20,
          explicitLevel: p.level,
        }).level;
        continue;
      }

      const verifiedUid = ctx.playerUids.get(p.id) ?? null;

      // Link per-hand evidence review verdicts & session profiler table-image reads into cumulative behaviorStats
      let behaviorDelta: Partial<PlayerBehaviorStats> | undefined =
        rawBehaviorDeltas[p.id] ? { ...rawBehaviorDeltas[p.id] } : undefined;
      if (matchedHandRecord && behaviorDelta) {
        const handReview = generateHandReview({
          record: matchedHandRecord,
          heroId: p.id,
          startingChips: state.startingChips,
          profiler: ctx.opponentProfiler,
        });
        let optimalCount = 0;
        let acceptableCount = 0;
        let inaccuracyCount = 0;
        let mistakeCount = 0;
        if (handReview) {
          for (const st of handReview.streets) {
            for (const dec of st.heroDecisions) {
              if (dec.verdict === "optimal") optimalCount += 1;
              else if (dec.verdict === "acceptable") acceptableCount += 1;
              else if (dec.verdict === "inaccuracy") inaccuracyCount += 1;
              else if (dec.verdict === "mistake") mistakeCount += 1;
            }
          }
        }
        const sessionRead = ctx.opponentProfiler.getOpponentRead(p.id);
        const detectedPattern: SessionPatternTag =
          sessionRead.archetype !== "unknown"
            ? sessionRead.archetype
            : "balanced";
        const patternCounts = createEmptyPatternCounts();
        if (
          sessionRead.handsObserved >= 2 &&
          sessionRead.archetype !== "unknown"
        ) {
          patternCounts[detectedPattern] = 1;
        }
        const netBB =
          state.bigBlind > 0
            ? Number((netChips / state.bigBlind).toFixed(2))
            : 0;
        behaviorDelta = {
          ...behaviorDelta,
          reviewOptimalDecisions: optimalCount,
          reviewAcceptableDecisions: acceptableCount,
          reviewInaccuracies: inaccuracyCount,
          reviewMistakes: mistakeCount,
          patternExposureCounts: patternCounts,
          recentSnapshots: [
            {
              handNumber: matchedHandRecord.handNumber,
              timestamp: matchedHandRecord.timestamp,
              netBB,
              detectedPattern,
              optimalCount,
              mistakeCount,
            },
          ],
        };
      }

      const outcome = leaderboard.recordHandOutcome({
        playerName: p.name,
        avatar: p.avatar,
        uid: verifiedUid,
        isPracticeWithBots,
        netChips,
        won,
        potWon,
        wasAllIn: p.allIn,
        wonByFold: won && wonByFoldOnly,
        handName,
        handScore,
        handCategory,
        currentChips: p.chips,
        startingChips: state.startingChips,
        bigBlind: state.bigBlind,
        holeCards: p.holeCards,
        communityCardsCount: state.communityCards.length,
        wasSplitPot,
        isBigBlind,
        startingHandChips,
        reachedShowdown,
        behaviorDelta,
      });

      let authoritativeAch = outcome.entry.achievements ?? [];
      let authoritativeDates = outcome.entry.achievementDates ?? {};
      let authoritativeStreak = outcome.entry.currentWinStreak ?? 0;
      let newlyUnlocked = outcome.newlyUnlocked;

      if (verifiedUid) {
        const authRes = authStore.recordAuthoritativeHandOutcome(verifiedUid, {
          netChips,
          normalizedPointsDelta: outcome.pointsDelta,
          won,
          potWon,
          wasAllIn: p.allIn,
          wonByFold: won && wonByFoldOnly,
          handName,
          handScore,
          handCategory,
          currentChips: p.chips,
          startingChips: state.startingChips,
          bigBlind: state.bigBlind,
          holeCards: p.holeCards,
          communityCardsCount: state.communityCards.length,
          wasSplitPot,
          isBigBlind,
          startingHandChips,
          reachedShowdown,
          behaviorDelta,
        });
        if (authRes) {
          authoritativeAch = authRes.profile.achievements;
          authoritativeDates = authRes.profile.achievementDates;
          authoritativeStreak = authRes.profile.currentWinStreak;
          newlyUnlocked = sanitizeAchievementIds([
            ...newlyUnlocked,
            ...authRes.newlyUnlocked,
          ]);
        }
      }

      const mergedPlayerAch = sanitizeAchievementIds([
        ...(p.achievements ?? []),
        ...authoritativeAch,
      ]);
      const mergedPlayerDates = mergeAchievementDates(
        { ...(p.achievementDates ?? {}), ...authoritativeDates },
        mergedPlayerAch,
        newlyUnlocked,
      );
      p.achievements = mergedPlayerAch;
      p.achievementDates = mergedPlayerDates;
      p.winStreak = authoritativeStreak;
      p.level = computePlayerLevel({
        achievements: mergedPlayerAch,
        handsPlayed: outcome.entry.handsPlayed,
        handsWon: outcome.entry.handsWon,
        points: outcome.entry.points,
        explicitLevel: outcome.entry.level,
      }).level;

      if (newlyUnlocked.length > 0) {
        newlyUnlockedToNotify.push({ playerId: p.id, ids: newlyUnlocked });
      }
    }
  });

  for (const item of newlyUnlockedToNotify) {
    for (const session of sessions.values()) {
      if (
        session.roomId === state.roomId &&
        session.playerId === item.playerId
      ) {
        sendJson(session.ws, {
          type: "achievement_unlocked",
          achievementIds: item.ids,
        });
      }
    }
  }

  broadcastLeaderboard();

  if (
    ctx.state.botEngine !== "agent" &&
    ctx.botChatEnabled &&
    state.players.some((p) => p.isBot)
  ) {
    const isBigPot = state.pot >= state.bigBlind * 8;
    const chance = isBigPot ? 0.78 : 0.45;
    if (cryptoRng() < chance) {
      scheduleBotChatReaction(ctx, {
        kind: "showdown",
        winnerNames: state.winners.map((w) => w.playerName),
        pot: state.pot,
      });
    }
  }
}

function pushRoomStateToClients(ctx: RoomContext): void {
  normalizeAgentTurnDeadline(ctx.state);
  const debugEnabled =
    isAgentDebugEnabled() &&
    Boolean(ctx.agentDebugStore || ctx.agentManager?.isDebugEnabled());
  for (const session of sessions.values()) {
    if (session.roomId === ctx.state.roomId && session.playerId) {
      const view = sanitizeTableForPlayer(ctx.state, session.playerId);
      view.agentDebugEnabled = debugEnabled;
      if (view.coachMode) {
        const seated = ctx.state.players.find(
          (p) => p.id === session.playerId,
        );
        view.myGtoCoach =
          seated && !seated.isBot
            ? computeGtoCoachAdvice(ctx.state, session.playerId)
            : null;
      }
      if (view.agentCoachMode) {
        const manager = ctx.playerCoachManager ?? ensurePlayerCoachManager(ctx);
        view.myAgentCoach = manager?.getView(session.playerId) ?? null;
      } else {
        view.myAgentCoach = null;
      }
      sendJson(session.ws, {
        type: "table_state",
        state: view,
      });
    }
  }
}

function broadcastRoomState(ctx: RoomContext): void {
  ctx.lastActivityAt = Date.now();
  recordShowdownIfNeeded(ctx);

  const { state } = ctx;
  normalizeAgentTurnDeadline(state);
  if (state.phase === "showdown") {
    const hasFundedHuman = state.players.some(
      (p) => !p.isBot && p.connected && p.chips > 0,
    );
    const canScheduleAutoNext =
      state.autoNextHandEnabled &&
      hasFundedHuman &&
      state.players.filter((p) => p.chips > 0 || p.isBot).length >= 2;
    if (!canScheduleAutoNext) {
      state.nextHandAt = null;
    } else if (!state.nextHandAt) {
      state.nextHandAt = Date.now() + AUTO_NEXT_HAND_DELAY_MS;
    }
  }

  ctx.agentManager?.syncTableState(state);
  pushRoomStateToClients(ctx);
  ctx.playerCoachManager?.syncTableState(state);

  scheduleAllInStepIfNeeded(ctx);
  scheduleAutoNextHandIfNeeded(ctx);
  scheduleTournamentLevelIfNeeded(ctx);
  scheduleBotTurnIfNeeded(ctx);
}

function scheduleTournamentLevelIfNeeded(ctx: RoomContext): void {
  if (ctx.tournamentTimer) {
    clearTimeout(ctx.tournamentTimer);
    ctx.tournamentTimer = null;
  }
  const { state } = ctx;
  if (state.gameMode !== "tournament") return;
  if (!state.tournamentLevelEndsAt) return;
  const scheduledLevel = state.tournamentLevel ?? 1;
  const delay = Math.max(0, state.tournamentLevelEndsAt - Date.now());
  ctx.tournamentTimer = setTimeout(() => {
    ctx.tournamentTimer = null;
    if (!rooms.has(state.roomId)) return;
    if (state.gameMode !== "tournament") return;
    if ((state.tournamentLevel ?? 1) !== scheduledLevel) return;
    const res = advanceTournamentLevel(state, Date.now());
    if (!res.ok) return;
    broadcastRoomState(ctx);
    broadcastRoomsList();
  }, Math.min(delay, 2_147_483_647));
}

function scheduleAllInStepIfNeeded(ctx: RoomContext): void {
  if (ctx.allInTimer) {
    clearTimeout(ctx.allInTimer);
    ctx.allInTimer = null;
  }
  const { state } = ctx;
  if (
    !state.allInRunout ||
    state.phase === "waiting" ||
    state.phase === "showdown"
  ) {
    return;
  }

  ctx.allInTimer = setTimeout(() => {
    ctx.allInTimer = null;
    if (
      !state.allInRunout ||
      state.phase === "showdown" ||
      state.phase === "waiting"
    )
      return;
    const step = advanceAllInRunoutStep(state);
    if (step.ok) {
      broadcastRoomState(ctx);
    }
  }, 1150);
}

function scheduleAutoNextHandIfNeeded(ctx: RoomContext): void {
  if (ctx.autoNextTimer) {
    clearTimeout(ctx.autoNextTimer);
    ctx.autoNextTimer = null;
  }
  const { state } = ctx;
  if (state.phase !== "showdown" || !state.autoNextHandEnabled) {
    return;
  }
  const hasHuman = state.players.some(
    (p) => !p.isBot && p.connected && p.chips > 0,
  );
  if (!hasHuman) return;

  const potentialNextHandPlayers = state.players.filter(
    (p) => p.chips > 0 || p.isBot,
  ).length;
  if (potentialNextHandPlayers < 2) {
    return;
  }

  if (!state.nextHandAt) {
    state.nextHandAt = Date.now() + AUTO_NEXT_HAND_DELAY_MS;
  }

  const delay = Math.max(400, state.nextHandAt - Date.now());
  ctx.autoNextTimer = setTimeout(() => {
    ctx.autoNextTimer = null;
    if (state.phase !== "showdown" || !state.autoNextHandEnabled) return;
    autoRebuyBustedBots(state);
    if (!canStartHand(state)) return;
    ctx.departedContributors = [];
    const started = startNewHandAndPersistSquid(ctx);
    if (started.ok) {
      broadcastRoomState(ctx);
      broadcastRoomsList();
    }
  }, delay);
}

function scheduleBotTurnIfNeeded(ctx: RoomContext): void {
  if (ctx.botTimer) {
    clearTimeout(ctx.botTimer);
    ctx.botTimer = null;
  }

  const { state } = ctx;
  if (
    state.phase === "waiting" ||
    state.phase === "showdown" ||
    state.allInRunout ||
    !state.currentTurnPlayerId
  ) {
    return;
  }

  const hasConnectedHuman = state.players.some((p) => !p.isBot && p.connected);
  if (!hasConnectedHuman) {
    return;
  }

  const activePlayer = state.players.find(
    (p) => p.id === state.currentTurnPlayerId,
  );
  if (!activePlayer || !activePlayer.isBot) return;

  if (activePlayer.isAgent) {
    if (!ctx.agentManager) return;
    if (activePlayer.agentStatus === "error") return;
    normalizeAgentTurnDeadline(state);
    ctx.agentManager.onTurn(activePlayer.id);
    return;
  }

  const thinkMs = 700 + crypto.randomInt(0, 1100);
  const scheduledHandNumber = state.handNumber;
  ctx.botTimer = setTimeout(() => {
    ctx.botTimer = null;
    if (
      state.handNumber !== scheduledHandNumber ||
      state.currentTurnPlayerId !== activePlayer.id
    ) {
      return;
    }
    if (!state.players.some((p) => !p.isBot && p.connected)) return;

    const commitBotAction = (
      action: ReturnType<typeof chooseBotAction>,
      elapsed: number,
    ) => {
      if (
        state.handNumber !== scheduledHandNumber ||
        state.currentTurnPlayerId !== activePlayer.id
      ) {
        return;
      }
      runtimeMetrics.botDecisionsCount += 1;
      runtimeMetrics.botDecisionTotalMs += elapsed;

      ctx.opponentProfiler.observeAction(state, activePlayer.id, action);
      const res = applyPlayerAction(
        state,
        activePlayer.id,
        action,
        Date.now(),
        { stepAllIn: true },
      );
      if (res.ok) {
        broadcastRoomState(ctx);
      }
    };

    const t0 = performance.now();
    const useAiEnhance =
      process.env.AI_BOT_ENHANCEMENT?.trim().toLowerCase() === "true" &&
      Boolean(process.env.DEEPSEEK_API_KEY?.trim());
    if (
      useAiEnhance &&
      state.phase !== "preflop" &&
      state.pot >= state.bigBlind * 8
    ) {
      void chooseBotActionWithAiEnhancement({
        state,
        botId: activePlayer.id,
        profiler: ctx.opponentProfiler,
        rng: cryptoRng,
      }).then((decision) => {
        commitBotAction(decision.action, performance.now() - t0);
      });
      return;
    }

    const action = chooseBotAction(
      state,
      activePlayer.id,
      cryptoRng,
      ctx.opponentProfiler,
    );
    commitBotAction(action, performance.now() - t0);
  }, thinkMs);
}

function recordMidHandDeparture(ctx: RoomContext, playerId: string): void {
  const { state } = ctx;
  if (state.phase === "waiting" || state.phase === "showdown") return;
  const p = state.players.find((pl) => pl.id === playerId);
  if (!p || p.isBot || !p.inHand || p.totalContributed <= 0) return;
  ctx.departedContributors.push({
    playerId: p.id,
    playerName: p.name,
    uid: ctx.playerUids.get(p.id) ?? null,
    totalContributed: p.totalContributed,
    handNumber: state.handNumber,
  });
}

function rememberDepartedPlayerChips(
  ctx: RoomContext,
  playerId: string,
  departedPlayer?: TablePlayer,
): void {
  if (ctx.state.allowRebuy) return;
  const player =
    departedPlayer ?? ctx.state.players.find((p) => p.id === playerId);
  if (!player || player.isBot) return;
  const remaining = Math.max(0, Math.floor(player.chips));
  ctx.departedChips.set(playerId, remaining);
  const uid = ctx.playerUids.get(playerId);
  if (uid) {
    ctx.departedChips.set(`uid:${uid}`, remaining);
  }
}

function persistNewestSquidSettlementIfTrigger(
  ctx: RoomContext,
  beforeLen: number,
  beforeTopTs: number,
  triggerReason: "player_leave" | "manual_settle",
): void {
  const newest = ctx.state.squidGame.settlementHistory[0];
  if (
    newest &&
    newest.triggerReason === triggerReason &&
    (ctx.state.squidGame.settlementHistory.length > beforeLen ||
      newest.timestamp !== beforeTopTs)
  ) {
    sharedDb.recordSquidSettlement(ctx.state.roomId, newest);
  }
}

function removePlayerAndPersistSquidLeave(
  ctx: RoomContext,
  playerId: string,
): void {
  const beforeLen = ctx.state.squidGame.settlementHistory.length;
  const beforeTopTs = ctx.state.squidGame.settlementHistory[0]?.timestamp ?? 0;
  removePlayerFromTable(ctx.state, playerId);
  persistNewestSquidSettlementIfTrigger(
    ctx,
    beforeLen,
    beforeTopTs,
    "player_leave",
  );
}

function startNewHandAndPersistSquid(
  ctx: RoomContext,
  now: number = Date.now(),
): { ok: boolean; error?: string } {
  const beforeLen = ctx.state.squidGame.settlementHistory.length;
  const beforeTopTs = ctx.state.squidGame.settlementHistory[0]?.timestamp ?? 0;
  const started = startNewHand(ctx.state, cryptoRng, now, { stepAllIn: true });
  if (started.ok) {
    persistNewestSquidSettlementIfTrigger(
      ctx,
      beforeLen,
      beforeTopTs,
      "manual_settle",
    );
  }
  return started;
}

function cleanupPlayerFromCurrentRoom(
  session: ClientSession,
  immediate: boolean,
): void {
  if (!session.roomId || !session.playerId) return;
  const ctx = rooms.get(session.roomId);
  const { roomId, playerId } = session;
  detachAgentDebugSubscriber(session.ws);

  session.roomId = null;
  session.playerId = null;

  if (!ctx) return;
  const player = ctx.state.players.find((p) => p.id === playerId);
  if (!player) return;

  if (immediate) {
    recordMidHandDeparture(ctx, playerId);
    rememberDepartedPlayerChips(ctx, playerId, player);
    removePlayerAndPersistSquidLeave(ctx, playerId);
    ctx.seatSecrets.delete(playerId);
    ctx.playerUids.delete(playerId);
    ctx.consecutiveTimeouts.delete(playerId);
    ctx.opponentProfiler.resetPlayer(playerId);
    if (ctx.state.players.every((p) => p.isBot) && ctx.botTimer) {
      clearTimeout(ctx.botTimer);
      ctx.botTimer = null;
    }
    broadcastRoomState(ctx);
    broadcastRoomsList();
    return;
  }

  player.connected = false;
  broadcastRoomState(ctx);

  const key = `${roomId}:${playerId}`;
  const existingTimer = disconnectTimers.get(key);
  if (existingTimer) clearTimeout(existingTimer);

  disconnectTimers.set(
    key,
    setTimeout(() => {
      disconnectTimers.delete(key);
      const stillDisconnected = ctx.state.players.find(
        (p) => p.id === playerId && !p.connected,
      );
      if (stillDisconnected) {
        recordMidHandDeparture(ctx, playerId);
        rememberDepartedPlayerChips(ctx, playerId, stillDisconnected);
        removePlayerAndPersistSquidLeave(ctx, playerId);
        ctx.seatSecrets.delete(playerId);
        ctx.playerUids.delete(playerId);
        ctx.consecutiveTimeouts.delete(playerId);
        ctx.opponentProfiler.resetPlayer(playerId);
        broadcastRoomState(ctx);
        broadcastRoomsList();
      }
    }, 60_000),
  );
}

async function startServer() {
  validateAgentBotStartup();
  const app = express();
  app.disable("x-powered-by");
  if (TRUST_PROXY) {
    app.set("trust proxy", 1);
  }
  app.use(express.json({ limit: "128kb" }));

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );

    const reqOrigin = req.headers.origin;
    if (!ALLOWED_CORS_ORIGINS) {
      res.header("Access-Control-Allow-Origin", "*");
    } else if (reqOrigin && ALLOWED_CORS_ORIGINS.has(reqOrigin)) {
      res.header("Access-Control-Allow-Origin", reqOrigin);
      res.header("Vary", "Origin");
    }
    res.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.header(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Player-Id, X-Seat-Secret",
    );
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    const dbOk = sharedDb.ping();
    let humans = 0;
    let bots = 0;
    for (const ctx of rooms.values()) {
      for (const p of ctx.state.players) {
        if (p.isBot) bots++;
        else if (p.connected) humans++;
      }
    }
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      uptimeSec: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      rooms: rooms.size,
      humans,
      bots,
      activeSessions: sessions.size,
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      persistence: "sqlite",
      botEngine: {
        gto: "gto-v3-rnr",
        agent: describeAgentBotHealth(),
      },
      gtoSolverCacheSize: sharedGtoSpotCache.size,
      aiProviders: {
        deepseek: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
        gemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
        texasSolver: Boolean(process.env.TEXASSOLVER_BIN?.trim()),
        botAiEnhancement:
          process.env.AI_BOT_ENHANCEMENT?.trim().toLowerCase() === "true",
      },
    });
  });

  app.get("/api/metrics", (_req, res) => {
    const avgBotDecisionMs =
      runtimeMetrics.botDecisionsCount > 0
        ? Number(
            (
              runtimeMetrics.botDecisionTotalMs /
              runtimeMetrics.botDecisionsCount
            ).toFixed(2),
          )
        : 0;
    res.json({
      uptimeSec: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      rooms: rooms.size,
      activeSessions: sessions.size,
      handsCompleted: runtimeMetrics.handsCompleted,
      wsMessagesHandled: runtimeMetrics.wsMessagesHandled,
      rateLimitRejections: runtimeMetrics.rateLimitRejections,
      botDecisionsCount: runtimeMetrics.botDecisionsCount,
      avgBotDecisionMs,
      gtoSolverCache: {
        size: sharedGtoSpotCache.size,
        hits: sharedGtoSpotCache.hits,
        misses: sharedGtoSpotCache.misses,
      },
    });
  });

  const extractBearerToken = (req: express.Request): string | null => {
    const raw = req.headers.authorization;
    if (!raw || !raw.startsWith("Bearer ")) return null;
    return raw.slice(7).trim() || null;
  };

  registerGtoAndPersonaRoutes({
    app,
    getClientIp,
    extractBearerToken,
    normalizeRoomId,
    getRoom: (roomId) => rooms.get(roomId),
    gtoEvalLimiter,
    personaAiLimiter,
    authStore,
    leaderboard,
    onRateLimitRejected: () => {
      runtimeMetrics.rateLimitRejections += 1;
    },
  });

  registerAuthRoutes({
    app,
    getClientIp,
    extractBearerToken,
    otpSendLimiter,
    otpVerifyLimiter,
    authStore,
    leaderboard,
    onRateLimitRejected: () => {
      runtimeMetrics.rateLimitRejections += 1;
    },
  });

  app.get("/api/leaderboard", (req, res) => {
    const rawMode = typeof req.query.mode === "string" ? req.query.mode : "all";
    const mode: LeaderboardMode =
      rawMode === "ranked" || rawMode === "practice" ? rawMode : "all";
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
    res.json({ entries: leaderboard.getRankedList(limit, mode), mode });
  });

  app.get("/api/rooms", (_req, res) => {
    res.json({ rooms: getRoomSummaries() });
  });

  app.get("/api/rooms/:roomId", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ error: "牌桌不存在或已被删除" });
      return;
    }
    res.json({ room: toRoomSummary(ctx) });
  });

  app.get("/api/rooms/:roomId/history", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
    const history = sharedDb.getRoomHandHistory(id, limit);
    res.json({ roomId: id, history });
  });

  app.post("/api/rooms/:roomId/hand-review", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ ok: false, error: "牌桌不存在或已关闭" });
      return;
    }

    const body = (req.body ?? {}) as {
      playerId?: unknown;
      handNumber?: unknown;
      seatSecret?: unknown;
    };
    const headerPlayerId =
      typeof req.headers["x-player-id"] === "string"
        ? req.headers["x-player-id"].trim()
        : "";
    const headerSeatSecret =
      typeof req.headers["x-seat-secret"] === "string"
        ? req.headers["x-seat-secret"].trim().slice(0, 64)
        : "";
    const playerId =
      typeof body.playerId === "string" && body.playerId.trim()
        ? body.playerId.trim().slice(0, 48)
        : headerPlayerId.slice(0, 48);
    const providedSecret =
      typeof body.seatSecret === "string" && body.seatSecret.trim()
        ? body.seatSecret.trim().slice(0, 64)
        : headerSeatSecret;

    if (!playerId) {
      res
        .status(400)
        .json({ ok: false, error: "缺少玩家标识，无法生成复盘报告" });
      return;
    }

    const heroHands = ctx.state.handHistory.filter((h) =>
      h.players.some((pl) => pl.id === playerId),
    );
    if (heroHands.length === 0) {
      res
        .status(404)
        .json({ ok: false, error: "当前房间暂无你参与的已结束牌局记录" });
      return;
    }

    const requestedHandNumber =
      typeof body.handNumber === "number" && Number.isFinite(body.handNumber)
        ? Math.floor(body.handNumber)
        : null;
    const targetRecord =
      requestedHandNumber !== null
        ? (heroHands.find((h) => h.handNumber === requestedHandNumber) ?? null)
        : heroHands[heroHands.length - 1];

    if (!targetRecord) {
      res.status(404).json({ ok: false, error: "未找到指定局号的历史记录" });
      return;
    }

    const storedSecret = ctx.seatSecrets.get(playerId) ?? null;
    const isVerifiedOwner =
      Boolean(storedSecret) && secretsMatch(storedSecret, providedSecret);

    // Strictly sanitize unrevealed opponent cards and protect private hero cards if secret mismatch
    const safeRecord = {
      ...targetRecord,
      players: targetRecord.players.map((pl) => {
        if (pl.id === playerId) {
          return {
            ...pl,
            holeCards: isVerifiedOwner || pl.revealed ? pl.holeCards : null,
          };
        }
        return {
          ...pl,
          holeCards: pl.revealed ? pl.holeCards : null,
        };
      }),
    };

    const report = generateHandReview({
      record: safeRecord,
      heroId: playerId,
      startingChips: ctx.state.startingChips,
      profiler: ctx.opponentProfiler,
    });
    if (!report) {
      res
        .status(400)
        .json({ ok: false, error: "该局记录缺少有效数据，暂无法复盘" });
      return;
    }

    const availableHandNumbers = heroHands.map((h) => h.handNumber).reverse();
    res.json({ ok: true, report, availableHandNumbers });
  });

  app.post("/api/rooms/:roomId/session-review", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ ok: false, error: "牌桌不存在或已关闭" });
      return;
    }

    const body = (req.body ?? {}) as {
      playerId?: unknown;
      seatSecret?: unknown;
      bookmarkedHandNumbers?: unknown;
    };
    const headerPlayerId =
      typeof req.headers["x-player-id"] === "string"
        ? req.headers["x-player-id"].trim()
        : "";
    const headerSeatSecret =
      typeof req.headers["x-seat-secret"] === "string"
        ? req.headers["x-seat-secret"].trim().slice(0, 64)
        : "";
    const playerId =
      typeof body.playerId === "string" && body.playerId.trim()
        ? body.playerId.trim().slice(0, 48)
        : headerPlayerId.slice(0, 48);
    const providedSecret =
      typeof body.seatSecret === "string" && body.seatSecret.trim()
        ? body.seatSecret.trim().slice(0, 64)
        : headerSeatSecret;

    if (!playerId) {
      res
        .status(400)
        .json({ ok: false, error: "缺少玩家标识，无法生成整场复盘" });
      return;
    }

    const heroHands = ctx.state.handHistory.filter((h) =>
      h.players.some((pl) => pl.id === playerId),
    );
    if (heroHands.length === 0) {
      res
        .status(404)
        .json({ ok: false, error: "当前房间暂无你参与的已结束牌局记录" });
      return;
    }

    const bookmarkedHandNumbers: number[] = Array.isArray(
      body.bookmarkedHandNumbers,
    )
      ? body.bookmarkedHandNumbers
          .filter(
            (n): n is number => typeof n === "number" && Number.isFinite(n),
          )
          .map((n) => Math.floor(n))
          .slice(0, 60)
      : [];

    const storedSecret = ctx.seatSecrets.get(playerId) ?? null;
    const isVerifiedOwner =
      Boolean(storedSecret) && secretsMatch(storedSecret, providedSecret);

    const reports: Array<NonNullable<ReturnType<typeof generateHandReview>>> =
      [];
    const reportsByHand: Record<
      number,
      NonNullable<ReturnType<typeof generateHandReview>>
    > = {};

    for (const record of heroHands) {
      const safeRecord = {
        ...record,
        players: record.players.map((pl) => {
          if (pl.id === playerId) {
            return {
              ...pl,
              holeCards: isVerifiedOwner || pl.revealed ? pl.holeCards : null,
            };
          }
          return {
            ...pl,
            holeCards: pl.revealed ? pl.holeCards : null,
          };
        }),
      };

      const report = generateHandReview({
        record: safeRecord,
        heroId: playerId,
        startingChips: ctx.state.startingChips,
        profiler: ctx.opponentProfiler,
      });
      if (report) {
        reports.push(report);
        reportsByHand[report.handNumber] = report;
      }
    }

    if (reports.length === 0) {
      res
        .status(400)
        .json({ ok: false, error: "本场记录缺少有效数据，暂无法复盘" });
      return;
    }

    const profilerRead = ctx.opponentProfiler.getOpponentRead(playerId);
    const matchStat = ctx.state.playerStats[playerId];
    const vpipPct =
      profilerRead.handsObserved > 0
        ? Math.round(profilerRead.vpipRate * 100)
        : matchStat && matchStat.handsPlayed > 0
          ? Math.round((matchStat.vpipHands / matchStat.handsPlayed) * 100)
          : null;
    const pfrPct =
      profilerRead.handsObserved > 0
        ? Math.round(profilerRead.pfrRate * 100)
        : null;

    const summary = buildSessionReviewSummary({
      reports,
      bookmarkedHandNumbers,
      vpipPct,
      pfrPct,
    });

    res.json({ ok: true, summary, reportsByHand });
  });

  app.post("/api/rooms", (req, res) => {
    const ip = getClientIp(req);
    const rate = roomCreateLimiter.consume(ip);
    if (!rate.allowed) {
      runtimeMetrics.rateLimitRejections += 1;
      res
        .status(429)
        .json({ error: `创建牌桌过于频繁，请 ${rate.retryAfterSec} 秒后再试` });
      return;
    }
    const creatorId =
      typeof req.headers["x-player-id"] === "string"
        ? req.headers["x-player-id"].trim().slice(0, 48)
        : null;
    const creatorSecret =
      typeof req.headers["x-seat-secret"] === "string"
        ? req.headers["x-seat-secret"].trim().slice(0, 64)
        : null;
    const creatorAuthHeader =
      typeof req.headers.authorization === "string" &&
      req.headers.authorization.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : null;
    const creatorUid = creatorAuthHeader
      ? (authStore.verifySessionToken(creatorAuthHeader)?.uid ?? null)
      : null;
    const {
      tableName,
      roomId,
      smallBlind,
      bigBlind,
      startingChips,
      turnTimeoutSec,
      allowRebuy,
      botAutoReveal,
      botEngine,
      coachMode,
      agentCoachMode,
      gameMode,
      tournamentBaseMinutes,
      squidConfig,
    } = req.body ?? {};
    const created = createCustomRoom({
      tableName,
      roomId,
      smallBlind,
      bigBlind,
      startingChips,
      turnTimeoutSec:
        typeof turnTimeoutSec === "number" ? turnTimeoutSec : undefined,
      allowRebuy: typeof allowRebuy === "boolean" ? allowRebuy : undefined,
      botAutoReveal:
        typeof botAutoReveal === "boolean" ? botAutoReveal : undefined,
      botEngine: botEngine === "agent" ? "agent" : "gto",
      coachMode: typeof coachMode === "boolean" ? coachMode : undefined,
      agentCoachMode:
        typeof agentCoachMode === "boolean" ? agentCoachMode : undefined,
      gameMode: gameMode === "tournament" ? "tournament" : "cash",
      tournamentBaseMinutes:
        typeof tournamentBaseMinutes === "number"
          ? tournamentBaseMinutes
          : undefined,
      squidConfig:
        squidConfig && typeof squidConfig === "object"
          ? (squidConfig as Partial<SquidGameConfig>)
          : undefined,
      creatorId,
      creatorSecret,
      creatorUid,
    });
    if (!created.ok) {
      res.status(429).json({ error: created.error });
      return;
    }
    broadcastRoomsList();
    res.status(201).json({ room: toRoomSummary(created.ctx) });
  });

  app.delete("/api/rooms/:roomId", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ error: "牌桌不存在或已被删除" });
      return;
    }
    const requesterId =
      typeof req.headers["x-player-id"] === "string"
        ? req.headers["x-player-id"].trim().slice(0, 48)
        : null;
    const requesterSecret =
      typeof req.headers["x-seat-secret"] === "string"
        ? req.headers["x-seat-secret"].trim().slice(0, 64)
        : null;
    const requesterAuthHeader =
      typeof req.headers.authorization === "string" &&
      req.headers.authorization.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : null;
    const requesterUid = requesterAuthHeader
      ? (authStore.verifySessionToken(requesterAuthHeader)?.uid ?? null)
      : null;
    const authCheck = canRequesterDeleteRoom(
      ctx,
      requesterId,
      requesterSecret,
      true,
      requesterUid,
    );
    if (!authCheck.ok) {
      res.status(authCheck.status ?? 403).json({ error: authCheck.error });
      return;
    }
    const result = deleteRoomById(id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.get("/api/rooms/:roomId/bot-chat/status", (req, res) => {
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ error: "牌桌不存在" });
      return;
    }
    res.json({ status: getBotChatStatus(ctx) });
  });

  app.post("/api/rooms/:roomId/bot-chat/config", async (req, res) => {
    const ip = getClientIp(req);
    const rate = gtoEvalLimiter.consume(ip);
    if (!rate.allowed) {
      runtimeMetrics.rateLimitRejections += 1;
      res
        .status(429)
        .json({ error: `操作过于频繁，请 ${rate.retryAfterSec} 秒后再试` });
      return;
    }
    const id = normalizeRoomId(req.params.roomId);
    const ctx = rooms.get(id);
    if (!ctx) {
      res.status(404).json({ error: "牌桌不存在" });
      return;
    }

    const requesterId =
      typeof req.headers["x-player-id"] === "string"
        ? req.headers["x-player-id"].trim()
        : null;
    const requesterSecret =
      typeof req.headers["x-seat-secret"] === "string"
        ? req.headers["x-seat-secret"].trim().slice(0, 64)
        : null;

    const seatedPlayer = requesterId
      ? ctx.state.players.find((p) => p.id === requesterId && !p.isBot)
      : null;
    if (!seatedPlayer || !requesterId) {
      res.status(403).json({ error: "仅在座玩家可配置当前牌桌的陪练对话" });
      return;
    }
    const storedSecret = ctx.seatSecrets.get(requesterId) ?? null;
    if (!storedSecret || !secretsMatch(storedSecret, requesterSecret)) {
      res.status(403).json({ error: "座位身份校验失败" });
      return;
    }

    const body = (req.body ?? {}) as {
      enabled?: unknown;
      apiKey?: unknown;
      clearKey?: unknown;
      testConnection?: unknown;
    };

    const nextClearKey = body.clearKey === true;
    const rawKey =
      typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 160) : "";
    const nextEnabled =
      typeof body.enabled === "boolean" ? body.enabled : ctx.botChatEnabled;

    const candidateKey = nextClearKey
      ? process.env.DEEPSEEK_API_KEY?.trim() || null
      : rawKey || getEffectiveDeepSeekKey(ctx);

    if (nextEnabled && !candidateKey) {
      res
        .status(400)
        .json({ error: "启用陪练对话前，请先填入 DeepSeek API Key" });
      return;
    }

    if (body.testConnection === true && candidateKey) {
      try {
        await requestDeepSeekReply({
          apiKey: candidateKey,
          messages: [
            {
              role: "system",
              content: "你是一名德州扑克牌友，只回复一个简短的打招呼表情或词。",
            },
            { role: "user", content: "打个招呼" },
          ],
          timeoutMs: 8000,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "DeepSeek 连通性校验失败",
        });
        return;
      }
    }

    if (nextClearKey) {
      ctx.deepseekApiKey = null;
    } else if (rawKey) {
      ctx.deepseekApiKey = rawKey;
    }

    ctx.botChatEnabled = nextEnabled && Boolean(getEffectiveDeepSeekKey(ctx));
    broadcastBotChatStatus(ctx);
    res.json({ ok: true, status: getBotChatStatus(ctx) });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err instanceof SyntaxError && "body" in err) {
        res.status(400).json({ error: "无效的 JSON 请求体" });
        return;
      }
      next(err);
    },
  );

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = resolveDistDir();
    app.use(express.static(distDir, { maxAge: "1h", index: false }));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 64 * 1024,
    verifyClient: (info, done) => {
      if (!ALLOWED_CORS_ORIGINS) {
        done(true);
        return;
      }
      const origin = info.origin || info.req.headers.origin;
      if (origin && ALLOWED_CORS_ORIGINS.has(origin)) {
        done(true);
        return;
      }
      done(false, 403, "Forbidden Origin");
    },
  });

  wss.on("connection", (ws) => {
    const wsKey = `ws_${crypto.randomBytes(6).toString("hex")}`;
    const session: ClientSession = {
      ws,
      isAlive: true,
      roomId: null,
      playerId: null,
      verifiedUid: null,
      lastChatAt: 0,
      nudgeCooldowns: new Map(),
    };
    sessions.set(ws, session);

    ws.on("pong", () => {
      session.isAlive = true;
    });

    sendJson(ws, { type: "rooms_update", rooms: getRoomSummaries() });
    sendJson(ws, {
      type: "leaderboard_update",
      entries: leaderboard.getRankedList(30),
    });

    ws.on("message", (raw) => {
      session.isAlive = true;
      runtimeMetrics.wsMessagesHandled += 1;
      const wsRate = wsMessageLimiter.consume(wsKey);
      if (!wsRate.allowed) {
        runtimeMetrics.rateLimitRejections += 1;
        sendJson(ws, { type: "error", message: "操作频率过高，请稍后再试" });
        return;
      }

      try {
        let msg: ClientWsMessage;
        try {
          const parsed: unknown = JSON.parse(raw.toString());
          if (
            !parsed ||
            typeof parsed !== "object" ||
            typeof (parsed as { type?: unknown }).type !== "string"
          ) {
            sendJson(ws, { type: "error", message: "无效的消息格式" });
            return;
          }
          msg = parsed as ClientWsMessage;
        } catch {
          sendJson(ws, { type: "error", message: "无效的消息格式" });
          return;
        }

        if (msg.type === "ping") {
          sendJson(ws, { type: "pong" });
          return;
        }

        if (msg.type === "create_room") {
          const created = createCustomRoom({
            tableName:
              typeof msg.tableName === "string" ? msg.tableName : undefined,
            roomId: typeof msg.roomId === "string" ? msg.roomId : undefined,
            smallBlind:
              typeof msg.smallBlind === "number" ? msg.smallBlind : undefined,
            bigBlind:
              typeof msg.bigBlind === "number" ? msg.bigBlind : undefined,
            startingChips:
              typeof msg.startingChips === "number"
                ? msg.startingChips
                : undefined,
            turnTimeoutSec:
              typeof msg.turnTimeoutSec === "number"
                ? msg.turnTimeoutSec
                : undefined,
            allowRebuy:
              typeof msg.allowRebuy === "boolean" ? msg.allowRebuy : undefined,
            botAutoReveal:
              typeof msg.botAutoReveal === "boolean"
                ? msg.botAutoReveal
                : undefined,
            botEngine: msg.botEngine === "agent" ? "agent" : "gto",
            coachMode:
              typeof msg.coachMode === "boolean" ? msg.coachMode : undefined,
            agentCoachMode:
              typeof msg.agentCoachMode === "boolean"
                ? msg.agentCoachMode
                : undefined,
            gameMode: msg.gameMode === "tournament" ? "tournament" : "cash",
            tournamentBaseMinutes:
              typeof msg.tournamentBaseMinutes === "number"
                ? msg.tournamentBaseMinutes
                : undefined,
            squidConfig:
              msg.squidConfig && typeof msg.squidConfig === "object"
                ? msg.squidConfig
                : undefined,
            creatorId: session.playerId,
            creatorUid: session.verifiedUid,
          });
          if (!created.ok) {
            sendJson(ws, { type: "error", message: created.error });
            return;
          }
          broadcastRoomsList();
          return;
        }

        if (msg.type === "delete_room") {
          if (typeof msg.roomId !== "string") {
            sendJson(ws, { type: "error", message: "缺少牌桌编号" });
            return;
          }
          const targetId = normalizeRoomId(msg.roomId);
          const targetCtx = rooms.get(targetId);
          if (!targetCtx) {
            sendJson(ws, { type: "error", message: "牌桌不存在或已被删除" });
            return;
          }
          const authCheck = canRequesterDeleteRoom(
            targetCtx,
            session.playerId,
            null,
            false,
            session.verifiedUid,
          );
          if (!authCheck.ok) {
            sendJson(ws, {
              type: "error",
              message: authCheck.error ?? "无权删除牌桌",
            });
            return;
          }
          const result = deleteRoomById(targetId);
          if (!result.ok) {
            sendJson(ws, {
              type: "error",
              message: result.error ?? "删除牌桌失败",
            });
          }
          return;
        }

        if (msg.type === "join_room") {
          if (
            typeof msg.playerName !== "string" ||
            typeof msg.playerId !== "string"
          ) {
            sendJson(ws, { type: "error", message: "缺少有效的玩家信息" });
            return;
          }
          const cleanName = msg.playerName.trim().slice(0, 18);
          const cleanId = msg.playerId.trim().slice(0, 48);
          if (!cleanName || !cleanId) {
            sendJson(ws, { type: "error", message: "请输入有效的玩家昵称" });
            return;
          }
          if (cleanId.startsWith("bot_")) {
            sendJson(ws, { type: "error", message: "无效的玩家身份标识" });
            return;
          }

          const targetRoomId =
            normalizeRoomId(
              typeof msg.roomId === "string" ? msg.roomId : "CLUB01",
            ) || "CLUB01";
          const ctx = getOrCreateRoom(targetRoomId);
          if (!ctx) {
            sendJson(ws, {
              type: "error",
              message: "当前在线牌桌数量已达上限",
            });
            return;
          }

          const verifiedAccount =
            typeof msg.authToken === "string"
              ? authStore.verifySessionToken(msg.authToken)
              : null;
          const verifiedUid = verifiedAccount?.uid ?? null;
          session.verifiedUid = verifiedUid;

          const incomingSecret =
            typeof msg.seatSecret === "string"
              ? msg.seatSecret.trim().slice(0, 64)
              : "";

          // Deduplicate same authenticated user re-entering from another tab/device with a different playerId
          let existingPlayer = ctx.state.players.find((p) => p.id === cleanId);
          if (!existingPlayer && verifiedUid) {
            const sameAccountSeat = ctx.state.players.find(
              (p) => !p.isBot && ctx.playerUids.get(p.id) === verifiedUid,
            );
            if (sameAccountSeat) {
              const oldId = sameAccountSeat.id;
              const oldKey = `${targetRoomId}:${oldId}`;
              const oldTimer = disconnectTimers.get(oldKey);
              if (oldTimer) {
                clearTimeout(oldTimer);
                disconnectTimers.delete(oldKey);
              }
              for (const other of sessions.values()) {
                if (
                  other !== session &&
                  other.roomId === targetRoomId &&
                  other.playerId === oldId
                ) {
                  other.roomId = null;
                  other.playerId = null;
                  try {
                    other.ws.terminate();
                  } catch {
                    // Ignore already-closed zombie socket
                  }
                }
              }
              if (rebindPlayerIdInTable(ctx.state, oldId, cleanId)) {
                if (ctx.creatorId === oldId) {
                  ctx.creatorId = cleanId;
                  if (incomingSecret) ctx.creatorSecret = incomingSecret;
                }
                ctx.seatSecrets.delete(oldId);
                if (incomingSecret) {
                  ctx.seatSecrets.set(cleanId, incomingSecret);
                }
                ctx.playerUids.delete(oldId);
                ctx.playerUids.set(cleanId, verifiedUid);
                const prevTimeouts = ctx.consecutiveTimeouts.get(oldId);
                ctx.consecutiveTimeouts.delete(oldId);
                if (prevTimeouts !== undefined) {
                  ctx.consecutiveTimeouts.set(cleanId, prevTimeouts);
                }
                const prevDeparted = ctx.departedChips.get(oldId);
                if (prevDeparted !== undefined) {
                  ctx.departedChips.delete(oldId);
                  ctx.departedChips.set(cleanId, prevDeparted);
                }
                existingPlayer = sameAccountSeat;
              }
            }
          }

          if (existingPlayer?.isBot) {
            sendJson(ws, { type: "error", message: "不可接管陪练 AI 座位" });
            return;
          }

          const storedSecret = ctx.seatSecrets.get(cleanId);

          if (existingPlayer) {
            const sameVerifiedOwner =
              Boolean(verifiedUid) &&
              ctx.playerUids.get(cleanId) === verifiedUid;
            if (
              storedSecret &&
              !sameVerifiedOwner &&
              !secretsMatch(storedSecret, incomingSecret)
            ) {
              sendJson(ws, {
                type: "error",
                message: "该座位已被其他会话占用",
              });
              return;
            }
            if (!storedSecret && !sameVerifiedOwner) {
              for (const other of sessions.values()) {
                if (
                  other !== session &&
                  other.ws.readyState === WebSocket.OPEN &&
                  other.roomId === targetRoomId &&
                  other.playerId === cleanId
                ) {
                  sendJson(ws, {
                    type: "error",
                    message: "该玩家已在牌桌在线，请勿重复登录",
                  });
                  return;
                }
              }
            } else {
              for (const other of sessions.values()) {
                if (
                  other !== session &&
                  other.roomId === targetRoomId &&
                  other.playerId === cleanId
                ) {
                  other.roomId = null;
                  other.playerId = null;
                  try {
                    other.ws.terminate();
                  } catch {
                    // Ignore already-closed zombie socket
                  }
                }
              }
              if (sameVerifiedOwner && incomingSecret) {
                ctx.seatSecrets.set(cleanId, incomingSecret);
              }
            }
          }

          if (session.roomId && session.roomId !== targetRoomId) {
            cleanupPlayerFromCurrentRoom(session, true);
          }

          const key = `${targetRoomId}:${cleanId}`;
          const pendingDisconnect = disconnectTimers.get(key);
          if (pendingDisconnect) {
            clearTimeout(pendingDisconnect);
            disconnectTimers.delete(key);
          }

          const lbProfile = leaderboard.getPlayerProfile(
            cleanName,
            verifiedUid,
          );
          let authoritativeAch: AchievementId[];
          let authoritativeDates: AchievementDatesMap;
          let authoritativeStreak: number;

          if (verifiedAccount) {
            authoritativeAch = sanitizeAchievementIds([
              ...verifiedAccount.achievements,
              ...lbProfile.achievements,
            ]);
            authoritativeDates = {
              ...lbProfile.achievementDates,
              ...verifiedAccount.achievementDates,
            };
            authoritativeStreak = Math.max(
              verifiedAccount.currentWinStreak,
              lbProfile.currentWinStreak,
            );
          } else {
            authoritativeAch = sanitizeAchievementIds(lbProfile.achievements);
            authoritativeDates = sanitizeAchievementDates(
              lbProfile.achievementDates,
            );
            authoritativeStreak = lbProfile.currentWinStreak;
          }

          const resolvedAvatar =
            typeof msg.avatar === "string"
              ? sanitizeAvatar(msg.avatar)
              : verifiedAccount?.avatar
                ? sanitizeAvatar(verifiedAccount.avatar)
                : lbProfile.avatar
                  ? sanitizeAvatar(lbProfile.avatar)
                  : "default";
          const incomingEquipped = sanitizeEquippedAchievement(
            msg.equippedAchievement,
          );
          const resolvedEquipped =
            incomingEquipped ??
            verifiedAccount?.equippedAchievement ??
            lbProfile.equippedAchievement;

          let leaderboardDirty = false;
          if (
            leaderboard.syncPlayerAvatar(cleanName, resolvedAvatar, verifiedUid)
          ) {
            leaderboardDirty = true;
          }
          if (
            leaderboard.syncPlayerEquippedAchievement(
              cleanName,
              resolvedEquipped,
              verifiedUid,
            )
          ) {
            leaderboardDirty = true;
          }
          if (leaderboardDirty) {
            broadcastLeaderboard();
          }

          const resolvedLevel = computePlayerLevel({
            achievements: authoritativeAch,
            handsPlayed: Math.max(
              verifiedAccount?.handsPlayed ?? 0,
              lbProfile.handsPlayed,
            ),
            handsWon: Math.max(
              verifiedAccount?.handsWon ?? 0,
              lbProfile.handsWon,
            ),
            points: Math.max(verifiedAccount?.points ?? 1000, lbProfile.points),
            explicitLevel: lbProfile.level,
          }).level;

          const rememberedChips = !ctx.state.allowRebuy
            ? (ctx.departedChips.get(cleanId) ??
              (verifiedUid
                ? ctx.departedChips.get(`uid:${verifiedUid}`)
                : undefined))
            : undefined;

          const res = addPlayerToTable(ctx.state, {
            id: cleanId,
            name: cleanName,
            chips: rememberedChips,
            avatar: resolvedAvatar,
            achievements: authoritativeAch,
            achievementDates: authoritativeDates,
            equippedAchievement: resolvedEquipped,
            winStreak: authoritativeStreak,
            level: resolvedLevel,
          });

          if (!res.ok) {
            sendJson(ws, {
              type: "error",
              message: res.error ?? "无法加入牌桌",
            });
            return;
          }

          if (incomingSecret && !ctx.seatSecrets.has(cleanId)) {
            ctx.seatSecrets.set(cleanId, incomingSecret);
          }
          if (verifiedUid) {
            ctx.playerUids.set(cleanId, verifiedUid);
          }
          const warmStats =
            verifiedAccount?.behaviorStats ?? lbProfile.behaviorStats ?? null;
          if (warmStats) {
            ctx.opponentProfiler.seedPriorFromBehaviorStats(cleanId, warmStats);
          }
          ctx.consecutiveTimeouts.set(cleanId, 0);

          session.roomId = targetRoomId;
          session.playerId = cleanId;
          broadcastRoomState(ctx);
          sendJson(ws, {
            type: "chat_history",
            roomId: ctx.state.roomId,
            messages: ctx.chatHistory,
          });
          sendJson(ws, {
            type: "bot_chat_status",
            roomId: ctx.state.roomId,
            status: getBotChatStatus(ctx),
          });
          broadcastRoomsList();
          return;
        }

        if (msg.type === "leave_room") {
          cleanupPlayerFromCurrentRoom(session, true);
          return;
        }

        if (!session.roomId || !session.playerId) {
          sendJson(ws, { type: "error", message: "请先加入一个牌桌" });
          return;
        }

        const ctx = rooms.get(session.roomId);
        if (!ctx) {
          sendJson(ws, { type: "error", message: "牌桌不存在" });
          return;
        }

        if (msg.type === "update_profile") {
          const seatPlayer = ctx.state.players.find(
            (p) => p.id === session.playerId && !p.isBot,
          );
          if (!seatPlayer) return;
          let changed = false;
          let lbDirty = false;
          if (typeof msg.playerName === "string") {
            const nextName = msg.playerName.trim().slice(0, 18);
            if (nextName && nextName !== seatPlayer.name) {
              seatPlayer.name = nextName;
              changed = true;
            }
          }
          if (typeof msg.avatar === "string") {
            const nextAvatar = sanitizeAvatar(msg.avatar);
            if (nextAvatar !== seatPlayer.avatar) {
              seatPlayer.avatar = nextAvatar;
              changed = true;
              if (
                leaderboard.syncPlayerAvatar(
                  seatPlayer.name,
                  nextAvatar,
                  session.verifiedUid,
                )
              ) {
                lbDirty = true;
              }
            }
          }
          if (msg.equippedAchievement !== undefined) {
            const safeEquipped = sanitizeEquippedAchievement(
              msg.equippedAchievement,
            );
            if (
              safeEquipped &&
              safeEquipped !== seatPlayer.equippedAchievement
            ) {
              seatPlayer.equippedAchievement = safeEquipped;
              changed = true;
              if (
                leaderboard.syncPlayerEquippedAchievement(
                  seatPlayer.name,
                  safeEquipped,
                  session.verifiedUid,
                )
              ) {
                lbDirty = true;
              }
            }
          }
          if (changed) broadcastRoomState(ctx);
          if (lbDirty) broadcastLeaderboard();
          return;
        }

        const isRoomHost =
          !ctx.state.hostId || ctx.state.hostId === session.playerId;

        if (msg.type === "agent_retry") {
          if (typeof msg.botId !== "string") return;
          const requester = ctx.state.players.find(
            (p) => p.id === session.playerId && !p.isBot,
          );
          if (!requester) {
            sendJson(ws, { type: "error", message: "仅牌桌上的真人玩家可重试" });
            return;
          }
          if (ctx.state.botEngine !== "agent" || !ctx.agentManager) {
            sendJson(ws, { type: "error", message: "当前牌桌未启用 Agent 引擎" });
            return;
          }
          const target = ctx.state.players.find(
            (p) => p.id === msg.botId && p.isAgent,
          );
          if (!target) {
            sendJson(ws, { type: "error", message: "找不到该 Agent 牌手" });
            return;
          }
          const res = ctx.agentManager.retry(msg.botId);
          if (!res.ok) {
            sendJson(ws, {
              type: "error",
              message: res.error ?? "重试 Agent 决策失败",
            });
          }
          return;
        }

        if (msg.type === "agent_debug_subscribe") {
          if (typeof msg.enabled !== "boolean") return;
          const wantsEnabled = msg.enabled;
          const debugEnabled =
            Boolean(ctx.agentDebugStore) ||
            Boolean(ctx.agentManager?.isDebugEnabled()) ||
            Boolean(ctx.playerCoachManager?.isDebugEnabled());
          if (wantsEnabled && debugEnabled) {
            ctx.agentDebugSubscribers.add(ws);
            const traces = ctx.agentDebugStore
              ? ctx.agentDebugStore.getTraces()
              : [
                  ...(ctx.agentManager?.getDebugTraces() ?? []),
                  ...(ctx.playerCoachManager?.getDebugTraces() ?? []),
                ].sort((a, b) => a.startedAt - b.startedAt);
            sendJson(ws, {
              type: "agent_debug_snapshot",
              roomId: ctx.state.roomId,
              enabled: true,
              traces,
            });
          } else {
            ctx.agentDebugSubscribers.delete(ws);
            sendJson(ws, {
              type: "agent_debug_snapshot",
              roomId: ctx.state.roomId,
              enabled: false,
              traces: [],
            });
          }
          return;
        }

        if (msg.type === "start_hand") {
          const previewDealer = resolveNextHandSeats(ctx.state).dealerSeatIndex;
          const starter = resolveNextHandStarter(ctx.state, previewDealer);
          if (
            starter.starterPlayerId &&
            starter.starterPlayerId !== session.playerId
          ) {
            sendJson(ws, {
              type: "error",
              message: starter.isDealerControlled
                ? starter.starterPlayerName
                  ? `当前由庄位「${starter.starterPlayerName}」决定是否提前开启下一局`
                  : "当前由庄位决定是否提前开启下一局"
                : "仅房主或庄位可提前开启下一局",
            });
            return;
          }
          autoRebuyBustedBots(ctx.state);
          if (!canStartHand(ctx.state)) {
            sendJson(ws, {
              type: "error",
              message: "至少需要 2 名有筹码的玩家才能开始",
            });
            return;
          }
          ctx.departedContributors = [];
          const started = startNewHandAndPersistSquid(ctx);
          if (!started.ok) {
            sendJson(ws, {
              type: "error",
              message: started.error ?? "无法开始牌局",
            });
            return;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "player_action") {
          if (
            !msg.action ||
            typeof msg.action !== "object" ||
            typeof msg.action.type !== "string"
          ) {
            sendJson(ws, { type: "error", message: "操作格式无效" });
            return;
          }
          if (
            msg.action.type !== "fold" &&
            msg.action.type !== "check" &&
            msg.action.type !== "call" &&
            msg.action.type !== "raise"
          ) {
            sendJson(ws, { type: "error", message: "未知操作类型" });
            return;
          }
          const isTurnActor =
            ctx.state.phase !== "waiting" &&
            ctx.state.phase !== "showdown" &&
            ctx.state.currentTurnPlayerId === session.playerId;
          if (isTurnActor) {
            ctx.opponentProfiler.observeAction(
              ctx.state,
              session.playerId,
              msg.action,
            );
          }
          const res = applyPlayerAction(
            ctx.state,
            session.playerId,
            msg.action,
            Date.now(),
            {
              stepAllIn: true,
            },
          );
          if (!res.ok) {
            sendJson(ws, { type: "error", message: res.error ?? "操作无效" });
            return;
          }
          ctx.consecutiveTimeouts.set(session.playerId, 0);
          broadcastRoomState(ctx);
          return;
        }

        if (msg.type === "reveal_cards") {
          const res = revealPlayerCards(ctx.state, session.playerId);
          if (!res.ok) {
            sendJson(ws, {
              type: "error",
              message: res.error ?? "当前无法亮牌",
            });
            return;
          }
          persistCompletedHandRecord(
            sharedDb,
            ctx.state.roomId,
            ctx.state.handHistory,
            ctx.state.handNumber,
          );
          broadcastRoomState(ctx);
          return;
        }

        if (msg.type === "nudge_player") {
          if (typeof msg.targetPlayerId !== "string") return;
          const sender = ctx.state.players.find(
            (p) => p.id === session.playerId,
          );
          const target = ctx.state.players.find(
            (p) => p.id === msg.targetPlayerId,
          );
          if (!sender || !target || sender.id === target.id) return;

          const now = Date.now();
          for (const [k, ts] of session.nudgeCooldowns.entries()) {
            if (now - ts > 15_000) session.nudgeCooldowns.delete(k);
          }
          const lastAt = session.nudgeCooldowns.get(target.id) ?? 0;
          if (now - lastAt < 3500) {
            sendJson(ws, { type: "error", message: "催促冷却中，请稍后再试" });
            return;
          }
          session.nudgeCooldowns.set(target.id, now);
          const phrase =
            NUDGE_PHRASES[crypto.randomInt(0, NUDGE_PHRASES.length)];
          broadcastRoomNudge(ctx, {
            fromPlayerId: sender.id,
            fromPlayerName: sender.name,
            targetPlayerId: target.id,
            targetPlayerName: target.name,
            message: `${sender.name}：${phrase}`,
            createdAt: now,
          });
          if (target.isBot) {
            if (ctx.state.botEngine === "agent") {
              ctx.agentManager?.onNudge(sender.name, target.id);
            } else {
              scheduleBotChatReaction(ctx, {
                kind: "nudge",
                fromName: sender.name,
                targetBotId: target.id,
              });
            }
          }
          return;
        }

        if (msg.type === "toggle_auto_next") {
          ctx.state.autoNextHandEnabled = Boolean(msg.enabled);
          if (ctx.state.phase === "showdown") {
            const hasFundedHuman = ctx.state.players.some(
              (p) => !p.isBot && p.connected && p.chips > 0,
            );
            const potentialCount = ctx.state.players.filter(
              (p) => p.chips > 0 || p.isBot,
            ).length;
            ctx.state.nextHandAt =
              ctx.state.autoNextHandEnabled && hasFundedHuman && potentialCount >= 2
                ? Date.now() + AUTO_NEXT_HAND_DELAY_MS
                : null;
          }
          broadcastRoomState(ctx);
          return;
        }

        if (msg.type === "add_bot") {
          if (!isRoomHost) {
            sendJson(ws, { type: "error", message: "仅房主可添加陪练" });
            return;
          }
          const added = addSingleBotToRoom(ctx);
          if (!added.ok) {
            sendJson(ws, {
              type: "error",
              message: added.error ?? "无法添加陪练",
            });
            return;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "fill_bots") {
          if (!isRoomHost) {
            sendJson(ws, { type: "error", message: "仅房主可一键补满陪练" });
            return;
          }
          if (
            ctx.state.phase !== "waiting" &&
            ctx.state.phase !== "showdown"
          ) {
            sendJson(ws, {
              type: "error",
              message: "请在本局结束后再一键补满陪练",
            });
            return;
          }
          const targetCount = Math.max(
            2,
            Math.min(9, Math.floor(Number(msg.targetCount) || 6)),
          );
          let addedAny = false;
          while (ctx.state.players.length < targetCount) {
            const added = addSingleBotToRoom(ctx);
            if (!added.ok) break;
            addedAny = true;
          }
          if (addedAny) {
            broadcastRoomState(ctx);
            broadcastRoomsList();
          }
          return;
        }

        if (msg.type === "remove_bot") {
          if (!isRoomHost) {
            sendJson(ws, { type: "error", message: "仅房主可移除陪练" });
            return;
          }
          if (typeof msg.botId !== "string") return;
          const target = ctx.state.players.find(
            (p) => p.id === msg.botId && p.isBot,
          );
          if (!target) return;
          if (target.isAgent) {
            ctx.agentManager?.unregisterBot(target.id);
          }
          removePlayerFromTable(ctx.state, target.id);
          ctx.botStats.delete(target.id);
          ctx.opponentProfiler.resetPlayer(target.id);
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "rebuy") {
          if (!ctx.state.allowRebuy) {
            sendJson(ws, { type: "error", message: "本牌桌已禁止补充筹码" });
            return;
          }
          const ok = rebuyPlayerChips(ctx.state, session.playerId);
          if (!ok) {
            sendJson(ws, {
              type: "error",
              message: "当前筹码已满或本局进行中，暂不可补充",
            });
            return;
          }
          broadcastRoomState(ctx);
          return;
        }

        if (msg.type === "update_squid_settings") {
          if (!isRoomHost) {
            sendJson(ws, { type: "error", message: "仅房主可修改鱿鱼游戏设置" });
            return;
          }
          const res = updateTableSquidConfig(ctx.state, msg.config ?? {}, {
            resetCurrentRound: Boolean(msg.resetCurrentRound),
          });
          if (!res.ok) {
            sendJson(ws, {
              type: "error",
              message: res.error ?? "鱿鱼游戏设置无效",
            });
            return;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "update_blind_settings") {
          if (!isRoomHost) {
            sendJson(ws, { type: "error", message: "仅房主可调整盲注设置" });
            return;
          }
          if (ctx.state.gameMode === "tournament") {
            sendJson(ws, {
              type: "error",
              message: "锦标赛模式盲注由系统按级别自动升级，不能手动调整",
            });
            return;
          }
          const res = updateTableBlindSettings(ctx.state, {
            smallBlind: msg.smallBlind,
            bigBlind: msg.bigBlind,
            manualBlindTarget: msg.manualBlindTarget,
          });
          if (!res.ok) {
            sendJson(ws, {
              type: "error",
              message: res.error ?? "大小盲设置无效",
            });
            return;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "toggle_agent_coach_mode") {
          if (!isRoomHost) {
            sendJson(ws, {
              type: "error",
              message: "仅房主可修改灵魂搭档模式设置",
            });
            return;
          }
          const enabled = Boolean(msg.enabled);
          ctx.state.agentCoachMode = enabled;
          ctx.state.actionLog.unshift(
            enabled
              ? "房主已开启灵魂搭档模式：真人轮到时由玩家侧 Agent 给出中文建议"
              : "房主已关闭灵魂搭档模式",
          );
          if (ctx.state.actionLog.length > 24) {
            ctx.state.actionLog.length = 24;
          }
          if (enabled) {
            ensurePlayerCoachManager(ctx);
          } else if (ctx.playerCoachManager) {
            ctx.playerCoachManager.disposeAll();
            ctx.playerCoachManager = null;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "agent_coach_request") {
          if (!ctx.state.agentCoachMode) {
            sendJson(ws, {
              type: "error",
              message: "当前牌桌未开启灵魂搭档模式",
            });
            return;
          }
          const seated = ctx.state.players.find(
            (p) => p.id === session.playerId && !p.isBot,
          );
          if (!seated) {
            sendJson(ws, { type: "error", message: "仅真人玩家可使用灵魂搭档" });
            return;
          }
          const manager = ensurePlayerCoachManager(ctx);
          const res = manager?.requestManual(seated.id);
          if (!res || !res.ok) {
            sendJson(ws, {
              type: "error",
              message: res?.error ?? "灵魂搭档暂时无法分析",
            });
          }
          return;
        }

        if (msg.type === "toggle_coach_mode") {
          if (!isRoomHost) {
            sendJson(ws, {
              type: "error",
              message: "仅房主可修改教练模式设置",
            });
            return;
          }
          ctx.state.coachMode = Boolean(msg.enabled);
          ctx.state.actionLog.unshift(
            ctx.state.coachMode
              ? "房主已开启教练模式：轮到你时显示当前 GTO 选项"
              : "房主已关闭教练模式",
          );
          if (ctx.state.actionLog.length > 24) {
            ctx.state.actionLog.length = 24;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "toggle_bot_auto_reveal") {
          if (!isRoomHost) {
            sendJson(ws, {
              type: "error",
              message: "仅房主可修改 AI 陪练自动亮牌设置",
            });
            return;
          }
          ctx.state.botAutoReveal = Boolean(msg.enabled);
          if (ctx.state.botAutoReveal && ctx.state.phase === "showdown") {
            if (revealAllBotCardsInShowdown(ctx.state)) {
              persistCompletedHandRecord(
                sharedDb,
                ctx.state.roomId,
                ctx.state.handHistory,
                ctx.state.handNumber,
              );
            }
          }
          ctx.state.actionLog.unshift(
            ctx.state.botAutoReveal
              ? "房主已开启：一局结束后 AI 陪练自动亮牌"
              : "房主已关闭：下局起 AI 陪练按常规隐藏未摊底牌",
          );
          if (ctx.state.actionLog.length > 24) {
            ctx.state.actionLog.length = 24;
          }
          broadcastRoomState(ctx);
          broadcastRoomsList();
          return;
        }

        if (msg.type === "send_chat") {
          if (typeof msg.text !== "string") return;
          const now = Date.now();
          if (now - session.lastChatAt < 350) {
            return;
          }
          const player = ctx.state.players.find(
            (p) => p.id === session.playerId,
          );
          if (!player) return;

          const cleanText = sanitizeChatText(msg.text);
          if (!cleanText) return;

          session.lastChatAt = now;
          const chatMsg: ChatMessage = {
            id: `chat_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
            roomId: ctx.state.roomId,
            playerId: player.id,
            playerName: player.name,
            text: cleanText,
            createdAt: now,
          };
          ctx.chatHistory = appendChatHistory(
            ctx.chatHistory,
            chatMsg,
            MAX_CHAT_HISTORY,
          );
          broadcastRoomChat(ctx, chatMsg);
          if (ctx.state.botEngine === "agent") {
            ctx.agentManager?.onHumanChat(player.id, player.name, cleanText);
          } else {
            scheduleBotChatReaction(ctx, {
              kind: "player_chat",
              senderName: player.name,
              text: cleanText,
            });
          }
        }
      } catch (err) {
        console.error("[WS Message Error]", err);
        sendJson(ws, { type: "error", message: "请求处理异常，请重试" });
      }
    });

    ws.on("close", () => {
      sessions.delete(ws);
      detachAgentDebugSubscriber(ws);
      cleanupPlayerFromCurrentRoom(session, false);
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const [ws, session] of sessions.entries()) {
      if (!session.isAlive) {
        try {
          ws.terminate();
        } catch {
          // Ignore already closed
        }
        continue;
      }
      session.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch {
          // Ignore ping error
        }
      }
    }
  }, 15_000);

  const gcInterval = setInterval(
    () => {
      const now = Date.now();
      authStore.pruneExpiredOtps(now);
      const toDelete: string[] = [];
      for (const [rid, ctx] of rooms.entries()) {
        if (ctx.isDefault || rid === "CLUB01") continue;
        const hasHuman = ctx.state.players.some((p) => !p.isBot && p.connected);
        if (!hasHuman && now - ctx.lastActivityAt > EMPTY_ROOM_IDLE_TTL_MS) {
          toDelete.push(rid);
        }
      }
      for (const rid of toDelete) {
        deleteRoomById(rid);
      }
    },
    5 * 60 * 1000,
  );

  const turnWatchdogInterval = setInterval(() => {
    const now = Date.now();
    for (const ctx of rooms.values()) {
      const { state } = ctx;
      if (shouldTurnWatchdogAct(state, now)) {
        const turnPlayer = state.players.find(
          (p) => p.id === state.currentTurnPlayerId,
        );
        if (!turnPlayer) continue;
        if (turnPlayer.isAgent) continue;
        const canCheck = state.currentBet <= turnPlayer.currentBet;
        const timeoutAction = { type: canCheck ? "check" : "fold" } as const;
        ctx.opponentProfiler.observeAction(state, turnPlayer.id, timeoutAction);
        const res = applyPlayerAction(
          state,
          turnPlayer.id,
          timeoutAction,
          now,
          { stepAllIn: true },
        );
        if (res.ok) {
          if (!turnPlayer.isBot) {
            const strikes =
              (ctx.consecutiveTimeouts.get(turnPlayer.id) ?? 0) + 1;
            ctx.consecutiveTimeouts.set(turnPlayer.id, strikes);
            if (strikes >= AFK_MAX_CONSECUTIVE_TIMEOUTS) {
              for (const s of sessions.values()) {
                if (s.roomId === state.roomId && s.playerId === turnPlayer.id) {
                  sendJson(s.ws, {
                    type: "error",
                    message: `连续 ${AFK_MAX_CONSECUTIVE_TIMEOUTS} 次操作超时，已自动离座`,
                  });
                  cleanupPlayerFromCurrentRoom(s, true);
                  break;
                }
              }
              continue;
            }
          }
          broadcastRoomState(ctx);
        }
      }
    }
  }, 1000);

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(
      `[Velvet Hold'em] Received ${signal}, shutting down gracefully...`,
    );

    clearInterval(heartbeatInterval);
    clearInterval(gcInterval);
    clearInterval(turnWatchdogInterval);

    for (const ctx of rooms.values()) {
      clearRoomTimers(ctx);
    }
    for (const timer of disconnectTimers.values()) {
      clearTimeout(timer);
    }
    disconnectTimers.clear();

    for (const ws of sessions.keys()) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        // Ignore already closed sockets
      }
    }

    const forceExitTimer = setTimeout(() => {
      sharedDb.close();
      process.exit(0);
    }, 8_000);
    forceExitTimer.unref();

    wss.close(() => {
      server.close(() => {
        sharedDb.close();
        clearTimeout(forceExitTimer);
        console.log("[Velvet Hold'em] Shutdown complete.");
        process.exit(0);
      });
    });
  };

  process.once("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.once("SIGINT", () => gracefulShutdown("SIGINT"));

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Velvet Hold'em server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
