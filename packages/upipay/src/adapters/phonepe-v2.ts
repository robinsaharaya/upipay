// ============================================================================
// UPIPay — PhonePe PG v2 Adapter (OAuth2 Standard Checkout API)
// ============================================================================
// Official PhonePe v2 API:
// - OAuth2 token:  POST /v1/oauth/token (sandbox) | /apis/identity-manager/v1/oauth/token (prod)
// - Create pay:    POST /checkout/v2/pay
// - Order status:  GET  /checkout/v2/order/{merchantOrderId}/status
// - Refund create: POST /payments/v2/refund
// - Refund status: GET  /payments/v2/refund/{merchantRefundId}/status
// - Webhooks:      Authorization header = SHA256(webhookUsername + ":" + webhookPassword)

import type { IPSPAdapter } from '../interfaces/psp-adapter.js';
import type {
  CreatePaymentRequest,
  CreatePaymentResponse,
  PaymentStatusResponse,
  PaymentStatus,
  PaymentMethod,
  PhonePeV2Credentials,
  Environment,
  UPIPayOptions,
  WebhookVerifyOptions,
  WebhookEvent,
  CheckStatusOptions,
  CreateRefundRequest,
  CheckRefundStatusOptions,
  RefundResponse,
  RefundStatus,
} from '../types.js';
import { PaymentError, RefundError, InvalidConfigError, wrapProviderError } from '../errors.js';
import { constantTimeEqual, isTimestampFresh, sha256 } from '../utils/crypto.js';
import { validateOrderId } from '../utils/validation.js';
import { Logger } from '../utils/logger.js';
import { sanitizePspError } from '../utils/sanitize.js';
import { withRetry, parseRetryAfterMs } from '../utils/retry.js';

const API_BASE_URLS = {
  sandbox: 'https://api-preprod.phonepe.com/apis/pg-sandbox',
  production: 'https://api.phonepe.com/apis/pg',
} as const;

const OAUTH_TOKEN_URLS = {
  sandbox: 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token',
  production: 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token',
} as const;

/** Refresh cached OAuth access token 60 seconds before expiry. */
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

/**
 * PhonePe PG v2 OAuth2 adapter (recommended for all new PhonePe merchants).
 *
 * Handles OAuth2 token acquisition, in-memory caching, concurrent-request
 * deduplication, single retry on `401` (expired token), HTTP `429`/`5xx`
 * backoff with jitter, refund status polling, and constant-time webhook
 * `Authorization: SHA256(username:password)` verification.
 */
export class PhonePeV2Adapter implements IPSPAdapter {
  readonly provider = 'phonepe-v2' as const;

  private readonly credentials: PhonePeV2Credentials;
  private readonly baseUrl: string;
  private readonly tokenUrl: string;
  private readonly logger: Logger;
  private readonly timeout: number;

  private cachedToken: CachedToken | null = null;
  private pendingTokenPromise: Promise<string> | null = null;

  constructor(credentials: PhonePeV2Credentials, environment: Environment, options?: UPIPayOptions) {
    if (!credentials.clientId || typeof credentials.clientId !== 'string' || !credentials.clientId.trim()) {
      throw new InvalidConfigError('PhonePe v2 clientId is required', 'phonepe-v2');
    }
    if (!credentials.clientSecret || typeof credentials.clientSecret !== 'string' || !credentials.clientSecret.trim()) {
      throw new InvalidConfigError('PhonePe v2 clientSecret is required', 'phonepe-v2');
    }
    if (!credentials.clientVersion || typeof credentials.clientVersion !== 'string' || !credentials.clientVersion.trim()) {
      throw new InvalidConfigError('PhonePe v2 clientVersion is required', 'phonepe-v2');
    }

    if (!Object.prototype.hasOwnProperty.call(API_BASE_URLS, environment)) {
      throw new InvalidConfigError(`Invalid environment "${String(environment)}". Must be: sandbox, production`, 'phonepe-v2');
    }

    this.credentials = credentials;
    this.baseUrl = API_BASE_URLS[environment];
    this.tokenUrl = OAUTH_TOKEN_URLS[environment];
    this.logger = new Logger(options);
    this.timeout = options?.timeout ?? 30000;
  }

  async createPayment(request: CreatePaymentRequest): Promise<CreatePaymentResponse> {
    this.logger.debug('Creating payment via PhonePe PG v2', { orderId: request.orderId });

    try {
      const body: Record<string, unknown> = {
        merchantOrderId: request.orderId,
        amount: request.amount,
        paymentFlow: {
          type: 'PG_CHECKOUT',
          merchantUrls: {
            redirectUrl: request.redirectUrl,
          },
        },
      };
      if (request.metadata && Object.keys(request.metadata).length > 0) {
        body['metaInfo'] = request.metadata;
      }

      const result = await this.authorizedFetch<PhonePeV2PayResponse>('/checkout/v2/pay', {
        method: 'POST',
        body: JSON.stringify(body),
      }, 'payment');

      const paymentUrl = result.redirectUrl ?? '';
      this.logger.info('PhonePe v2 payment created', { orderId: request.orderId });

      return {
        success: Boolean(paymentUrl),
        paymentUrl,
        orderId: request.orderId,
        providerTransactionId: result.orderId,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof PaymentError) throw error;
      throw wrapProviderError(error, 'Failed to create PhonePe v2 payment', 'phonepe-v2');
    }
  }

  async checkStatus(orderId: string, options?: CheckStatusOptions): Promise<PaymentStatusResponse> {
    validateOrderId(orderId);
    this.logger.debug('Checking payment status via PhonePe PG v2', { orderId });

    return withRetry(
      () => this.fetchOrderStatus(orderId, options),
      { maxAttempts: options?.maxRetries ?? 3, baseDelayMs: options?.retryDelayMs ?? 1000 },
    );
  }

  private async fetchOrderStatus(orderId: string, options?: CheckStatusOptions): Promise<PaymentStatusResponse> {
    try {
      const encodedOrderId = encodeURIComponent(orderId);
      const result = await this.authorizedFetch<PhonePeV2OrderStatusResponse>(
        `/checkout/v2/order/${encodedOrderId}/status?details=false`,
        { method: 'GET' },
        'payment',
      );

      const status = this.mapOrderState(result.state);
      const amount = result.amount ?? 0;
      const latestAttempt = result.paymentDetails?.[result.paymentDetails.length - 1];

      if (options?.expectedAmount !== undefined && status === 'SUCCESS') {
        if (amount !== options.expectedAmount) {
          throw new PaymentError(
            `Amount mismatch: expected ${options.expectedAmount} paise but PSP returned ${amount} paise. Possible payment manipulation.`,
            { provider: 'phonepe-v2', isRetriable: false },
          );
        }
      } else if (options?.expectedAmount === undefined && status === 'SUCCESS') {
        this.logger.warn(
          'checkStatus called without expectedAmount — amount integrity is not being enforced. ' +
          'Pass { expectedAmount: orderAmountInPaise } to protect against underpayment.',
        );
      }

      return {
        success: status === 'SUCCESS',
        status,
        amount,
        orderId: result.merchantOrderId ?? orderId,
        transactionId: latestAttempt?.transactionId ?? result.orderId,
        paymentMethod: this.mapPaymentMode(latestAttempt?.paymentMode, latestAttempt?.rail?.type),
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof PaymentError) throw error;
      throw wrapProviderError(error, 'Failed to check PhonePe v2 payment status', 'phonepe-v2');
    }
  }

  /**
   * Verify a PhonePe PG v2 webhook callback.
   *
   * PhonePe sends an `Authorization` header equal to `SHA256(username + ":" + password)`
   * using the webhook credentials configured in the PhonePe Business Dashboard.
   */
  verifyWebhook(payload: string | Buffer, signature: string, options?: WebhookVerifyOptions): WebhookEvent {
    const { webhookUsername, webhookPassword } = this.credentials;
    if (!webhookUsername || !webhookPassword) {
      this.logger.warn('PhonePe v2 webhook verification FAILED — webhookUsername/webhookPassword not configured');
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }

    if (!signature || typeof signature !== 'string' || signature.length > 512) {
      this.logger.warn('PhonePe v2 webhook verification FAILED — missing or invalid Authorization header');
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }

    try {
      // Protocol-mandated header digest (NOT a stored user password hash):
      // PhonePe PG v2 specifies Authorization = SHA256(username + ":" + password).
      const expectedHash = sha256(`${webhookUsername}:${webhookPassword}`);

      const incoming = signature.trim().replace(/^SHA256\s+/i, '');
      if (!constantTimeEqual(expectedHash.toLowerCase(), incoming.toLowerCase())) {
        this.logger.warn('PhonePe v2 webhook verification FAILED — Authorization hash mismatch');
        return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
      }

      const payloadStr = typeof payload === 'string' ? payload : payload.toString('utf8');
      const parsed = JSON.parse(payloadStr) as PhonePeV2WebhookBody;
      const bodyPayload = parsed.payload ?? {};

      if (options?.enableReplayProtection === true) {
        const latestDetail = bodyPayload.paymentDetails?.[bodyPayload.paymentDetails.length - 1];
        const ts = options.timestamp ?? latestDetail?.timestamp ?? bodyPayload.timestamp;
        if (!ts) {
          this.logger.warn('PhonePe v2 webhook replay protection enabled but no timestamp found');
          return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
        }
        const tolerance = options.timestampToleranceSeconds ?? 300;
        if (!isTimestampFresh(ts, tolerance)) {
          this.logger.warn('PhonePe v2 webhook verification FAILED — stale/replayed timestamp');
          return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
        }
      }

      const eventType = (parsed.event ?? parsed.type ?? '').toUpperCase();
      let status: PaymentStatus = this.mapOrderState(bodyPayload.state);
      if (!bodyPayload.state) {
        if (eventType === 'CHECKOUT.ORDER.COMPLETED' || eventType === 'CHECKOUT_ORDER_COMPLETED') status = 'SUCCESS';
        else if (eventType === 'CHECKOUT.ORDER.FAILED' || eventType === 'CHECKOUT_ORDER_FAILED') status = 'FAILED';
      }

      const latestDetail = bodyPayload.paymentDetails?.[bodyPayload.paymentDetails.length - 1];
      const webhookEvent: WebhookEvent = {
        verified: true,
        status,
        orderId: bodyPayload.merchantOrderId ?? bodyPayload.orderId ?? '',
        transactionId: latestDetail?.transactionId ?? bodyPayload.orderId,
        amount: bodyPayload.amount,
        rawPayload: parsed,
      };

      if (options?.expectedAmount !== undefined) {
        if (webhookEvent.amount === undefined || webhookEvent.amount !== options.expectedAmount) {
          this.logger.warn('PhonePe v2 webhook amount mismatch', {
            expected: String(options.expectedAmount),
            received: String(webhookEvent.amount ?? 'undefined'),
          });
          return { verified: false, status: 'FAILED', orderId: webhookEvent.orderId, rawPayload: payload };
        }
      } else {
        this.logger.warn(
          'verifyWebhook called without expectedAmount — amount integrity is not being enforced. ' +
          'Pass { expectedAmount: orderAmountInPaise } to protect against underpayment.',
        );
      }

      this.logger.debug('PhonePe v2 webhook verified');
      return webhookEvent;
    } catch (error) {
      this.logger.error('PhonePe v2 webhook verification error', { error: (error as Error).message });
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }
  }

  async createRefund(request: CreateRefundRequest): Promise<RefundResponse> {
    this.logger.debug('Initiating refund via PhonePe PG v2', {
      originalOrderId: request.originalOrderId,
      refundId: request.refundId,
    });

    try {
      const result = await this.authorizedFetch<PhonePeV2RefundResponse>('/payments/v2/refund', {
        method: 'POST',
        body: JSON.stringify({
          merchantRefundId: request.refundId,
          originalMerchantOrderId: request.originalOrderId,
          amount: request.amount,
        }),
      }, 'refund');

      const status = this.mapRefundState(result.state);
      this.logger.info('PhonePe v2 refund initiated', { refundId: request.refundId, status });

      return {
        success: status !== 'FAILED',
        status,
        refundId: request.refundId,
        originalOrderId: request.originalOrderId,
        amount: result.amount ?? request.amount,
        providerRefundId: result.refundId,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof RefundError) throw error;
      const wrapped = wrapProviderError(error, 'Failed to initiate PhonePe v2 refund', 'phonepe-v2');
      throw this.toRefundError(wrapped, error);
    }
  }

  async checkRefundStatus(refundId: string, options?: CheckRefundStatusOptions): Promise<RefundResponse> {
    validateOrderId(refundId);
    if (options?.originalOrderId !== undefined) {
      validateOrderId(options.originalOrderId);
    }
    this.logger.debug('Checking refund status via PhonePe PG v2', { refundId });

    return withRetry(
      () => this.fetchRefundStatus(refundId, options),
      { maxAttempts: options?.maxRetries ?? 3, baseDelayMs: options?.retryDelayMs ?? 1000 },
    );
  }

  private async fetchRefundStatus(refundId: string, options?: CheckRefundStatusOptions): Promise<RefundResponse> {
    try {
      const encodedRefundId = encodeURIComponent(refundId);
      const result = await this.authorizedFetch<PhonePeV2RefundResponse>(
        `/payments/v2/refund/${encodedRefundId}/status`,
        { method: 'GET' },
        'refund',
      );

      const status = this.mapRefundState(result.state);
      return {
        success: status === 'SUCCESS',
        status,
        refundId: result.merchantRefundId ?? refundId,
        originalOrderId: result.originalMerchantOrderId ?? options?.originalOrderId ?? '',
        amount: result.amount ?? 0,
        providerRefundId: result.refundId,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof RefundError) throw error;
      const wrapped = wrapProviderError(error, 'Failed to check PhonePe v2 refund status', 'phonepe-v2');
      throw this.toRefundError(wrapped, error);
    }
  }

  // ─── OAuth2 Token Management ───────────────────────────────────────

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - TOKEN_EXPIRY_BUFFER_MS) {
      return this.cachedToken.accessToken;
    }

    if (forceRefresh || !this.pendingTokenPromise) {
      const fetchPromise = this.fetchAccessToken();
      this.pendingTokenPromise = fetchPromise;
      fetchPromise.finally(() => {
        if (this.pendingTokenPromise === fetchPromise) {
          this.pendingTokenPromise = null;
        }
      });
      return fetchPromise;
    }

    return this.pendingTokenPromise;
  }

  private async fetchAccessToken(): Promise<string> {
    const form = new URLSearchParams({
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      client_version: this.credentials.clientVersion,
      grant_type: 'client_credentials',
    });

    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeout),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new PaymentError(
        `PhonePe v2 OAuth error (${response.status}): ${sanitizePspError(errorBody)}`,
        {
          provider: 'phonepe-v2',
          statusCode: response.status,
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
          isRetriable: response.status >= 500 || response.status === 429,
        },
      );
    }

    const tokenData = await response.json() as PhonePeV2TokenResponse;
    if (!tokenData.access_token) {
      throw new PaymentError('PhonePe v2 OAuth response missing access_token', {
        provider: 'phonepe-v2',
        isRetriable: false,
      });
    }

    // expires_at may be returned in seconds or milliseconds epoch; guard against invalid values
    const rawExpiresAt = typeof tokenData.expires_at === 'number' && Number.isFinite(tokenData.expires_at) && tokenData.expires_at > 0
      ? tokenData.expires_at
      : Math.floor(Date.now() / 1000) + 3600;
    const expiresAtMs = rawExpiresAt > 99_999_999_999 ? rawExpiresAt : rawExpiresAt * 1000;

    this.cachedToken = { accessToken: tokenData.access_token, expiresAtMs };
    return tokenData.access_token;
  }

  private async authorizedFetch<T>(
    path: string,
    init: RequestInit,
    errorKind: 'payment' | 'refund',
    retriedAfter401 = false,
  ): Promise<T> {
    const token = await this.getAccessToken(retriedAfter401);
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `O-Bearer ${token}`,
      },
      signal: AbortSignal.timeout(this.timeout),
    });

    if (response.status === 401 && !retriedAfter401) {
      this.logger.warn('PhonePe v2 returned 401 — refreshing OAuth token and retrying once');
      if (this.cachedToken?.accessToken === token) {
        this.cachedToken = null;
      }
      return this.authorizedFetch<T>(path, init, errorKind, true);
    }

    if (!response.ok) {
      const errorBody = await response.text();
      const ErrClass = errorKind === 'refund' ? RefundError : PaymentError;
      throw new ErrClass(
        `PhonePe v2 API error (${response.status}): ${sanitizePspError(errorBody)}`,
        {
          provider: 'phonepe-v2',
          statusCode: response.status,
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
          isRetriable: response.status >= 500 || response.status === 429,
        },
      );
    }

    return await response.json() as T;
  }

  // ─── Mapping Helpers ───────────────────────────────────────────────

  private mapOrderState(state?: string): PaymentStatus {
    switch (state?.toUpperCase()) {
      case 'COMPLETED': return 'SUCCESS';
      case 'FAILED': return 'FAILED';
      case 'PENDING': return 'PENDING';
      default: return 'PENDING';
    }
  }

  private mapRefundState(state?: string): RefundStatus {
    switch (state?.toUpperCase()) {
      case 'COMPLETED': return 'SUCCESS';
      case 'FAILED': return 'FAILED';
      default: return 'PENDING';
    }
  }

  private mapPaymentMode(mode?: string, railType?: string): PaymentMethod {
    const upperMode = mode?.toUpperCase() ?? '';
    const upperRail = railType?.toUpperCase() ?? '';
    if (upperRail === 'UPI' || upperMode.startsWith('UPI')) return 'upi';
    if (upperMode.includes('WALLET') || upperMode === 'PPI') return 'wallet';
    return 'unknown';
  }

  private toRefundError(wrapped: Error, cause: unknown): RefundError {
    const meta = wrapped as { isRetriable?: boolean; statusCode?: number; providerCode?: string; retryAfterMs?: number };
    return new RefundError(wrapped.message, {
      provider: 'phonepe-v2',
      isRetriable: Boolean(meta.isRetriable),
      statusCode: meta.statusCode,
      providerCode: meta.providerCode,
      retryAfterMs: meta.retryAfterMs,
      cause,
    });
  }
}

// ─── Internal Types ──────────────────────────────────────────────────

interface PhonePeV2TokenResponse {
  access_token: string;
  expires_at?: number;
  token_type?: string;
}

interface PhonePeV2PayResponse {
  orderId?: string;
  state?: string;
  expireAt?: number;
  redirectUrl?: string;
}

interface PhonePeV2PaymentDetail {
  transactionId?: string;
  paymentMode?: string;
  timestamp?: number;
  amount?: number;
  state?: string;
  rail?: { type?: string };
}

interface PhonePeV2OrderStatusResponse {
  orderId?: string;
  merchantOrderId?: string;
  state?: string;
  amount?: number;
  paymentDetails?: PhonePeV2PaymentDetail[];
}

interface PhonePeV2RefundResponse {
  refundId?: string;
  merchantRefundId?: string;
  originalMerchantOrderId?: string;
  amount?: number;
  state?: string;
}

interface PhonePeV2WebhookBody {
  event?: string;
  type?: string;
  payload?: {
    orderId?: string;
    merchantOrderId?: string;
    state?: string;
    amount?: number;
    timestamp?: number;
    paymentDetails?: PhonePeV2PaymentDetail[];
  };
}
