// ============================================================================
// UPIPay — Input Validation (Security-Hardened)
// ============================================================================
// All user input is validated before any API call or QR generation.
// Prevents injection, amount manipulation, replay, and URL-based attacks.

import type { UPIPayConfig, CreatePaymentRequest, CreateRefundRequest, Provider, Environment } from '../types.js';
import { validateOrderId, validateQRRequest, MAX_AMOUNT_RUPEES } from '@upipay/qr';
import { InvalidConfigError } from '../errors.js';

export { validateOrderId, validateQRRequest };

const VALID_PROVIDERS: ReadonlySet<Provider> = new Set(['phonepe', 'phonepe-v2', 'paytm']);

const REQUIRED_CREDENTIALS: Record<Provider, readonly string[]> = {
  phonepe: ['merchantId', 'saltKey', 'saltIndex'],
  'phonepe-v2': ['clientId', 'clientSecret', 'clientVersion'],
  paytm: ['merchantId', 'merchantKey'],
};

// Placeholder values that developers might accidentally leave in
const PLACEHOLDER_PATTERNS = /^(your_|test_|xxx|placeholder|change_me|TODO|FIXME)/i;

// Dangerous URL schemes
const DANGEROUS_SCHEMES = /^(javascript|data|vbscript|file):/i;

// Amount limits (in paise) — derived from @upipay/qr MAX_AMOUNT_RUPEES (SSOT)
const MIN_AMOUNT_PAISE = 100;                        // ₹1
const MAX_AMOUNT_PAISE = MAX_AMOUNT_RUPEES * 100;    // ₹10,00,000 (10 Lakh)

// Salt Index: must be a simple numeric string
const SALT_INDEX_PATTERN = /^\d{1,4}$/;

// ─── Config Validation ───────────────────────────────────────────────

/** Validate UPIPay config. Throws InvalidConfigError on invalid input. */
export function validateConfig(config: UPIPayConfig): void {
  if (!config.provider || !VALID_PROVIDERS.has(config.provider)) {
    throw new InvalidConfigError(
      `Invalid provider "${config.provider}". Must be: ${[...VALID_PROVIDERS].join(', ')}`,
    );
  }

  const validEnvs: readonly Environment[] = ['sandbox', 'production'];
  if (!config.environment || !validEnvs.includes(config.environment)) {
    throw new InvalidConfigError(`Invalid environment "${config.environment}". Must be: sandbox, production`);
  }

  if (!config.credentials || typeof config.credentials !== 'object' || Array.isArray(config.credentials)) {
    throw new InvalidConfigError('credentials is required', config.provider);
  }

  for (const key of REQUIRED_CREDENTIALS[config.provider]) {
    const val = config.credentials[key];
    if (!val || typeof val !== 'string' || val.trim() === '') {
      throw new InvalidConfigError(`Missing credential: "${key}" is required for ${config.provider}`, config.provider);
    }
    // Detect placeholder/dummy credentials (trim so leading spaces cannot bypass anchor)
    if (PLACEHOLDER_PATTERNS.test(val.trim())) {
      throw new InvalidConfigError(
        `Credential "${key}" appears to be a placeholder ("${val.trim().slice(0, 10)}..."). Use real credentials from your PSP dashboard.`,
        config.provider,
      );
    }
  }

  // Provider-specific format constraints
  if (config.provider === 'paytm') {
    validatePaytmMerchantKey(config.credentials['merchantKey']!);
  }

  if (config.provider === 'phonepe') {
    validateSaltIndex(config.credentials['saltIndex']!);
  }

  // Validate timeout if provided (check Number.isFinite so NaN cannot bypass range bounds)
  if (config.options?.timeout !== undefined) {
    const timeout = config.options.timeout;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 1000 || timeout > 120000) {
      throw new InvalidConfigError('timeout must be between 1000ms and 120000ms');
    }
  }
}

// ─── Payment Request Validation ──────────────────────────────────────

/** Validate a payment creation request. */
export function validatePaymentRequest(req: CreatePaymentRequest, env: Environment): void {
  // Amount validation
  if (!req.amount || typeof req.amount !== 'number' || !Number.isInteger(req.amount) || req.amount <= 0) {
    throw new InvalidConfigError('amount must be a positive integer (paise). For ₹500, use 50000');
  }
  if (req.amount < MIN_AMOUNT_PAISE) {
    throw new InvalidConfigError(`amount must be at least ${MIN_AMOUNT_PAISE} paise (₹${MIN_AMOUNT_PAISE / 100})`);
  }
  if (req.amount > MAX_AMOUNT_PAISE) {
    throw new InvalidConfigError(`amount exceeds maximum of ${MAX_AMOUNT_PAISE} paise (₹${MAX_AMOUNT_PAISE / 100})`);
  }

  // Order ID validation (prevents injection attacks)
  validateOrderId(req.orderId);

  // Phone validation — normalize first so valid 10-digit numbers starting with "91"
  // (e.g. 9123456789) are not corrupted by stripping the prefix unconditionally.
  if (typeof req.customerPhone !== 'string' || !/^[6-9]\d{9}$/.test(normalizePhoneNumber(req.customerPhone))) {
    throw new InvalidConfigError('customerPhone must be a valid 10-digit Indian mobile number');
  }

  // URL validation
  if (!req.callbackUrl || typeof req.callbackUrl !== 'string') {
    throw new InvalidConfigError('callbackUrl is required for webhook notifications');
  }
  if (!req.redirectUrl || typeof req.redirectUrl !== 'string') {
    throw new InvalidConfigError('redirectUrl is required for post-payment redirect');
  }
  validateUrl(req.callbackUrl, 'callbackUrl', env);
  validateUrl(req.redirectUrl, 'redirectUrl', env);

  // Email validation (if provided) — linear-time check to prevent polynomial ReDoS
  if (req.customerEmail !== undefined && req.customerEmail !== '') {
    if (typeof req.customerEmail !== 'string' || !isValidEmail(req.customerEmail)) {
      throw new InvalidConfigError('customerEmail is not a valid email address');
    }
  }
}

// ─── Refund Request Validation ───────────────────────────────────────

/** Validate a refund request. Throws InvalidConfigError on invalid input. */
export function validateRefundRequest(req: CreateRefundRequest, env: Environment): void {
  validateOrderId(req.originalOrderId);
  validateOrderId(req.refundId);

  if (typeof req.amount !== 'number' || !Number.isInteger(req.amount) || req.amount <= 0) {
    throw new InvalidConfigError('refund amount must be a positive integer (paise)');
  }
  if (req.amount > MAX_AMOUNT_PAISE) {
    throw new InvalidConfigError(`refund amount exceeds maximum of ${MAX_AMOUNT_PAISE} paise (₹${MAX_AMOUNT_PAISE / 100})`);
  }

  if (req.callbackUrl !== undefined && req.callbackUrl !== '') {
    if (typeof req.callbackUrl !== 'string') {
      throw new InvalidConfigError('callbackUrl must be a valid URL string');
    }
    validateUrl(req.callbackUrl, 'callbackUrl', env);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────

/** Linear-time email syntax check (immune to ReDoS, enforces RFC 5321 254-char cap). */
function isValidEmail(email: string): boolean {
  if (email.length > 254 || /\s/.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

/** Validate a URL — blocks dangerous/non-HTTP schemes and enforces HTTPS in production */
function validateUrl(url: string, fieldName: string, env: Environment): void {
  // Trim before testing so whitespace-padded schemes do not bypass the regex anchor.
  const trimmedUrl = url.trim();
  if (DANGEROUS_SCHEMES.test(trimmedUrl)) {
    throw new InvalidConfigError(`${fieldName} contains a dangerous URL scheme. Only http:// and https:// are allowed`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    throw new InvalidConfigError(`${fieldName} must be a valid http:// or https:// URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new InvalidConfigError(`${fieldName} contains a dangerous URL scheme. Only http:// and https:// are allowed`);
  }
  if (env === 'production' && parsed.protocol !== 'https:') {
    throw new InvalidConfigError(`${fieldName} must use HTTPS in production`);
  }
}

// ─── Shared Validators ─────────────────────────────────────────────────

/** Validate that a PhonePe saltIndex is a simple numeric string (e.g. "1"). */
export function validateSaltIndex(saltIndex: string): void {
  if (typeof saltIndex !== 'string' || !SALT_INDEX_PATTERN.test(saltIndex)) {
    throw new InvalidConfigError('saltIndex must be a numeric string (e.g., "1")', 'phonepe');
  }
}

/** Validate that a Paytm merchantKey is at least 16 characters (required for AES-128-CBC). */
export function validatePaytmMerchantKey(merchantKey: string): void {
  if (typeof merchantKey !== 'string' || merchantKey.length < 16) {
    throw new InvalidConfigError(
      `Paytm merchantKey must be at least 16 characters. Received ${typeof merchantKey === 'string' ? merchantKey.length : 0} characters.`,
      'paytm',
    );
  }
}

/**
 * Normalize an Indian phone number to a pure 10-digit numeric string.
 * Strips the country code prefix (+91 / 091), spaces, hyphens, and other
 * formatting characters so the value is safe for PSP API payloads.
 */
export function normalizePhoneNumber(phone: string): string {
  const digits = phone.replace(/[^\d]/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 13 && digits.startsWith('091')) {
    return digits.slice(3);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}
