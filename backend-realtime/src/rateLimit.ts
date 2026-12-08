export const RATE_LIMIT_MAX_EVENTS = 30;
export const RATE_LIMIT_WINDOW_MS = 10_000;

export type RateLimitResult = {
  allowed: boolean;
  timestamps: readonly number[];
  retryAfterMs?: number;
};

const timestampsBySocket = new Map<string, readonly number[]>();

export function consumeRateLimit(
  timestamps: readonly number[],
  nowMs: number,
  maxEvents = RATE_LIMIT_MAX_EVENTS,
  windowMs = RATE_LIMIT_WINDOW_MS,
): RateLimitResult {
  const activeTimestamps = timestamps.filter((timestamp) => timestamp > nowMs - windowMs);
  if (activeTimestamps.length >= maxEvents) {
    const oldestTimestamp = activeTimestamps[0];
    return {
      allowed: false,
      timestamps: activeTimestamps,
      retryAfterMs: oldestTimestamp === undefined
        ? windowMs
        : Math.max(0, oldestTimestamp + windowMs - nowMs),
    };
  }

  return {
    allowed: true,
    timestamps: [...activeTimestamps, nowMs],
  };
}

export function consumeSocketRateLimit(socketId: string, nowMs = Date.now()): RateLimitResult {
  const result = consumeRateLimit(timestampsBySocket.get(socketId) ?? [], nowMs);
  timestampsBySocket.set(socketId, result.timestamps);
  return result;
}

export function clearSocketRateLimit(socketId: string): boolean {
  return timestampsBySocket.delete(socketId);
}
