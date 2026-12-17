import {
  clampThinkingLevel,
  getEnvApiKey,
  getModels,
  getProviders,
  type KnownProvider,
  type Model,
} from '@mariozechner/pi-ai';

export type AgentThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh';

const AGENT_THINKING_LEVELS: AgentThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
];

export const DEFAULT_AGENT_PROVIDER = 'deepseek';
export const DEFAULT_AGENT_MODEL = 'deepseek-v4-flash';
export const DEFAULT_AGENT_THINKING: AgentThinkingLevel = 'medium';
export const DEFAULT_AGENT_CONTEXT_HANDS = 30;
export const DEFAULT_AGENT_MAX_THINK_MS = 0;

export interface AgentBotConfig {
  provider: string;
  modelId: string;
  thinking: AgentThinkingLevel;
  apiKey: string | null;
  contextHands: number;
  showdownReact: boolean;
  maxThinkMs: number;
  debug: boolean;
}

export interface ResolvedAgentRuntime {
  ok: true;
  provider: string;
  modelId: string;
  model: Model<any>;
  thinkingLevel: AgentThinkingLevel;
  apiKey?: string;
  config: AgentBotConfig;
}

export interface FailedAgentRuntime {
  ok: false;
  error: string;
  config: AgentBotConfig;
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseThinking(raw: string | undefined): AgentThinkingLevel {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (
    AGENT_THINKING_LEVELS.includes(normalized as AgentThinkingLevel)
  ) {
    return normalized as AgentThinkingLevel;
  }
  return DEFAULT_AGENT_THINKING;
}

export function isAgentDebugEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return parseBoolEnv(env.AGENT_DEBUG, false);
}

export function loadAgentBotConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentBotConfig {
  const provider = (env.AGENT_BOT_PROVIDER ?? '').trim() || DEFAULT_AGENT_PROVIDER;
  const modelId = (env.AGENT_BOT_MODEL ?? '').trim() || DEFAULT_AGENT_MODEL;
  const explicitKey = (env.AGENT_BOT_API_KEY ?? '').trim();
  return {
    provider,
    modelId,
    thinking: parseThinking(env.AGENT_BOT_THINKING),
    apiKey: explicitKey || null,
    contextHands: parseIntEnv(
      env.AGENT_BOT_CONTEXT_HANDS,
      DEFAULT_AGENT_CONTEXT_HANDS,
      1,
      500,
    ),
    showdownReact: parseBoolEnv(env.AGENT_BOT_SHOWDOWN_REACT, true),
    maxThinkMs: parseIntEnv(
      env.AGENT_MAX_THINK_MS,
      DEFAULT_AGENT_MAX_THINK_MS,
      0,
      24 * 60 * 60 * 1000,
    ),
    debug: isAgentDebugEnabled(env),
  };
}

export function resolveAgentRuntime(
  config: AgentBotConfig = loadAgentBotConfig(),
): ResolvedAgentRuntime | FailedAgentRuntime {
  const providers = getProviders();
  if (!providers.includes(config.provider as KnownProvider)) {
    return {
      ok: false,
      error: `未知的 LLM 提供商「${config.provider}」。可用提供商：${providers.join(', ')}`,
      config,
    };
  }

  const models = getModels(config.provider as KnownProvider) as Model<any>[];
  const model = models.find((m) => m.id === config.modelId);
  if (!model) {
    const available = models.map((m) => m.id).join(', ') || '（无）';
    return {
      ok: false,
      error: `提供商「${config.provider}」下找不到模型「${config.modelId}」。可用模型：${available}`,
      config,
    };
  }

  const thinkingLevel = clampThinkingLevel(
    model,
    config.thinking,
  ) as AgentThinkingLevel;
  const apiKey =
    config.apiKey?.trim() ||
    getEnvApiKey(config.provider as KnownProvider)?.trim() ||
    undefined;

  return {
    ok: true,
    provider: config.provider,
    modelId: config.modelId,
    model,
    thinkingLevel,
    apiKey,
    config,
  };
}

export function validateAgentBotStartup(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedAgentRuntime | FailedAgentRuntime {
  const runtime = resolveAgentRuntime(loadAgentBotConfig(env));
  if (!runtime.ok) {
    console.error(`[AgentPlayer] 配置错误：${runtime.error}`);
  }
  return runtime;
}

export function describeAgentBotHealth(
  env: NodeJS.ProcessEnv = process.env,
): {
  provider: string;
  model: string;
  thinking: string;
  configured: boolean;
  debug: boolean;
  contextHands: number;
  showdownReact: boolean;
  maxThinkMs: number;
} {
  const config = loadAgentBotConfig(env);
  const runtime = resolveAgentRuntime(config);
  const apiKey =
    runtime.ok
      ? runtime.apiKey
      : config.apiKey ||
        getEnvApiKey(config.provider as KnownProvider)?.trim() ||
        undefined;
  return {
    provider: config.provider,
    model: config.modelId,
    thinking: runtime.ok ? runtime.thinkingLevel : config.thinking,
    configured: Boolean(apiKey) && runtime.ok,
    debug: config.debug,
    contextHands: config.contextHands,
    showdownReact: config.showdownReact,
    maxThinkMs: config.maxThinkMs,
  };
}
