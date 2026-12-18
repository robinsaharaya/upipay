// ============================================================================
// UPIPay — Adapter HTTP Integration & Bug-Regression Tests (Mocked fetch)
// ============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest';
import { PhonePeAdapter } from '../src/adapters/phonepe';
import { PaytmAdapter } from '../src/adapters/paytm';
import { InvalidConfigError, NetworkError, PaymentError, RefundError } from '../src/errors';
import { sha256, verifyPaytmChecksum, getPaytmParamsString, generatePaytmChecksum } from '../src/utils/crypto';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── PhonePeAdapter ──────────────────────────────────────────────────

describe('PhonePeAdapter HTTP flows', () => {
  const creds = {
    merchantId: 'MERCHANT UAT',
    saltKey: 'ab1c2d3e-f4g5-6789-abcd-ef1234567890',
    saltIndex: '1',
  };

  it('createPayment sends X-VERIFY checksum and X-IDEMPOTENCY-KEY', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      success: true,
      code: 'PAYMENT_INITIATED',
      message: 'Initiated',
      data: {
        merchantTransactionId: 'ord_1',
        instrumentResponse: { type: 'PAY_PAGE', redirectInfo: { url: 'https://mercury.phonepe.com/pay/1', method: 'GET' } },
      },
    }), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const res = await adapter.createPayment({
      amount: 50000,
      orderId: 'ord_1',
      customerPhone: '+91 9123456789', // valid 10-digit number starting with 91
      callbackUrl: 'https://example.com/cb',
      redirectUrl: 'https://example.com/done',
      idempotencyKey: 'idem-123',
    });

    expect(res.success).toBe(true);
    expect(res.paymentUrl).toBe('https://mercury.phonepe.com/pay/1');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/pg/v1/pay');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-IDEMPOTENCY-KEY']).toBe('idem-123');

    // Auto-generates X-IDEMPOTENCY-KEY when omitted
    await adapter.createPayment({
      amount: 50000,
      orderId: 'ord_2',
      customerPhone: '9876543210',
      callbackUrl: 'https://example.com/cb',
      redirectUrl: 'https://example.com/done',
    });
    const autoHeaders = fetchMock.mock.calls[1]![1].headers as Record<string, string>;
    expect(autoHeaders['X-IDEMPOTENCY-KEY']).toMatch(/^[0-9a-f-]{36}$/i);

    const parsedBody = JSON.parse(init.body as string) as { request: string };
    const decoded = JSON.parse(Buffer.from(parsedBody.request, 'base64').toString('utf8'));
    expect(decoded.merchantUserId).toBe('MUID_9123456789');
    expect(headers['X-VERIFY']).toBe(`${sha256(parsedBody.request + '/pg/v1/pay' + creds.saltKey)}###1`);
  });

  it('checkStatus URL-encodes path segments and computes checksum on encoded path', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      code: 'PAYMENT_SUCCESS',
      data: { merchantTransactionId: 'ord_1', transactionId: 'T1', amount: 50000, paymentInstrument: { type: 'UPI' } },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const status = await adapter.checkStatus('ord_1', { expectedAmount: 50000 });
    expect(status.success).toBe(true);
    expect(status.status).toBe('SUCCESS');
    expect(status.paymentMethod).toBe('upi');

    const expectedPath = `/pg/v1/status/${encodeURIComponent(creds.merchantId)}/ord_1`;
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api-preprod.phonepe.com/apis/pg-sandbox${expectedPath}`);
    expect((init.headers as Record<string, string>)['X-VERIFY']).toBe(`${sha256(expectedPath + creds.saltKey)}###1`);
  });

  it('checkStatus returns result.success=false and maps TRANSACTION_NOT_FOUND to FAILED', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: false,
      code: 'TRANSACTION_NOT_FOUND',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const status = await adapter.checkStatus('missing_ord');
    expect(status.success).toBe(false);
    expect(status.status).toBe('FAILED');
  });

  it('checkStatus throws non-retriable PaymentError on expectedAmount mismatch', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      code: 'PAYMENT_SUCCESS',
      data: { merchantTransactionId: 'ord_1', transactionId: 'T1', amount: 100, paymentInstrument: { type: 'UPI' } },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    await expect(adapter.checkStatus('ord_1', { expectedAmount: 50000, maxRetries: 3 })).rejects.toThrow(PaymentError);
    expect(fetchMock).toHaveBeenCalledTimes(1); // non-retriable
  });

  it('checkStatus retries TimeoutError as NetworkError', async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';

    const fetchMock = vi.fn()
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        code: 'PAYMENT_SUCCESS',
        data: { merchantTransactionId: 'ord_1', transactionId: 'T1', amount: 50000, paymentInstrument: { type: 'UPI' } },
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const status = await adapter.checkStatus('ord_1', { expectedAmount: 50000, maxRetries: 2, retryDelayMs: 1 });
    expect(status.status).toBe('SUCCESS');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('createRefund omits empty callbackUrl, forwards provided callbackUrl, and maps PAYMENT_DECLINED to FAILED', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: false, code: 'PAYMENT_DECLINED' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, code: 'PAYMENT_PENDING', data: { transactionId: 'RF1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const res1 = await adapter.createRefund({ originalOrderId: 'ord_1', refundId: 'ref_1', amount: 5000 });
    expect(res1.status).toBe('FAILED');
    const payload1 = JSON.parse(Buffer.from(JSON.parse(fetchMock.mock.calls[0]![1].body).request, 'base64').toString('utf8'));
    expect(payload1).not.toHaveProperty('callbackUrl');

    const res2 = await adapter.createRefund({
      originalOrderId: 'ord_1',
      refundId: 'ref_2',
      amount: 5000,
      callbackUrl: 'https://example.com/refund-cb',
    });
    expect(res2.status).toBe('PENDING');
    expect(res2.providerRefundId).toBe('RF1');
    const payload2 = JSON.parse(Buffer.from(JSON.parse(fetchMock.mock.calls[1]![1].body).request, 'base64').toString('utf8'));
    expect(payload2.callbackUrl).toBe('https://example.com/refund-cb');
  });

  it('checkRefundStatus polls PhonePe v1 status endpoint for refundId', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      code: 'PAYMENT_SUCCESS',
      data: { merchantTransactionId: 'ref_ok', transactionId: 'RF_TXN', amount: 5000 },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    const res = await adapter.checkRefundStatus('ref_ok', { originalOrderId: 'ord_1' });
    expect(res.success).toBe(true);
    expect(res.status).toBe('SUCCESS');
    expect(res.originalOrderId).toBe('ord_1');
    expect(res.providerRefundId).toBe('RF_TXN');
  });

  it('wrapError treats AbortError/ECONNRESET as NetworkError', async () => {
    const err = new Error('socket hang up ECONNRESET');
    const fetchMock = vi.fn().mockRejectedValue(err);
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PhonePeAdapter(creds, 'sandbox');
    await expect(adapter.createPayment({
      amount: 50000,
      orderId: 'ord_1',
      customerPhone: '9876543210',
      callbackUrl: 'https://example.com/cb',
      redirectUrl: 'https://example.com/done',
    })).rejects.toThrow(NetworkError);
  });
});

// ─── PaytmAdapter ────────────────────────────────────────────────────

describe('PaytmAdapter HTTP flows & bug regressions', () => {
  const merchantKey = 'ab1c2d3e4f5g6h7i8j9k';
  const creds = { merchantId: 'PAYTM MID&1', merchantKey };

  it('constructor rejects merchantKey shorter than 16 characters', () => {
    expect(() => new PaytmAdapter({ merchantId: 'MID', merchantKey: 'shortkey' }, 'sandbox')).toThrow(InvalidConfigError);
  });

  it('createPayment signs the exact wire-body bytes, URL-encodes query params, and omits txnSToken', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      head: { signature: 'sig' },
      body: { resultInfo: { resultStatus: 'S', resultCode: '0000', resultMsg: 'Success' }, txnToken: 'tok/1+2' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PaytmAdapter(creds, 'sandbox');
    const res = await adapter.createPayment({
      amount: 50000,
      orderId: 'ord_paytm_1',
      customerPhone: '9123456789',
      callbackUrl: 'https://example.com/cb',
      redirectUrl: 'https://example.com/done',
      idempotencyKey: 'ignored-for-paytm',
    });

    expect(res.success).toBe(true);
    expect(res.paymentUrl).toContain(`mid=${encodeURIComponent(creds.merchantId)}`);
    expect(res.paymentUrl).toContain(`txnToken=${encodeURIComponent('tok/1+2')}`);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain(`/theia/api/v1/initiateTransaction?mid=${encodeURIComponent(creds.merchantId)}&orderId=ord_paytm_1`);

    const rawBody = init.body as string;
    const bodyMatch = /^\{"body":(.*),"head":(\{.*\})\}$/.exec(rawBody);
    expect(bodyMatch).not.toBeNull();
    const wireBodyStr = bodyMatch![1]!;
    const head = JSON.parse(bodyMatch![2]!) as Record<string, string>;
    expect(head).not.toHaveProperty('txnSToken');
    expect(verifyPaytmChecksum(wireBodyStr, merchantKey, head['signature']!)).toBe(true);
  });

  it('checkStatus signs exact wire-body bytes and guards NaN txnAmount', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      head: { signature: 'sig' },
      body: {
        resultInfo: { resultStatus: 'TXN_FAILURE', resultCode: '227', resultMsg: 'Failed' },
        orderId: 'ord_1',
        txnId: 'T1',
        txnAmount: 'not-a-number',
        paymentMode: 'UPI',
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new PaytmAdapter(creds, 'sandbox');
    const status = await adapter.checkStatus('ord_1');
    expect(status.amount).toBe(0);
    expect(status.status).toBe('FAILED');
    expect(status.success).toBe(false);

    const rawBody = fetchMock.mock.calls[0]![1].body as string;
    const bodyMatch = /^\{"body":(.*),"head":(\{.*\})\}$/.exec(rawBody);
    expect(bodyMatch).not.toBeNull();
    const head = JSON.parse(bodyMatch![2]!) as Record<string, string>;
    expect(verifyPaytmChecksum(bodyMatch![1]!, merchantKey, head['signature']!)).toBe(true);
  });

  it('createRefund posts to /refund/apply with exact wire-body signature and requires providerTransactionId', async () => {
    const adapter = new PaytmAdapter(creds, 'sandbox');
    await expect(adapter.createRefund({
      originalOrderId: 'ord_1',
      refundId: 'ref_1',
      amount: 5000,
    })).rejects.toThrow(RefundError);

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      head: { signature: 'sig' },
      body: { resultInfo: { resultStatus: 'PENDING', resultCode: '601', resultMsg: 'Pending' }, refundId: 'PR1' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await adapter.createRefund({
      originalOrderId: 'ord_1',
      refundId: 'ref_1',
      amount: 5000,
      providerTransactionId: 'TXN_123',
      reason: 'Customer cancelled',
    });
    expect(res.status).toBe('PENDING');
    expect(res.providerRefundId).toBe('PR1');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://securestage.paytmpayments.com/refund/apply');
    const bodyMatch = /^\{"body":(.*),"head":(\{.*\})\}$/.exec(init.body as string);
    expect(bodyMatch).not.toBeNull();
    const head = JSON.parse(bodyMatch![2]!) as Record<string, string>;
    expect(verifyPaytmChecksum(bodyMatch![1]!, merchantKey, head['signature']!)).toBe(true);
  });

  it('verifyWebhook accepts empty signature arg when CHECKSUMHASH is inside form/JSON payload', () => {
    const adapter = new PaytmAdapter(creds, 'sandbox');
    const data = { ORDERID: 'o_cb_1', STATUS: 'TXN_SUCCESS', TXNAMOUNT: '250.00', TXNID: 'T_99' };
    const checksum = generatePaytmChecksum(getPaytmParamsString(data), merchantKey);
    const formBody = new URLSearchParams({ ...data, CHECKSUMHASH: checksum }).toString();

    const event = adapter.verifyWebhook(formBody, '');
    expect(event.verified).toBe(true);
    expect(event.status).toBe('SUCCESS');
    expect(event.orderId).toBe('o_cb_1');
    expect(event.amount).toBe(25000);

    // Missing checksum in both header arg and body must fail
    expect(adapter.verifyWebhook(new URLSearchParams(data).toString(), '').verified).toBe(false);
  });

  it('checkRefundStatus requires originalOrderId and calls /v2/refund/status with exact wire-body signature', async () => {
    const adapter = new PaytmAdapter(creds, 'sandbox');
    await expect(adapter.checkRefundStatus('ref_1')).rejects.toThrow(RefundError);

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      head: { signature: 'sig' },
      body: {
        resultInfo: { resultStatus: 'TXN_SUCCESS', resultCode: '10', resultMsg: 'Success' },
        refundId: 'PR_DONE',
        refundAmount: '50.00',
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await adapter.checkRefundStatus('ref_1', { originalOrderId: 'ord_1' });
    expect(res.success).toBe(true);
    expect(res.status).toBe('SUCCESS');
    expect(res.amount).toBe(5000);
    expect(res.providerRefundId).toBe('PR_DONE');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://securestage.paytmpayments.com/v2/refund/status');
    const bodyMatch = /^\{"body":(.*),"head":(\{.*\})\}$/.exec(init.body as string);
    expect(bodyMatch).not.toBeNull();
    const head = JSON.parse(bodyMatch![2]!) as Record<string, string>;
    expect(verifyPaytmChecksum(bodyMatch![1]!, merchantKey, head['signature']!)).toBe(true);
  });
});
