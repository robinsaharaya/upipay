// ============================================================================
// UPIPay — PhonePe PG v2 Adapter Tests (OAuth2, Checkout, Refunds, Webhooks)
// ============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest';
import { PhonePeV2Adapter } from '../src/adapters/phonepe-v2';
import { UPIPay } from '../src/client';
import { InvalidConfigError, PaymentError, RefundError } from '../src/errors';
import { sha256 } from '../src/utils/crypto';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const creds = {
  clientId: 'SU250101_CLIENT',
  clientSecret: 'super-secret-oauth-client-secret-999',
  clientVersion: '1',
  webhookUsername: 'wh_user',
  webhookPassword: 'wh_password_123',
};

function tokenResponse(token = 'tok_v2_abc', expiresInSeconds = 3600) {
  return new Response(JSON.stringify({
    access_token: token,
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    token_type: 'O-Bearer',
  }), { status: 200 });
}

describe('PhonePeV2Adapter', () => {
  it('validates required OAuth2 credentials in constructor and UPIPay client', () => {
    expect(() => new PhonePeV2Adapter({ clientId: '', clientSecret: 's', clientVersion: '1' }, 'sandbox')).toThrow(InvalidConfigError);
    expect(() => new PhonePeV2Adapter({ clientId: 'c', clientSecret: '', clientVersion: '1' }, 'sandbox')).toThrow(InvalidConfigError);
    expect(() => new PhonePeV2Adapter({ clientId: 'c', clientSecret: 's', clientVersion: '' }, 'sandbox')).toThrow(InvalidConfigError);

    const client = new UPIPay({
      provider: 'phonepe-v2',
      environment: 'sandbox',
      credentials: {
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        clientVersion: creds.clientVersion,
      },
    });
    expect(client.provider).toBe('phonepe-v2');
  });

  it('fetches OAuth token once, caches it, and deduplicates concurrent requests', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/v1/oauth/token')) {
        return Promise.resolve(tokenResponse('tok_shared'));
      }
      return Promise.resolve(new Response(JSON.stringify({
        orderId: 'OMO_1',
        state: 'PENDING',
        redirectUrl: 'https://mercury-uat.phonepe.com/transact/v2?token=x',
      }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeV2Adapter(creds, 'sandbox');
    const [p1, p2] = await Promise.all([
      adapter.createPayment({
        amount: 50000, orderId: 'ord_a', customerPhone: '9876543210',
        callbackUrl: 'https://example.com/cb', redirectUrl: 'https://example.com/done',
      }),
      adapter.createPayment({
        amount: 20000, orderId: 'ord_b', customerPhone: '9876543210',
        callbackUrl: 'https://example.com/cb', redirectUrl: 'https://example.com/done',
      }),
    ]);

    expect(p1.success).toBe(true);
    expect(p1.paymentUrl).toContain('mercury-uat.phonepe.com');
    expect(p1.providerTransactionId).toBe('OMO_1');
    expect(p2.success).toBe(true);

    const tokenCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/v1/oauth/token'));
    expect(tokenCalls).toHaveLength(1);
    const payCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/checkout/v2/pay'))!;
    expect((payCall[1].headers as Record<string, string>)['Authorization']).toBe('O-Bearer tok_shared');
  });

  it('uses production OAuth identity-manager URL and refreshes token once on 401', async () => {
    let tokenCount = 0;
    let statusCount = 0;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token') {
        tokenCount += 1;
        return Promise.resolve(tokenResponse(`tok_${tokenCount}`));
      }
      if (url.includes('/checkout/v2/order/ord_401/status')) {
        statusCount += 1;
        if (statusCount === 1) return Promise.resolve(new Response('{"code":"UNAUTHORIZED"}', { status: 401 }));
        return Promise.resolve(new Response(JSON.stringify({
          orderId: 'OMO_401',
          merchantOrderId: 'ord_401',
          state: 'COMPLETED',
          amount: 50000,
          paymentDetails: [{ transactionId: 'OM_TXN_1', paymentMode: 'UPI_INTENT', rail: { type: 'UPI' } }],
        }), { status: 200 }));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeV2Adapter(creds, 'production');
    const status = await adapter.checkStatus('ord_401', { expectedAmount: 50000 });
    expect(status.success).toBe(true);
    expect(status.status).toBe('SUCCESS');
    expect(status.transactionId).toBe('OM_TXN_1');
    expect(status.paymentMethod).toBe('upi');
    expect(tokenCount).toBe(2);
    expect(statusCount).toBe(2);
  });

  it('throws non-retriable PaymentError on expectedAmount mismatch and preserves statusCode on 400', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tokenResponse('tok_1'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        orderId: 'OMO_2', merchantOrderId: 'ord_mm', state: 'COMPLETED', amount: 100,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'BAD_REQUEST', message: 'Invalid order' }), { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeV2Adapter(creds, 'sandbox');
    await expect(adapter.checkStatus('ord_mm', { expectedAmount: 50000 })).rejects.toThrow(PaymentError);
    await expect(adapter.checkStatus('ord_bad')).rejects.toMatchObject({ statusCode: 400, isRetriable: false });
  });

  it('retries HTTP 429 honoring Retry-After', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tokenResponse('tok_1'))
      .mockResolvedValueOnce(new Response('{"message":"Rate limited"}', { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        orderId: 'OMO_429', merchantOrderId: 'ord_429', state: 'FAILED', amount: 50000,
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeV2Adapter(creds, 'sandbox');
    const status = await adapter.checkStatus('ord_429', { maxRetries: 2, retryDelayMs: 1 });
    expect(status.status).toBe('FAILED');
    expect(status.success).toBe(false);
  });

  it('creates refund and checks refund status via /payments/v2/refund', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tokenResponse('tok_ref'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ refundId: 'OMR_1', amount: 25000, state: 'PENDING' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        refundId: 'OMR_1', merchantRefundId: 'ref_1', originalMerchantOrderId: 'ord_1', amount: 25000, state: 'COMPLETED',
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new UPIPay({
      provider: 'phonepe-v2',
      environment: 'sandbox',
      credentials: {
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        clientVersion: creds.clientVersion,
      },
    });

    const created = await client.createRefund({ originalOrderId: 'ord_1', refundId: 'ref_1', amount: 25000 });
    expect(created.success).toBe(true);
    expect(created.status).toBe('PENDING');
    expect(created.providerRefundId).toBe('OMR_1');

    const checked = await client.checkRefundStatus('ref_1');
    expect(checked.success).toBe(true);
    expect(checked.status).toBe('SUCCESS');
    expect(checked.originalOrderId).toBe('ord_1');
    expect(checked.amount).toBe(25000);
  });

  it('wraps refund 400 error as RefundError', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tokenResponse('tok_ref'))
      .mockResolvedValueOnce(new Response('{"message":"Already refunded"}', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeV2Adapter(creds, 'sandbox');
    await expect(adapter.createRefund({ originalOrderId: 'ord_1', refundId: 'ref_dup', amount: 1000 }))
      .rejects.toThrow(RefundError);
  });

  it('verifies v2 webhook Authorization SHA256(username:password), amount, and replay protection', () => {
    const adapter = new PhonePeV2Adapter(creds, 'sandbox');
    const authHash = sha256(`${creds.webhookUsername}:${creds.webhookPassword}`);
    const body = JSON.stringify({
      event: 'checkout.order.completed',
      payload: {
        orderId: 'OMO_WH_1',
        merchantOrderId: 'ord_wh_1',
        state: 'COMPLETED',
        amount: 50000,
        paymentDetails: [{ transactionId: 'OM_TXN_WH', timestamp: Date.now() }],
      },
    });

    const ok = adapter.verifyWebhook(body, authHash, { expectedAmount: 50000, enableReplayProtection: true });
    expect(ok.verified).toBe(true);
    expect(ok.status).toBe('SUCCESS');
    expect(ok.orderId).toBe('ord_wh_1');
    expect(ok.transactionId).toBe('OM_TXN_WH');
    expect(ok.amount).toBe(50000);

    // Wrong Authorization header
    expect(adapter.verifyWebhook(body, 'deadbeef').verified).toBe(false);
    // Amount mismatch
    expect(adapter.verifyWebhook(body, authHash, { expectedAmount: 99999 }).verified).toBe(false);
    // Missing webhook credentials
    const noWebhookCreds = new PhonePeV2Adapter({ clientId: 'c', clientSecret: 's', clientVersion: '1' }, 'sandbox');
    expect(noWebhookCreds.verifyWebhook(body, authHash).verified).toBe(false);
  });
});
