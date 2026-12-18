// ============================================================================
// UPIPay — Logger with Secret Masking
// ============================================================================

import type { LogLevel, UPIPayOptions } from '../types.js';

const SENSITIVE_KEYS = new Set([
  'saltkey', 'merchantkey', 'secret', 'password', 'token', 'apikey', 'salt',
  'authorization', 'accesstoken', 'refreshtoken', 'bearertoken',
  'signature', 'xverify', 'checksum', 'checksumhash', 'cookie', 'credential',
  'clientsecret', 'webhookpassword',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSensitive(key: string): boolean {
  const k = key.toLowerCase().replace(/[_\-.\s]/g, '');
  return SENSITIVE_KEYS.has(k)
    || k.includes('secret')
    || k.includes('password')
    || k.includes('key')
    || k.includes('token')
    || k.includes('authorization')
    || k.includes('checksum')
    || k.includes('signature')
    || k.includes('cookie');
}

const FULL_REDACT_SUBSTRINGS = ['authorization', 'cookie', 'password', 'token'];

function mask(key: string, value: string): string {
  const k = key.toLowerCase().replace(/[_\-.\s]/g, '');
  // Fully redact short secrets (including 16-char Paytm AES-128 keys) and bearer/auth/password values
  if (value.length < 24 || FULL_REDACT_SUBSTRINGS.some(s => k.includes(s))) {
    return '***REDACTED***';
  }
  return `${value.slice(0, 2)}${'*'.repeat(Math.min(value.length - 4, 16))}${value.slice(-2)}`;
}

export function maskSecrets(data: unknown, seen = new WeakSet<object>()): unknown {
  if (data === null || data === undefined || typeof data !== 'object') return data;
  if (seen.has(data)) return '[Circular]';
  seen.add(data);

  if (Array.isArray(data)) return data.map(item => maskSecrets(item, seen));

  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (isSensitive(k) && typeof v === 'string') out[k] = mask(k, v);
    else if (typeof v === 'object' && v !== null) out[k] = maskSecrets(v, seen);
    else out[k] = v;
  }
  return out;
}

export class Logger {
  private readonly enabled: boolean;
  private readonly custom?: UPIPayOptions['logger'];

  constructor(options?: UPIPayOptions) {
    this.enabled = options?.debug ?? false;
    this.custom = options?.logger;
  }

  log(level: LogLevel, message: string, data?: Record<string, unknown>): void {
    if (!this.enabled && level !== 'warn' && level !== 'error') return;
    const masked = data ? (maskSecrets(data) as Record<string, unknown>) : undefined;
    if (this.custom) { this.custom(level, message, masked); return; }
    const prefix = `${new Date().toISOString()} [UPIPay]:${level.toUpperCase()}`;
    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    fn(`${prefix} ${message}`, masked ?? '');
  }

  debug(msg: string, data?: Record<string, unknown>) { this.log('debug', msg, data); }
  info(msg: string, data?: Record<string, unknown>) { this.log('info', msg, data); }
  warn(msg: string, data?: Record<string, unknown>) { this.log('warn', msg, data); }
  error(msg: string, data?: Record<string, unknown>) { this.log('error', msg, data); }
}
