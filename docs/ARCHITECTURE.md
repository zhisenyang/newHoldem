# Velvet Hold'em — System Architecture (Agent & Engineer Reference)

> **Audience**: Software engineers and AI coding agents contributing to Velvet Hold'em.
> **Hardware Invariant**: The entire application — poker engine, GTO v3 + RNR bot AI, Bayesian opponent profiler, 3-tier solver, SQLite WAL persistence, test suite, and Docker image — is **CPU-only by default**. Zero GPU is required for development, CI, testing, or production deployment.

---

## 1. High-Level Topology

Velvet Hold'em runs as a **single-port Node.js 22 service** (`server.ts` compiled to `dist/server.mjs`) that serves:
1. **Static React 19 / Three.js SPA** (`dist/` built by Vite 8).
2. **REST APIs** (`/api/*`) partitioned into modular route registers (`server/http/authRoutes.ts`, `server/http/gtoRoutes.ts`, and room/review endpoints in `server.ts`).
3. **WebSocket Real-Time Table Hub** (`/ws`) handling room membership, betting actions, stepped all-in runouts, chat, nudges, and live broadcasts.
4. **Native SQLite Persistence** (`node:sqlite` `DatabaseSync` in WAL mode, stored under `DATA_DIR/velvet_holdem.sqlite`).

```text
Browser (React 19 + Three.js WebGL / 2D Fallback)
   │  REST (/api/*) + WebSocket (/ws)
   ▼
Express + ws Server (server.ts)
   ├── server/http/authRoutes.ts      Pure Email 6-Digit OTP Auth & Session Revocation
   ├── server/http/gtoRoutes.ts       GTO Workbench, Bayesian Node-Lock, Session Audit, Persona AI
   ├── server/handPersistence.ts      Idempotent Multi-Hand SQLite Replay Persistence
   ├── server/botAi.ts                GTO v3 + Range/Nut Advantage + RNR Safe Exploitation
   ├── server/botAiAdvisor.ts         Optional Async LLM Overlay (1.8s timeout + safety guardrails)
   ├── server/opponentProfiler.ts     Beta-Binomial Bayesian Profiler & RNR Counter-Strategy
   ├── server/gtoSolver.ts            3-Tier CPU Solver (Blueprint / MC / Optional External CPU Binary)
   ├── server/gtoIsomorphism.ts       Suit Isomorphism (22,100 -> 1,755 flops) & LRU Cache
   ├── server/personaAi.ts            Dual-Provider 6-Axis Persona Radar (Gemini / DeepSeek)
   ├── server/handReview.ts           Per-Street Decision Evidence & Review Report Generator
   └── server/db.ts                   Node 22 Native SQLite (WAL) + Idempotent Migrations
```

---

## 2. Shared Game Rules Engine (`src/shared/`)

The deterministic Texas Hold'em state machine lives in `src/shared/` and is shared verbatim by server authority and frontend UI helpers:

- **`src/shared/pokerEngine.ts`**:
  - Cryptographically secure shuffling (`crypto.randomInt` on server).
  - 2–10 seat NLHE betting rounds (`preflop`, `flop`, `turn`, `river`, `showdown`), blind posting, heads-up button rules, WSOP Rule 47 short all-in re-open checks, multi-tier side pot itemization (`computeSidePots`), uncalled bet refunds, dead-money conservation when players leave mid-hand, and stepped all-in runouts.
  - Appends each completed hand to `state.handHistory` via `.push()` (bounded to `MAX_HAND_HISTORY`).
  - `sanitizeTableForPlayer(state, viewerId)` guarantees unrevealed opponent hole cards are stripped before every WS broadcast.
- **`src/shared/handEvaluator.ts`**: Exact 5-of-7 poker hand evaluator used for authoritative showdown payouts.
- **`src/shared/gtoWorkbench.ts`**: Shared frontend-backend TypeScript contract for the 13×13 GTO strategy matrix, 5-tier EV Loss grading, blocker removal, range geometry, and Bayesian Node-Lock workbench.
- **`src/shared/playerInsights.ts`**: 6-axis player radar math (`vpip`, `pfr`, `aggPct`, `cbet`, `showdown`, `discipline`), behavior stat aggregation, and deterministic local persona generation.

---

## 3. Poker AI: GTO v3 + Bayesian Profiling + RNR Safe Exploitation

All core bot decisions execute in **< 5 ms on a single CPU core** with zero external network or GPU dependencies:

### 3.1 GTO v3 Baseline (`server/gtoRanges.ts`, `server/botAi.ts`)
- **Preflop**: 169-hand 6-max & Heads-Up mixed-frequency charts by position (`UTG`, `HJ`, `CO`, `BTN`, `SB`, `BB`) plus `<= 15 BB` Nash push/fold tables.
- **Postflop Evaluator**: Zero-allocation integer 7-card evaluator (`evaluateCardsFast`, verified 100% order-equivalent to `evaluateBestHand` across 1,500 random matchups) powering aggression-weighted Monte Carlo equity (`estimatePostflopEquity`).
- **Structural Heuristics**: Board range advantage & nut advantage (`computeBoardRangeAdvantage`), turn scare-card double barrelling, turn probes when flop checks through, MDF (`P / (P + B)`), river optimal bluff ratio (`B / (P + B)`), blocker scoring, and geometric bet sizing (`((1 + 2*SPR)^(1/k) - 1) / 2`).

### 3.2 Bayesian Opponent Profiling (`server/opponentProfiler.ts`)
- Tracks per-room live session metrics: `VPIP`, `PFR`, `Limp`, `3-Bet`, `Fold-to-3Bet`, `C-Bet`, `Fold-to-CBet`, `Fold-to-Bet`, `WTSD`, `W$SD`, `Turn Barrel`, `AF`, overbets, and showdown bluff evidence.
- Applies **Beta-Binomial / Dirichlet Prior Shrinkage** toward 6-max GTO population priors $\pi_{\text{GTO}}$ with pseudo-count $\kappa$:
  $$\hat{\theta}_{\text{post}} = \frac{\kappa \pi_{\text{GTO}} + c}{\kappa + n}$$
- Classifies 7 live archetypes (`balanced`, `overfolder_nit`, `calling_station`, `maniac_bluffer`, `cbet_spammer`, `fit_or_fold`, `limp_passive`) plus human-readable `leakTags`.
- Supports low-weight prior warm-start (`seedPriorFromBehaviorStats`, capped at 3 pseudo-hands) when known players sit down so live table dynamics always dominate.

### 3.3 Restricted Nash Response (RNR) Safe Exploitation
- Inspired by Johanson, Zinkevich & Bowling (NIPS 2007) and Bard et al. (2013):
  $$\sigma_{\text{RNR}} = (1 - \lambda w)\,\sigma_{\text{GTO}} + \lambda w\,\sigma_{\text{BR}}(\hat{\theta}_{\text{post}})$$
- Safety coefficient $\lambda \in [0.72, 0.95]$ scales smoothly with sample size $n$, keeping bots near GTO on sparse observations while punishing confirmed leaks (e.g., cutting air bluffs & sizing up thin value vs calling stations; widening steals & barrels vs over-folders; slowplaying monsters & hero-calling lighter vs maniacs).

### 3.4 Optional AI Enhancement (`server/botAiAdvisor.ts`, `server/personaAi.ts`, `server/gtoCoach.ts`)
- **Bot Tactical Overlay**: Disabled by default (`AI_BOT_ENHANCEMENT=false`). When enabled with `DEEPSEEK_API_KEY`, only high-leverage postflop pots (`>= 8 BB`) query DeepSeek under a strict `1,800 ms` timeout with legal-action and nuts-protection guardrails; any failure falls back silently to deterministic GTO+RNR.
- **Persona Radar AI**: `POST /api/persona/analyze` supports Google Gemini (`GEMINI_API_KEY`) with automatic fallback to DeepSeek (`DEEPSEEK_API_KEY`) and deterministic local 6-axis radar when no key is set.
- **3-Tier GTO Workbench Solver** (`server/gtoSolver.ts`, `server/gtoIsomorphism.ts`):
  - **Layer 1 (`blueprint`)**: Preflop 169-hand matrices (`< 5 ms`, CPU).
  - **Layer 2 (`heuristic`)**: Suit-isomorphic canonicalized (`22,100 -> 1,755` flops) Monte Carlo + Range/Nut/Blocker engine with 512-entry LRU cache (`< 80 ms`, CPU).
  - **Layer 3 (`texassolver`, optional)**: Spawns an external CPU `console_solver` binary if `TEXASSOLVER_BIN` is configured (`shell: false`, strict card token regex, 4.5s hard timeout). Never required.

---

## 4. Persistence, Auth & Security Boundaries

| Boundary | Enforcement Mechanism |
| :--- | :--- |
| **Guest Play & Room Hosting** | Zero login required to join rooms, create custom rooms (`POST /api/rooms`), or play against GTO bots. |
| **Authentication** | Pure 6-digit email OTP (`POST /api/auth/send-code` + `verify-code`) with 60s resend cooldown, 5-attempt lockout, and HMAC-signed session tokens. Passwordless `POST /api/auth/quick-login` returns HTTP `410`. |
| **Session Revocation** | `POST /api/auth/logout` increments `token_version` in SQLite, immediately invalidating prior tokens. |
| **Room & Seat Ownership** | `X-Player-Id` + `X-Seat-Secret` verified in constant time (`server/roomAuth.ts`) before deleting custom rooms or exposing private Hero hole cards in hand reviews. |
| **Hand Replay Redaction** | `server/db.ts` strips unrevealed hole cards before persisting to `hand_history`. `server/handPersistence.ts` resolves hands by exact `handNumber` and upserts `(room_id, hand_number)` so consecutive hands and post-showdown card reveals persist cleanly without skipping or duplication. |
| **Anti-Spoofing** | Account stats (`points`, `netChips`, `handsPlayed`, `achievements`) are updated authoritatively on server showdown; client `/api/auth/sync-outcome` only syncs avatar preferences. |
| **Rate Limiting** | Sliding-window per-IP limiters (`server/rateLimiter.ts`) guard OTP sends/verifications, room creation, GTO solver calls, Persona AI, and WebSocket message floods. |

---

## 4. LLM Agent Players (`pi-agent-core`)

Rooms can be created with `botEngine: 'agent'` (room creation UI / `POST /api/rooms` / WS `create_room`), keeping the default GTO rooms unchanged. Each Agent bot owns one long-lived `@mariozechner/pi-agent-core` `Agent` whose transcript spans the whole room session, so it remembers previous hands like a human regular.

- **Tools (only two)**:
  - `poker_action` — `fold / check / call / bet / raise / all_in`; validated against `getAvailableActions` (amount = target total on the street), applied through `applyPlayerAction` immediately. It does **not** terminate the LLM loop: the model can still call `table_chat` or output its final reply; the activation ends only when the assistant finishes its final reply (or no-action reminders run out).
  - `table_chat` — public table chat via `table_chat` (sanitized, 40-char limit); no per-activation message cap or artificial spacing by default (unlimited calls, including after `poker_action`).
- **Observation input** (`server/agentPlayer/agentPrompt.ts`): built strictly from `sanitizeTableForPlayer(state, botId)` — own hole cards, board, players/stacks/pot, current-hand action line, legal action ranges, incremental public events and table chat. No GTO advice, equity or pot-odds calculations, and no unrevealed opponent hole cards.
- **Context management** (`server/agentPlayer/agentContext.ts`): each new hand starts with a `【第 N 手开始】` marker in the prompt transcript. `transformContext` trims only at hand boundaries once the transcript exceeds `AGENT_BOT_CONTEXT_HANDS + 5` hands, dropping down to the latest `AGENT_BOT_CONTEXT_HANDS` hands and prepending deterministic one-line hand summaries. Tool calls and their results are never separated; `state.messages` keeps the full history for debugging.
- **Activation** (`server/agentPlayer/agentManager.ts` / `agentPlayer.ts`): one serial task queue per Agent. Turn decisions have no deadline (`turnDeadline = null`, watchdog skips Agent seats) and may call `table_chat` before or after `poker_action`; the seat stays `thinking` until the final assistant reply completes, then flips to `idle`. Off-turn activations (human `@` mention, nudge, showdown for surviving Agents) only allow chat. Turn work preempts queued reactions; stale reactions (>10s) are dropped; Agent chat never triggers other Agents.
- **Failure handling**: no GTO fallback. API errors, thinking timeout (`AGENT_MAX_THINK_MS`) or 3 unanswered reminders leave the hand paused on that Agent's turn with `agentStatus = 'error'` / `agentError`, shown as a red banner + Retry button. Any seated human can send `agent_retry`; the Agent reuses the same transcript and runtime config for another attempt.
- **Debug mode** (`AGENT_DEBUG=true`, local/test only): `AgentDebugStore` keeps the latest 300 `AgentDecisionTrace` records per room, streams prompt/thinking/text/tool/action/usage events over `agent_debug_subscribe`, and appends completed traces to `DATA_DIR/agent-traces/<roomId>/<date>.jsonl`. The client `AgentDebugDrawer` shows per-Agent tabs, timelines, system prompt, trimmed LLM context, observation, thinking stream, tool calls, hole cards, and a dedicated **LLM 最终回复** section (`trace.finalText`, updated from the last non-empty assistant message), with JSON export.
- **Configuration**: `AGENT_BOT_PROVIDER`, `AGENT_BOT_MODEL`, `AGENT_BOT_THINKING`, optional `AGENT_BOT_API_KEY` (falls back to provider env keys), `AGENT_BOT_CONTEXT_HANDS`, `AGENT_BOT_SHOWDOWN_REACT`, `AGENT_MAX_THINK_MS`, `AGENT_DEBUG`. `/api/health` reports the resolved Agent config without the API key.

---

## 5. Tournament Mode

Rooms can be created with `gameMode: 'tournament'` (room creation UI / `POST /api/rooms` / WS `create_room`), independent of the GTO/Agent bot engine choice.

- **Preset**: 50,000 starting stack, 100/200 starting blinds, freezeout (no rebuy), first hand starts the tournament clock. The base level duration is configurable at room creation (default 25 min, 5–60 min); later levels scale proportionally (100%/100%/80%/80%/60%/60%/48%/40%).
- **Blind structure** (`src/shared/tournament.ts`, the single place to edit the schedule):
  | Level | Blinds | Duration |
  |-------|--------|----------|
  | 1 | 100 / 200 | 25 min |
  | 2 | 200 / 400 | 25 min |
  | 3 | 400 / 800 | 20 min |
  | 4 | 1,000 / 2,000 | 20 min |
  | 5 | 2,000 / 4,000 | 15 min |
  | 6 | 4,000 / 8,000 | 15 min |
  | 7 | 10,000 / 20,000 | 12 min |
  | 8+ | 20,000/40,000 then double each level | 10 min |
- **Clock & level advance**: `startNewHand` arms `tournamentLevelEndsAt`; the server schedules a per-room timer (`scheduleTournamentLevelIfNeeded`). When the level expires, `advanceTournamentLevel` updates the level and clock, applies new blinds immediately between hands or queues `pendingBlinds` for the next hand if a hand is in progress, logs the blind increase, and broadcasts state/rooms.
- **UI**: TitleScreen shows the tournament preset/schedule and locks blinds/stack/rebuy; rooms list shows a 锦标赛 badge; table HUD shows level, current/queued blinds, blind-up countdown and next level; table settings modal displays the schedule read-only. Manual blind edits are rejected in tournament mode.


---

## 6. Squid Game Mode (`src/shared/squidGame.ts`)

Squid Game is an optional room-level bounty layer configurable when creating a room or from the host's table settings (🦑 tab), usable alongside cash/tournament rooms and GTO/Agent bots.

- **Config**: enable toggle, mode (`progressive` 多鱿鱼累进 / `classic` 经典 / `standup` 站立), bounty per squid, squid count preset (`n+1`, `n+3`, `2n`, custom), multiplier rule (`flat` / `linear` / `double` capped by maxMultiplier), split-pot rule, multi-squid per player, auto-restart, 7-2 bonus. Mid-round rule changes are snapshotted and queued (`pendingConfig`) unless explicitly resetting the round.
- **Engine hooks** (`pokerEngine.ts`): `startNewHand` syncs/opens squid rounds (`syncSquidRoundOnHandStart`); `finalizeHandReplayAndStats` awards squids to main-pot winners (or all winners by split rule), handles 7-2 bonus, settles zero-sum chip transfers when a round ends (single zero, pool exhausted, leave, manual reset), stores settlement/award/bubble data on the hand replay record, and keeps `squidNetChange`; `removePlayerFromTable` / `rebindPlayerIdInTable` settle or migrate player positions.
- **AI & UI**: GTO bots read `computeSquidPlayerContext` for bubble desperation/hunter pressure; `botChat` comments on squid events; `SeatNode` shows 🦑 squid/泡沫 badges; `PokerTable` shows the squid HUD pill (click to configure), showdown award/settlement/7-2 banners and sound effects; `SquidConfigFields` provides live settlement simulation; `BlindSettingsModal` includes the rules + persistent settlement ledger.
- **Persistence**: completed squid settlements are recorded idempotently in SQLite `squid_settlements` alongside hand history in one transaction, and reloaded into the default room's ledger; client reconnects and room summaries expose squid enabled/mode/bounty/multiplier.


---

## 7. Coach Mode (Live GTO Options)

- **Room switch**: `coachMode` (default off), selectable at room creation or toggled by the host from table settings (`toggle_coach_mode` WS message); room summaries show a 教练 badge.
- **Personalized advice**: `server/coachAdvice.ts` `computeGtoCoachAdvice(state, playerId)` reuses `evaluateGtoSpot` + `resolveGtoPosition` + `getAvailableActions`. It returns advice only when coach mode is on, the hand is active, it is that player's turn, and the player has two hole cards. Server enriches `table_state` per viewer (`ClientTableView.myGtoCoach`); opponents, bots and non-acting players never receive it, and no opponent hidden cards are used.
- **Content**: recommended action + all legal GTO options. Preflop shows exact mixed-strategy frequencies (`raise/call|check/fold` from the GTO charts); postflop shows the deterministic seeded Monte Carlo solver recommendation (same spot gives identical advice across broadcasts), equity, pot odds, suggested sizing and legal raise range.
- **UI**: `GtoCoachPanel` renders above ActionDock when coach mode is on (waiting hint off-turn, recommended option highlighted, frequency chips, sizing/rationale); TitleScreen has a creation checkbox, and table settings has a host-only toggle.


### Player-side Soul Agent (`agentCoachMode` / 灵魂搭档)

- **Room switch**: `agentCoachMode` (default off), selectable in the room creation form (`agent-coach-mode-checkbox`), via REST/WS room creation, or host-only table setting (`toggle_agent_coach_mode`). Room summaries show a 灵魂搭档 badge.
- **Scope**: `server/playerCoach/playerCoachManager.ts` creates one long-lived `PlayerCoachAgent` per seated human while the mode is enabled, synced after every state broadcast: it auto-runs when that human gets the turn using `computePlayerCoachTurnKey`, clears stale views when the turn passes, and tracks public events/hand markers across hands.
- **Non-executing tool**: only `suggest_action` (`fold/check/call/bet/raise/all_in` + target total). It validates against `getAvailableActions` but never calls `applyPlayerAction`; the input is `sanitizeTableForPlayer(state, playerId)`, so opponents' unrevealed hole cards never enter the prompt/context. Like `poker_action`, it does not terminate the LLM loop on success; the agent finishes with a final reply and that reply ends the coach request.
- **Output**: reuses `Agent`/pi-ai with long-lived per-player context (`buildPlayerCoachPrompt` in `playerCoachPrompt.ts`, `mode: 'playerCoach'`). Only concise Chinese decision analysis text is streamed (`agent_coach_text`) and accumulated in `AgentCoachView`; raw thinking deltas never reach the public coach view. The final reply is recorded as `trace.finalText` in debug mode. An error leaves the player's turn untouched with a retry button (`agent_coach_request`, which reuses the same transcript).
- **Debug**: when `AGENT_DEBUG=true`, player-coach traces (`kind: 'playerCoach'`, trigger `turn/manual/retry`) share the room `AgentDebugStore` with Agent bots (snapshot merged, same WS debug stream, same JSONL files). The debug drawer lists the human as 灵魂搭档 and exposes prompt, trimmed LLM context, own hole cards, raw thinking stream, text, tool calls/results, final suggestion and usage; the table 调试 button now appears for `agentCoachMode` rooms too.
- **Client**: `PlayerAgentCoachPanel` (above ActionDock) shows 仅建议 · 不代打, streaming analysis, suggested action label, and 再听一次/重试; table settings includes the host toggle. Player-scoped WS messages: `agent_coach_update` / `agent_coach_text`, `table_state.myAgentCoach` hydrated per viewer.
