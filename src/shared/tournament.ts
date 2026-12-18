import type { RoomGameMode } from './types';

export const TOURNAMENT_STARTING_CHIPS = 50_000;
export const TOURNAMENT_INITIAL_SMALL_BLIND = 100;
export const TOURNAMENT_INITIAL_BIG_BLIND = 200;
export const DEFAULT_TOURNAMENT_BASE_MINUTES = 25;
export const MIN_TOURNAMENT_BASE_MINUTES = 5;
export const MAX_TOURNAMENT_BASE_MINUTES = 60;
export const DEFAULT_TOURNAMENT_BASE_DURATION_SEC =
  DEFAULT_TOURNAMENT_BASE_MINUTES * 60;

export interface TournamentBlindLevel {
  level: number;
  smallBlind: number;
  bigBlind: number;
  durationSec: number;
}

const LEVEL_DURATION_RATIOS = [
  1,
  1,
  0.8,
  0.8,
  0.6,
  0.6,
  0.48,
] as const;
const LATE_LEVEL_DURATION_RATIO = 0.4;

const EARLY_TOURNAMENT_LEVELS: Array<{
  smallBlind: number;
  bigBlind: number;
}> = [
  { smallBlind: 100, bigBlind: 200 },
  { smallBlind: 200, bigBlind: 400 },
  { smallBlind: 400, bigBlind: 800 },
  { smallBlind: 1000, bigBlind: 2000 },
  { smallBlind: 2000, bigBlind: 4000 },
  { smallBlind: 4000, bigBlind: 8000 },
  { smallBlind: 10000, bigBlind: 20000 },
];

function normalizeBaseDuration(baseDurationSec?: number): number {
  const parsed = Number(baseDurationSec);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_TOURNAMENT_BASE_DURATION_SEC;
  }
  const minSec = MIN_TOURNAMENT_BASE_MINUTES * 60;
  const maxSec = MAX_TOURNAMENT_BASE_MINUTES * 60;
  return Math.max(minSec, Math.min(maxSec, Math.round(parsed / 60) * 60));
}

function durationForRatio(baseDurationSec: number, ratio: number): number {
  return Math.max(60, Math.round((baseDurationSec * ratio) / 60) * 60);
}

const MAX_TOURNAMENT_BLIND = 1_000_000_000;

/**
 * Club tournament blind structure scaled by base level duration (default 25 min):
 * L1-L2 100%, L3-L4 80%, L5-L6 60%, L7 48%, L8+ 40% of the base duration.
 * Blind anchors follow 100/200, 200/400, 400/800, 1000/2000, 2000/4000,
 * 4000/8000, 10000/20000, then double every level.
 */
export function getTournamentLevel(
  level: number,
  baseDurationSec: number = DEFAULT_TOURNAMENT_BASE_DURATION_SEC
): TournamentBlindLevel {
  const safeLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  const base = normalizeBaseDuration(baseDurationSec);
  if (safeLevel <= EARLY_TOURNAMENT_LEVELS.length) {
    const preset = EARLY_TOURNAMENT_LEVELS[safeLevel - 1];
    return {
      level: safeLevel,
      smallBlind: preset.smallBlind,
      bigBlind: preset.bigBlind,
      durationSec: durationForRatio(
        base,
        LEVEL_DURATION_RATIOS[safeLevel - 1]
      ),
    };
  }
  const steps = safeLevel - EARLY_TOURNAMENT_LEVELS.length;
  const factor = Math.min(2 ** steps, 1_000_000);
  return {
    level: safeLevel,
    smallBlind: Math.min(MAX_TOURNAMENT_BLIND, 10000 * factor),
    bigBlind: Math.min(MAX_TOURNAMENT_BLIND, 20000 * factor),
    durationSec: durationForRatio(base, LATE_LEVEL_DURATION_RATIO),
  };
}

export function getNextTournamentLevel(
  level: number,
  baseDurationSec: number = DEFAULT_TOURNAMENT_BASE_DURATION_SEC
): TournamentBlindLevel {
  return getTournamentLevel(
    Math.max(1, Math.floor(level)) + 1,
    baseDurationSec
  );
}

export function listTournamentLevels(
  count = 10,
  baseDurationSec: number = DEFAULT_TOURNAMENT_BASE_DURATION_SEC
): TournamentBlindLevel[] {
  const total = Math.max(1, Math.floor(count));
  const levels: TournamentBlindLevel[] = [];
  for (let level = 1; level <= total; level++) {
    levels.push(getTournamentLevel(level, baseDurationSec));
  }
  return levels;
}

export function formatTournamentDuration(durationSec: number): string {
  const safe = Math.max(0, Math.floor(durationSec));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return seconds === 0
    ? `${minutes} 分钟`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function isTournamentMode(mode: RoomGameMode | undefined): boolean {
  return mode === 'tournament';
}
