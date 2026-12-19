import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentDecisionTrace,
  AgentTraceEvent,
  AgentTraceEventKind,
  AgentTraceUsage,
  AgentTrigger,
  PlayerAction,
  ServerWsMessage,
  StreetPhase,
} from '../../src/shared/types';

function jsonClone<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function safePathSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'room';
}

export interface AgentDebugStoreOptions {
  roomId: string;
  /** Base DATA_DIR; when omitted/null traces are memory-only. */
  dataDir?: string | null;
  maxTraces?: number;
  now?: () => number;
  liveEmit?: (message: ServerWsMessage) => void;
  streamFlushMs?: number;
}

export interface BeginTraceInput {
  botId: string;
  botName: string;
  kind?: 'agent' | 'playerCoach';
  trigger: AgentTrigger;
  handNumber: number;
  street: StreetPhase;
  systemPrompt: string;
  observation: string;
  holeCards?: string;
}

export class AgentDebugStore {
  readonly roomId: string;
  private readonly traces: AgentDecisionTrace[] = [];
  private readonly maxTraces: number;
  private readonly dataDir: string | null;
  private readonly now: () => number;
  private readonly liveEmit?: (message: ServerWsMessage) => void;
  private readonly streamFlushMs: number;
  readonly activeHandles = new Set<AgentTraceHandle>();
  private sequence = 0;

  constructor(options: AgentDebugStoreOptions) {
    this.roomId = options.roomId;
    this.dataDir = options.dataDir ?? null;
    this.maxTraces = options.maxTraces ?? 300;
    this.now = options.now ?? (() => Date.now());
    this.liveEmit = options.liveEmit;
    this.streamFlushMs = options.streamFlushMs ?? 100;
  }

  beginTrace(input: BeginTraceInput): AgentTraceHandle {
    this.sequence += 1;
    const trace: AgentDecisionTrace = {
      id: `tr_${this.now().toString(36)}_${this.sequence}_${Math.random()
        .toString(36)
        .slice(2, 7)}`,
      roomId: this.roomId,
      botId: input.botId,
      botName: input.botName,
      ...(input.kind ? { kind: input.kind } : {}),
      trigger: input.trigger,
      handNumber: input.handNumber,
      street: input.street,
      startedAt: this.now(),
      systemPrompt: input.systemPrompt,
      llmContext: [],
      observation: input.observation,
      holeCards: input.holeCards,
      events: [],
    };
    this.traces.push(trace);
    while (this.traces.length > this.maxTraces) {
      this.traces.shift();
    }
    const handle = new AgentTraceHandle(this, trace, {
      streamFlushMs: this.streamFlushMs,
      now: this.now,
    });
    this.activeHandles.add(handle);
    return handle;
  }

  getTraces(): AgentDecisionTrace[] {
    return this.traces.map((trace) => jsonClone(trace));
  }

  /** @internal */
  emitLiveEvent(trace: AgentDecisionTrace, event: AgentTraceEvent): void {
    trace.events.push(event);
    this.liveEmit?.({
      type: 'agent_debug_event',
      roomId: this.roomId,
      traceId: trace.id,
      botId: trace.botId,
      event,
    });
  }

  /** @internal */
  finishTrace(handle: AgentTraceHandle, trace: AgentDecisionTrace): void {
    this.activeHandles.delete(handle);
    trace.endedAt = trace.endedAt ?? this.now();
    this.persistTrace(trace);
    this.liveEmit?.({
      type: 'agent_debug_trace_done',
      roomId: this.roomId,
      trace: jsonClone(trace),
    });
  }

  private persistTrace(trace: AgentDecisionTrace): void {
    if (!this.dataDir) return;
    try {
      const dir = path.join(
        path.resolve(this.dataDir),
        'agent-traces',
        safePathSegment(this.roomId),
      );
      fs.mkdirSync(dir, { recursive: true });
      const date = new Date(trace.startedAt).toISOString().slice(0, 10);
      const file = path.join(dir, `${date}.jsonl`);
      fs.appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    } catch (err) {
      console.error('[AgentDebugStore] 写入 trace 失败:', err);
    }
  }

  dispose(): void {
    for (const handle of [...this.activeHandles]) {
      handle.abort('Agent 已销毁');
    }
    this.activeHandles.clear();
  }
}

export class AgentTraceHandle {
  private readonly store: AgentDebugStore;
  private readonly trace: AgentDecisionTrace;
  private finished = false;
  private pendingStream: {
    kind: 'thinking' | 'text';
    text: string;
  } | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private usageTotals = {
    input: 0,
    output: 0,
    cacheRead: 0,
    costUsd: 0,
  };
  private readonly streamFlushMs: number;
  private readonly now: () => number;

  constructor(
    store: AgentDebugStore,
    trace: AgentDecisionTrace,
    timing: { streamFlushMs: number; now: () => number },
  ) {
    this.store = store;
    this.trace = trace;
    this.streamFlushMs = Math.max(1, timing.streamFlushMs);
    this.now = timing.now;
  }

  get traceId(): string {
    return this.trace.id;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  setObservation(text: string): void {
    if (this.finished) return;
    this.trace.observation = text;
  }

  setHoleCards(text: string | undefined): void {
    if (this.finished || !text) return;
    this.trace.holeCards = text;
  }

  setLlmContext(messages: unknown[]): void {
    if (this.finished) return;
    this.trace.llmContext = jsonClone(messages);
  }

  stream(kind: 'thinking' | 'text', delta: string): void {
    if (this.finished || !delta) return;
    if (this.pendingStream && this.pendingStream.kind !== kind) {
      this.flushStream();
    }
    if (!this.pendingStream) {
      this.pendingStream = { kind, text: '' };
    }
    this.pendingStream.text += delta;
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushStream();
      }, this.streamFlushMs);
      this.flushTimer.unref?.();
    }
  }

  private flushStream(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.pendingStream || !this.pendingStream.text) {
      this.pendingStream = null;
      return;
    }
    const { kind, text } = this.pendingStream;
    this.pendingStream = null;
    if (this.finished) return;
    this.store.emitLiveEvent(this.trace, {
      kind,
      at: this.now(),
      data: { text },
    });
  }

  push(kind: AgentTraceEventKind, data: unknown): void {
    if (this.finished) return;
    if (kind !== 'thinking' && kind !== 'text') {
      this.flushStream();
    }
    this.store.emitLiveEvent(this.trace, {
      kind,
      at: this.now(),
      data,
    });
  }

  addUsage(usage: Partial<AgentTraceUsage>): void {
    this.usageTotals.input += usage.input ?? 0;
    this.usageTotals.output += usage.output ?? 0;
    this.usageTotals.cacheRead += usage.cacheRead ?? 0;
    this.usageTotals.costUsd += usage.costUsd ?? 0;
  }

  recordAction(action: PlayerAction, label?: string): void {
    if (this.finished) return;
    this.trace.finalAction = action;
    this.push('action', { action, label });
  }

  finish(result: {
    error?: string;
    finalAction?: PlayerAction;
    finalText?: string;
    finalLabel?: string;
  } = {}): void {
    if (this.finished) return;
    this.flushStream();
    if (result.finalAction) this.trace.finalAction = result.finalAction;
    if (result.finalText) this.trace.finalText = result.finalText;
    if (result.finalLabel) this.trace.finalLabel = result.finalLabel;
    if (result.error) this.trace.error = result.error;
    const hasUsage =
      this.usageTotals.input > 0 ||
      this.usageTotals.output > 0 ||
      this.usageTotals.cacheRead > 0 ||
      this.usageTotals.costUsd > 0;
    if (hasUsage) {
      const usage: AgentTraceUsage = { ...this.usageTotals };
      this.trace.usage = usage;
      this.push('usage', usage);
    }
    this.finished = true;
    this.store.finishTrace(this, this.trace);
  }

  abort(error: string): void {
    if (this.finished) return;
    this.flushStream();
    this.trace.error = this.trace.error ?? error;
    this.finished = true;
    this.store.finishTrace(this, this.trace);
  }
}
