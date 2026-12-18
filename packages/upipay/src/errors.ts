// ============================================================================
// UPIPay — Custom Errors
// ============================================================================
// Re-exports base errors from @upipay/qr so `instanceof InvalidConfigError`
// and `instanceof UPIPayError` remain consistent across all workspace packages.

import { UPIPayError, InvalidConfigError } from '@upipay/qr';

export { UPIPayError, InvalidConfigError };

/** Payment creation or verification failed */
export class PaymentError extends UPIPayError {
  constructor(
    message: string,
    options: {
      provider?: string;
      isRetriable?: boolean;
      statusCode?: number;
      providerCode?: string;
      retryAfterMs?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message, { code: 'PAYMENT_ERROR', ...options });
    this.name = 'PaymentError';
  }
}

/** Webhook signature verification failed — security event */
export class WebhookVerificationError extends UPIPayError {
  constructor(message: string, provider?: string) {
    super(message, { code: 'WEBHOOK_VERIFICATION_FAILED', provider, isRetriable: false });
    this.name = 'WebhookVerificationError';
  }
}

/** Network error — always retriable */
export class NetworkError extends UPIPayError {
  constructor(message: string, options: { provider?: string; cause?: unknown } = {}) {
    super(message, { code: 'NETWORK_ERROR', isRetriable: true, ...options });
    this.name = 'NetworkError';
  }
}

/** Refund initiation or status check failed */
export class RefundError extends UPIPayError {
  constructor(
    message: string,
    options: {
      provider?: string;
      isRetriable?: boolean;
      statusCode?: number;
      providerCode?: string;
      retryAfterMs?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message, { code: 'REFUND_ERROR', ...options });
    this.name = 'RefundError';
  }
}

/**
 * Wrap unknown fetch/runtime errors into a typed `NetworkError` (retriable)
 * or `PaymentError`. Single source of truth used by all PSP adapters.
 */
export function wrapProviderError(error: unknown, message: string, provider: string): Error {
  if (error instanceof Error) {
    const isNetworkFailure =
      error.name === 'TimeoutError'
      || error.name === 'AbortError'
      || error.message.includes('ECONNREFUSED')
      || error.message.includes('ECONNRESET')
      || error.message.includes('ETIMEDOUT')
      || error.message.includes('ENOTFOUND')
      || (error instanceof TypeError && error.message.toLowerCase().includes('fetch'));
    if (isNetworkFailure) {
      return new NetworkError(`${message}: ${error.message}`, { provider, cause: error });
    }
  }
  return new PaymentError(`${message}: ${(error as Error)?.message ?? 'unknown'}`, { provider, cause: error });
}
