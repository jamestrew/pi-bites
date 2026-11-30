import { resolve } from "node:path";

const MIN_YIELD_TIME_MS = 250;
const MAX_YIELD_TIME_MS = 30_000;
const MAX_EXEC_YIELD_TIME_MS = 30_000;
export const DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS = 300_000;

export function resolveWorkdir(baseCwd: string, workdir?: string): string {
  return workdir ? resolve(baseCwd, workdir) : baseCwd;
}

export function clampExecYieldTime(
  yieldTimeMs: number | undefined,
  fallback: number,
  isInteractive: boolean,
  minNonInteractiveExecYieldTimeMs: number,
  maxYieldTimeMs = MAX_EXEC_YIELD_TIME_MS,
): number {
  const value = Math.min(maxYieldTimeMs, Math.max(MIN_YIELD_TIME_MS, yieldTimeMs ?? fallback));
  return isInteractive
    ? value
    : Math.min(maxYieldTimeMs, Math.max(minNonInteractiveExecYieldTimeMs, value));
}

export function clampWriteYieldTime(
  yieldTimeMs: number | undefined,
  fallback: number,
  isEmptyPoll: boolean,
  minEmptyWriteYieldTimeMs: number,
  maxEmptyWriteYieldTimeMs: number,
): number {
  return isEmptyPoll
    ? Math.min(
        maxEmptyWriteYieldTimeMs,
        Math.max(minEmptyWriteYieldTimeMs, yieldTimeMs ?? fallback),
      )
    : Math.min(MAX_YIELD_TIME_MS, Math.max(MIN_YIELD_TIME_MS, yieldTimeMs ?? fallback));
}
