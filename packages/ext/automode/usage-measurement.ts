function counter(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export interface UsageMeasurement {
  tokens: number | null;
  cost: number | null;
}

/** Provider totals include reasoning and cache sub-buckets already. */
export function measureUsage(value: unknown): UsageMeasurement {
  const usage = value as Record<string, unknown> | undefined;
  const parts = [usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite].map(counter);
  return {
    tokens:
      counter(usage?.totalTokens) ??
      (parts.every((part) => part !== null) ? parts.reduce((a, b) => a + b, 0) : null),
    cost: counter((usage?.cost as { total?: unknown } | undefined)?.total),
  };
}

export function summarizeMeasurements(measurements: readonly (number | null)[]) {
  const present = measurements.filter((value) => value !== null);
  return {
    knownSubtotal: present.length ? present.reduce((sum, value) => sum + value, 0) : null,
    measured: present.length,
    total: measurements.length,
  };
}
