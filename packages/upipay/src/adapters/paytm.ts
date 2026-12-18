// ============================================================================
// UPIPay — Paytm Business Adapter (FREE — Zero Commission)
// ============================================================================
// Uses Paytm Business merchant API. Money goes directly to your bank.
// Get your free credentials at: https://business.paytm.com
//
// How it works:
// 1. You create a payment → Paytm returns a transaction token + payment URL
// 2. User pays via UPI on Paytm checkout → money goes to YOUR bank account
// 3. Paytm sends a callback to your server → you verify the checksum
// 4. You can also call the Status API to confirm payment
//
// Cost: ₹0 per transaction (0% MDR on UPI as per govt mandate)

import type { IPSPAdapter } from '../interfaces/psp-adapter.js';
import type {
  CreatePaymentRequest,
  CreatePaymentResponse,
  PaymentStatusResponse,
  PaymentStatus,
  PaymentMethod,
  PaytmCredentials,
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
import { isTimestampFresh, getPaytmParamsString, generatePaytmChecksum, verifyPaytmChecksum, stableStringify } from '../utils/crypto.js';
import { normalizePhoneNumber, validateOrderId, validatePaytmMerchantKey } from '../utils/validation.js';
import { Logger } from '../utils/logger.js';
import { sanitizePspError } from '../utils/sanitize.js';
import { withRetry, parseRetryAfterMs } from '../utils/retry.js';

const BASE_URLS = {
  sandbox: 'https://securestage.paytmpayments.com',
  production: 'https://secure.paytmpayments.com',
} as const;

/**
 * Paytm Business adapter — FREE, zero-commission UPI payments.
 *
 * @example
 * ```typescript
 * import { PaytmAdapter } from 'upipay/paytm';
 *
 * const paytm = new PaytmAdapter(
 *   {
 *     merchantId: process.env.PAYTM_MERCHANT_ID!,
 *     merchantKey: process.env.PAYTM_MERCHANT_KEY!,
 *   },
 *   'sandbox',
 * );
 *
 * const payment = await paytm.createPayment({
 *   amount: 50000,
 *   orderId: 'order_456',
 *   customerPhone: '9876543210',
 *   callbackUrl: 'https://yoursite.com/webhook',
 *   redirectUrl: 'https://yoursite.com/done',
 * });
 * ```
 */
export class PaytmAdapter implements IPSPAdapter {
  readonly provider = 'paytm' as const;

  private readonly credentials: PaytmCredentials;
  private readonly environment: Environment;
  private readonly baseUrl: string;
  private readonly logger: Logger;
  private readonly timeout: number;

  constructor(credentials: PaytmCredentials, environment: Environment, options?: UPIPayOptions) {
    if (!Object.prototype.hasOwnProperty.call(BASE_URLS, environment)) {
      throw new InvalidConfigError(`Invalid environment "${String(environment)}". Must be: sandbox, production`, 'paytm');
    }
    validatePaytmMerchantKey(credentials.merchantKey);
    this.credentials = credentials;
    this.environment = environment;
    this.baseUrl = BASE_URLS[environment];
    this.logger = new Logger(options);
    this.timeout = options?.timeout ?? 30000;
  }

  async createPayment(request: CreatePaymentRequest): Promise<CreatePaymentResponse> {
    this.logger.debug('Creating payment via Paytm Business', { orderId: request.orderId });

    try {
      const amountInRupees = (request.amount / 100).toFixed(2);
      const website = this.credentials.website ?? (this.environment === 'sandbox' ? 'WEBSTAGING' : 'DEFAULT');

      const phone = normalizePhoneNumber(request.customerPhone);

      const body = {
        requestType: 'Payment',
        mid: this.credentials.merchantId,
        websiteName: website,
        orderId: request.orderId,
        txnAmount: {
          value: amountInRupees,
          currency: 'INR',
        },
        userInfo: {
          custId: `CUST_${phone}`,
          mobile: phone,
          ...(request.customerName ? { firstName: request.customerName } : {}),
          ...(request.customerEmail ? { email: request.customerEmail } : {}),
        },
        callbackUrl: request.callbackUrl,
      };

      // Paytm V3 JSON APIs (/initiateTransaction, /v3/order/status, /refund/apply)
      // expect the signature to be computed over the exact JSON string sent for `body`.
      // Embed `bodyString` verbatim in the serialized envelope so key order and bytes
      // sent over the wire match the signed string identically.
      const bodyString = stableStringify(body);
      const signature = generatePaytmChecksum(bodyString, this.credentials.merchantKey);
      const head: Record<string, string> = { signature };
      const rawRequestBody = `{"body":${bodyString},"head":${JSON.stringify(head)}}`;

      const encodedMid = encodeURIComponent(this.credentials.merchantId);
      const encodedOrderId = encodeURIComponent(request.orderId);
      const url = `${this.baseUrl}/theia/api/v1/initiateTransaction?mid=${encodedMid}&orderId=${encodedOrderId}`;

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawRequestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new PaymentError(
          `Paytm API error (${response.status}): ${sanitizePspError(errorBody)}`,
          {
            provider: 'paytm',
            statusCode: response.status,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
            isRetriable: response.status >= 500 || response.status === 429,
          },
        );
      }

      const result = await response.json() as PaytmInitResponse;
      const txnToken = result?.body?.txnToken;

      // Build the payment page URL
      const paymentUrl = txnToken
        ? `${this.baseUrl}/theia/api/v1/showPaymentPage?mid=${encodedMid}&orderId=${encodedOrderId}&txnToken=${encodeURIComponent(txnToken)}`
        : '';

      this.logger.info('Payment created successfully', { orderId: request.orderId });

      return {
        success: result?.body?.resultInfo?.resultStatus === 'S',
        paymentUrl,
        orderId: request.orderId,
        providerTransactionId: undefined,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof PaymentError) throw error;
      throw wrapProviderError(error, 'Failed to create payment', 'paytm');
    }
  }

  async checkStatus(orderId: string, options?: CheckStatusOptions): Promise<PaymentStatusResponse> {
    validateOrderId(orderId);
    this.logger.debug('Checking payment status via Paytm', { orderId });

    return withRetry(
      () => this.fetchStatus(orderId, options),
      { maxAttempts: options?.maxRetries ?? 3, baseDelayMs: options?.retryDelayMs ?? 1000 },
    );
  }

  private async fetchStatus(orderId: string, options?: CheckStatusOptions): Promise<PaymentStatusResponse> {
    try {
      const body = {
        mid: this.credentials.merchantId,
        orderId,
      };

      // V3 status endpoint expects JSON-body-based signature over exact wire bytes
      const bodyString = stableStringify(body);
      const signature = generatePaytmChecksum(bodyString, this.credentials.merchantKey);
      const rawRequestBody = `{"body":${bodyString},"head":${JSON.stringify({ signature })}}`;

      const response = await fetch(`${this.baseUrl}/v3/order/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawRequestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new PaymentError(
          `Paytm status API error (${response.status}): ${sanitizePspError(errorBody)}`,
          {
            provider: 'paytm',
            statusCode: response.status,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
            isRetriable: response.status >= 500 || response.status === 429,
          },
        );
      }

      const result = await response.json() as PaytmStatusResponse;
      const status = this.mapStatus(result?.body?.resultInfo?.resultStatus);

      // Paytm returns resultStatus 'TXN_SUCCESS' for completed payments.
      // Map this to a boolean so callers do not need to inspect the raw response.
      const isSuccess = result?.body?.resultInfo?.resultStatus === 'TXN_SUCCESS' || result?.body?.resultInfo?.resultStatus === 'S';

      // Paytm returns amount in rupees as string; parse strictly as integers
      const amountInPaise = this.parseRupeeStringToPaise(result?.body?.txnAmount) ?? 0;

      // Amount integrity verification. When expectedAmount is provided and the
      // payment is confirmed, the PSP-reported amount must match exactly.
      // This closes the window where a lower-value transaction satisfies
      // a higher-value order on the application layer.
      if (options?.expectedAmount !== undefined && status === 'SUCCESS') {
        if (amountInPaise !== options.expectedAmount) {
          throw new PaymentError(
            `Amount mismatch: expected ${options.expectedAmount} paise but PSP returned ${amountInPaise} paise. Possible payment manipulation.`,
            { provider: 'paytm', isRetriable: false },
          );
        }
      } else if (options?.expectedAmount === undefined && status === 'SUCCESS') {
        this.logger.warn(
          'checkStatus called without expectedAmount — amount integrity is not being enforced. ' +
          'Pass { expectedAmount: orderAmountInPaise } to protect against underpayment.',
        );
      }

      return {
        success: isSuccess,
        status,
        amount: amountInPaise,
        orderId: result?.body?.orderId ?? orderId,
        transactionId: result?.body?.txnId,
        paymentMethod: this.mapMethod(result?.body?.paymentMode),
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof PaymentError) throw error;
      throw wrapProviderError(error, 'Failed to check payment status', 'paytm');
    }
  }

  verifyWebhook(payload: string | Buffer, signature: string, options?: WebhookVerifyOptions): WebhookEvent {
    if (typeof signature !== 'string') {
      this.logger.warn('Paytm webhook verification FAILED — missing or invalid signature');
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }

    // Reject oversized signature values before any buffer allocation.
    if (signature.length > 512) {
      this.logger.warn('Paytm webhook verification FAILED — signature exceeds maximum length');
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }

    try {
      const payloadStr = typeof payload === 'string' ? payload : payload.toString('utf8');

      // Parse the callback data
      let data: Record<string, string>;
      try {
        data = JSON.parse(payloadStr) as Record<string, string>;
      } catch {
        // Paytm sometimes sends form-encoded callbacks
        data = Object.fromEntries(new URLSearchParams(payloadStr).entries());
      }

      // The checksum may be in the payload itself (CHECKSUMHASH) or passed via header/argument
      const receivedChecksum = data['CHECKSUMHASH'] || signature;
      if (!receivedChecksum || typeof receivedChecksum !== 'string' || receivedChecksum.length > 512) {
        this.logger.warn('Paytm webhook verification FAILED — missing or invalid checksum');
        return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
      }
      // Remove checksum from data before verification
      const dataForVerification = { ...data };
      delete dataForVerification['CHECKSUMHASH'];

      // Paytm's checksum algorithm: SHA256(paramsString + "|" + randomSalt)
      // encrypted with AES-128-CBC using the merchant key and a static IV.
      // Keys are sorted alphabetically before hashing for deterministic results.
      const paramsString = getPaytmParamsString(dataForVerification);
      const isValid = verifyPaytmChecksum(paramsString, this.credentials.merchantKey, receivedChecksum);

      if (!isValid) {
        this.logger.warn('Paytm webhook verification FAILED — possible tampering');
        return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
      }

      // Replay protection is off by default — see WebhookVerifyOptions.enableReplayProtection.
      const replayEnabled = options?.enableReplayProtection === true; // default false

      if (replayEnabled) {
        const ts = options?.timestamp || data['TXNDATE'] || data['TXN_DATE'] || data['txndate'] || data['txnDate'];
        if (!ts) {
          this.logger.warn('Paytm webhook replay protection enabled but no timestamp found');
          return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
        }

        const tolerance = options?.timestampToleranceSeconds ?? 300;
        if (!isTimestampFresh(ts, tolerance)) {
          this.logger.warn('Paytm webhook verification FAILED — stale/replayed timestamp');
          return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
        }
      }

      // Build WebhookEvent with parsed payment details.
      // Derive status from the STATUS field first; fall back to RESPCODE
      // when STATUS is absent (some older callback formats omit it).
      const rawStatus = data['STATUS']
        || (data['RESPCODE'] === '01' ? 'TXN_SUCCESS' : undefined);

      const webhookEvent: WebhookEvent = {
        verified: true,
        status: this.mapStatus(rawStatus),
        orderId: data['ORDERID'] || data['orderId'] || '',
        transactionId: data['TXNID'] || data['txnId'],
        amount: this.parseRupeeStringToPaise(data['TXNAMOUNT']),
        rawPayload: data,
      };

      // Amount integrity verification. When expectedAmount is provided, the
      // webhook-reported amount must match the order total exactly. This
      // prevents amount-substitution attacks where a low-value payment is
      // used to fulfil a higher-value order.
      if (options?.expectedAmount !== undefined) {
        if (webhookEvent.amount === undefined || webhookEvent.amount !== options.expectedAmount) {
          this.logger.warn('Paytm webhook amount mismatch', {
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

      this.logger.debug('Paytm webhook verified ✓');
      return webhookEvent;
    } catch (error) {
      this.logger.error('Webhook verification error', { error: (error as Error).message });
      return { verified: false, status: 'FAILED', orderId: '', rawPayload: payload };
    }
  }

  /**
   * Initiate a full or partial refund for a previously completed Paytm payment.
   *
   * Paytm processes refunds via the `/refund/apply` endpoint. Partial refunds
   * are supported — pass an `amount` smaller than the original transaction value.
   * The returned status may be `PENDING` on first response; listen for a refund
   * webhook or poll the refund status endpoint to determine final settlement.
   *
   * @param request - Refund details including original order ID, refund ID, and amount in paise.
   */
  async createRefund(request: CreateRefundRequest): Promise<RefundResponse> {
    this.logger.debug('Initiating refund via Paytm Business', {
      originalOrderId: request.originalOrderId,
      refundId: request.refundId,
    });

    try {
      const amountInRupees = (request.amount / 100).toFixed(2);

      // Paytm requires the PSP's internal txnId, not the merchant orderId.
      // Obtain it from checkStatus().transactionId or verifyWebhook().transactionId.
      if (!request.providerTransactionId) {
        throw new RefundError(
          'Paytm refunds require providerTransactionId (the PSP transaction ID from checkStatus() or verifyWebhook()). ' +
          'orderId cannot be used as a txnId substitute.',
          { provider: 'paytm', isRetriable: false },
        );
      }

      const body = {
        mid: this.credentials.merchantId,
        txnType: 'REFUND',
        orderId: request.originalOrderId,
        txnId: request.providerTransactionId,
        refId: request.refundId,
        refundAmount: amountInRupees,
        ...(request.reason ? { comment: request.reason } : {}),
      };

      const bodyString = stableStringify(body);
      const signature = generatePaytmChecksum(bodyString, this.credentials.merchantKey);
      const rawRequestBody = `{"body":${bodyString},"head":${JSON.stringify({ signature })}}`;

      const response = await fetch(`${this.baseUrl}/refund/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawRequestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new RefundError(
          `Paytm refund API error (${response.status}): ${sanitizePspError(errorBody)}`,
          {
            provider: 'paytm',
            statusCode: response.status,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
            isRetriable: response.status >= 500 || response.status === 429,
          },
        );
      }

      const result = await response.json() as PaytmRefundResponse;
      const refundStatus = this.mapRefundStatus(result?.body?.resultInfo?.resultStatus);

      this.logger.info('Refund initiated', { refundId: request.refundId, status: refundStatus });

      return {
        success: refundStatus === 'SUCCESS',
        status: refundStatus,
        refundId: request.refundId,
        originalOrderId: request.originalOrderId,
        amount: request.amount,
        providerRefundId: result?.body?.refundId,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof RefundError) throw error;
      const wrapped = wrapProviderError(error, 'Failed to initiate refund', 'paytm');
      throw new RefundError(wrapped.message, { provider: 'paytm', cause: error });
    }
  }

  /**
   * Check the status of a Paytm refund via `/v2/refund/status`.
   * Requires `options.originalOrderId`.
   */
  async checkRefundStatus(refundId: string, options?: CheckRefundStatusOptions): Promise<RefundResponse> {
    validateOrderId(refundId);
    if (!options?.originalOrderId) {
      throw new RefundError(
        'Paytm checkRefundStatus requires options.originalOrderId.',
        { provider: 'paytm', isRetriable: false },
      );
    }
    validateOrderId(options.originalOrderId);
    this.logger.debug('Checking refund status via Paytm', { refundId, originalOrderId: options.originalOrderId });

    return withRetry(
      () => this.fetchRefundStatus(refundId, options.originalOrderId!),
      { maxAttempts: options.maxRetries ?? 3, baseDelayMs: options.retryDelayMs ?? 1000 },
    );
  }

  private async fetchRefundStatus(refundId: string, originalOrderId: string): Promise<RefundResponse> {
    try {
      const body = {
        mid: this.credentials.merchantId,
        orderId: originalOrderId,
        refId: refundId,
      };
      const bodyString = stableStringify(body);
      const signature = generatePaytmChecksum(bodyString, this.credentials.merchantKey);
      const rawRequestBody = `{"body":${bodyString},"head":${JSON.stringify({ signature })}}`;

      const response = await fetch(`${this.baseUrl}/v2/refund/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rawRequestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new RefundError(
          `Paytm refund status API error (${response.status}): ${sanitizePspError(errorBody)}`,
          {
            provider: 'paytm',
            statusCode: response.status,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
            isRetriable: response.status >= 500 || response.status === 429,
          },
        );
      }

      const result = await response.json() as PaytmRefundResponse;
      const refundStatus = this.mapRefundStatus(result?.body?.resultInfo?.resultStatus);
      const amountInPaise = this.parseRupeeStringToPaise(result?.body?.refundAmount) ?? 0;

      return {
        success: refundStatus === 'SUCCESS',
        status: refundStatus,
        refundId,
        originalOrderId,
        amount: amountInPaise,
        providerRefundId: result?.body?.refundId,
        rawResponse: result,
      };
    } catch (error) {
      if (error instanceof RefundError) throw error;
      const wrapped = wrapProviderError(error, 'Failed to check refund status', 'paytm');
      throw new RefundError(wrapped.message, { provider: 'paytm', cause: error });
    }
  }

  // ─── Private Helpers ───────────────────────────────────────────────

  private mapStatus(status?: string): PaymentStatus {
    switch (status) {
      case 'TXN_SUCCESS':
      case 'S': return 'SUCCESS';
      case 'TXN_FAILURE':
      case 'F': return 'FAILED';
      case 'PENDING': return 'PENDING';
      default: return 'PENDING';
    }
  }

  private mapRefundStatus(status?: string): RefundStatus {
    switch (status) {
      case 'TXN_SUCCESS':
      case 'S': return 'SUCCESS';
      case 'TXN_FAILURE':
      case 'F': return 'FAILED';
      default: return 'PENDING';
    }
  }

  private mapMethod(mode?: string): PaymentMethod {
    if (mode?.toUpperCase() === 'UPI') return 'upi';
    if (['PPI', 'PAYTM'].includes(mode?.toUpperCase() ?? '')) return 'wallet';
    return 'unknown';
  }

  /** Strictly parse a decimal rupee string (e.g. "500.00") into integer paise. */
  private parseRupeeStringToPaise(raw?: string): number | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return undefined;
    const [whole, frac = ''] = trimmed.split('.');
    const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    return Number.isSafeInteger(paise) ? paise : undefined;
  }
}

// ─── Internal Types ──────────────────────────────────────────────────

interface PaytmInitResponse {
  head: { signature: string };
  body: {
    resultInfo: { resultStatus: string; resultCode: string; resultMsg: string };
    txnToken?: string;
  };
}

interface PaytmStatusResponse {
  head: { signature: string };
  body: {
    resultInfo: { resultStatus: string; resultCode: string; resultMsg: string };
    orderId: string;
    txnId: string;
    txnAmount: string;
    paymentMode: string;
  };
}

interface PaytmRefundResponse {
  head: { signature: string };
  body: {
    resultInfo: { resultStatus: string; resultCode: string; resultMsg: string };
    refundId?: string;
    refundAmount?: string;
    txnAmount?: string;
  };
}
