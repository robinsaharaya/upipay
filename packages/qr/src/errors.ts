// ============================================================================
// @upipay/qr — Shared Base Errors (Browser & Node.js Safe)
// ============================================================================

/**
 * Base error class for all UPIPay errors.
 */
export class UPIPayError extends Error {
  public readonly code: string;
  public readonly provider?: string;
  public readonly isRetriable: boolean;
  public readonly statusCode?: number;
  public readonly providerCode?: string;
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    options: {
      code?: string;
      provider?: string;
      isRetriable?: boolean;
      statusCode?: number;
      providerCode?: string;
      retryAfterMs?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'UPIPayError';
    this.code = options.code ?? 'UPIPAY_ERROR';
    this.provider = options.provider;
    this.isRetriable = options.isRetriable ?? false;
    this.statusCode = options.statusCode;
    this.providerCode = options.providerCode;
    this.retryAfterMs = options.retryAfterMs;
    if (options.cause !== undefined) {
      (this as Record<string, unknown>)['cause'] = options.cause;
    }
  }
}

/** Invalid configuration or input (missing fields, malformed VPA/orderId, etc.) */
export class InvalidConfigError extends UPIPayError {
  constructor(message: string, provider?: string) {
    super(message, { code: 'INVALID_CONFIG', provider, isRetriable: false });
    this.name = 'InvalidConfigError';
  }
}
