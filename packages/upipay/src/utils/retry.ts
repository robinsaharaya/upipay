// ============================================================================
// UPIPay — Transient Network Failure Recovery
// ============================================================================
// Provides a configurable retry wrapper with exponential back-off and equal
// jitter for outbound PSP API calls. Also parses HTTP `Retry-After` headers
// for safe 429 rate-limit handling.

import { UPIPayError } from '../errors.js';

/** Hard ceiling for honoring upstream `Retry-After` delays (30 seconds). */
const MAX_RETRY_AFTER_MS = 30_000;

export interface RetryOptions {
  /**
   * Total number of attempts including the initial call.
   * @default 3
   */
  maxAttempts?: number;

  /**
   * Base delay in milliseconds for the first retry.
   * Subsequent delays double: baseDelayMs, baseDelayMs * 2, …
   * @default 1000
   */
  baseDelayMs?: number;

  /**
   * Apply bounded equal jitter (`0.5 * delay .. delay`) to avoid synchronized
   * retry storms during upstream PSP outages.
   * @default true
   */
  jitter?: boolean;
}

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into ms.
 * Returns `undefined` when absent or unparseable, and clamps to `[0, 30000]`.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return undefined;
}

/**
 * Executes `fn` and, on retriable failures, re-attempts up to
 * `maxAttempts - 1` additional times with exponential back-off and jitter.
 */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const rawAttempts = Number.isFinite(options.maxAttempts) ? Math.floor(options.maxAttempts!) : 3;
  const maxAttempts = Math.min(10, Math.max(1, rawAttempts));
  const baseDelayMs = Math.max(0, Number.isFinite(options.baseDelayMs) ? options.baseDelayMs! : 1000);
  const useJitter = options.jitter ?? true;

  let attempt = 0;

  while (true) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      const isRetriable = err instanceof UPIPayError ? err.isRetriable : false;

      if (!isRetriable || attempt >= maxAttempts) {
        throw err;
      }

      let delay = baseDelayMs * Math.pow(2, attempt - 1);
      if (err instanceof UPIPayError && err.retryAfterMs !== undefined && Number.isFinite(err.retryAfterMs)) {
        delay = Math.min(Math.max(0, err.retryAfterMs), MAX_RETRY_AFTER_MS);
      } else if (useJitter && delay > 0) {
        delay = delay * (0.5 + Math.random() * 0.5);
      }
      await sleep(delay);
    }
  }
}

/** Resolves after `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
