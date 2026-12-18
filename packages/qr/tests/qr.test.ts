// ============================================================================
// UPIPay — UPI QR Code Tests
// ============================================================================

import { describe, it, expect } from 'vitest';
import { buildUPIUri, buildIntentLinks, buildGooglePayUPIRequest, generateUPIQR, generateUPIQRSvg, generateUPIQRBuffer, InvalidConfigError } from '../src/index';

describe('buildUPIUri', () => {
  it('should generate a valid NPCI UPI URI', () => {
    const uri = buildUPIUri({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_123',
    });

    expect(uri).toContain('upi://pay?');
    expect(uri).toContain('pa=mybusiness%40ybl');
    expect(uri).toContain('pn=My+Business');
    expect(uri).toContain('am=500.00');
    expect(uri).toContain('tr=order_123');
    expect(uri).toContain('cu=INR');
  });

  it('should include transaction note when provided', () => {
    const uri = buildUPIUri({
      vpa: 'shop@paytm',
      name: 'Shop',
      amount: 99.50,
      orderId: 'txn_456',
      note: 'Payment for order 456',
    });

    expect(uri).toContain('tn=Payment+for+order+456');
  });

  it('should format amount to 2 decimal places', () => {
    const uri = buildUPIUri({
      vpa: 'test@upi',
      name: 'Test',
      amount: 100,
      orderId: 'o1',
    });

    expect(uri).toContain('am=100.00');
  });
});

describe('buildIntentLinks', () => {
  it('should generate app-specific deep links', () => {
    const links = buildIntentLinks('upi://pay?pa=test@ybl&pn=Test&am=100.00&tr=o1&cu=INR');

    expect(links.generic).toContain('upi://pay?');
    expect(links.phonepe).toContain('phonepe://pay?');
    expect(links.gpay).toContain('tez://upi/pay?');
    expect(links.paytm).toContain('paytmmp://pay?');
    expect(links.bhim).toContain('upi://pay?');
  });

  it('should preserve all payment parameters', () => {
    const links = buildIntentLinks('upi://pay?pa=biz@ybl&am=500.00&tr=ord_1');

    expect(links.phonepe).toContain('pa=biz@ybl');
    expect(links.phonepe).toContain('am=500.00');
    expect(links.gpay).toContain('tr=ord_1');
  });
});

describe('generateUPIQR', () => {
  it('should generate a QR code with valid data', async () => {
    const result = await generateUPIQR({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_123',
    });

    expect(result.upiUri).toContain('upi://pay?');
    expect(result.qrImage).toContain('data:image/png;base64,');
    expect(result.orderId).toBe('order_123');
    expect(result.amount).toBe(500);
  });

  it('should generate different QR codes for different amounts', async () => {
    const qr1 = await generateUPIQR({
      vpa: 'test@ybl',
      name: 'Test',
      amount: 100,
      orderId: 'o1',
    });
    const qr2 = await generateUPIQR({
      vpa: 'test@ybl',
      name: 'Test',
      amount: 200,
      orderId: 'o2',
    });

    expect(qr1.qrImage).not.toBe(qr2.qrImage);
    expect(qr1.upiUri).not.toBe(qr2.upiUri);
  });

  it('should throw on invalid VPA', async () => {
    await expect(generateUPIQR({
      vpa: 'invalid-no-at',
      name: 'Test',
      amount: 100,
      orderId: 'o1',
    })).rejects.toThrow(InvalidConfigError);
  });

  it('should throw on zero amount', async () => {
    await expect(generateUPIQR({
      vpa: 'test@ybl',
      name: 'Test',
      amount: 0,
      orderId: 'o1',
    })).rejects.toThrow(InvalidConfigError);
  });

  it('should throw on empty orderId', async () => {
    await expect(generateUPIQR({
      vpa: 'test@ybl',
      name: 'Test',
      amount: 100,
      orderId: '',
    })).rejects.toThrow(InvalidConfigError);
  });

  it('should throw on empty name', async () => {
    await expect(generateUPIQR({
      vpa: 'test@ybl',
      name: '',
      amount: 100,
      orderId: 'o1',
    })).rejects.toThrow(InvalidConfigError);
  });
});

// ─── Fixed-Amount QR Mode ─────────────────────────────────────────────

describe('Fixed-Amount QR Mode', () => {
  it('should include mode=04 by default (fixed amount)', () => {
    const uri = buildUPIUri({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_fixed_1',
    });

    expect(uri).toContain('mode=04');
  });

  it('should include mode=04 when mode is explicitly "fixed"', () => {
    const uri = buildUPIUri({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_fixed_2',
      mode: 'fixed',
    });

    expect(uri).toContain('mode=04');
  });

  it('should NOT include mode=04 when mode is "open"', () => {
    const uri = buildUPIUri({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_open_1',
      mode: 'open',
    });

    expect(uri).not.toContain('mode=04');
  });

  it('should include mc (Merchant Category Code) when provided', () => {
    const uri = buildUPIUri({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_mc_1',
      mc: '5411',
    });

    expect(uri).toContain('mc=5411');
  });

  it('should generate QR with fixed amount mode', async () => {
    const result = await generateUPIQR({
      vpa: 'mybusiness@ybl',
      name: 'My Business',
      amount: 500,
      orderId: 'order_qr_fixed',
      mode: 'fixed',
    });

    expect(result.upiUri).toContain('mode=04');
    expect(result.qrImage).toContain('data:image/png;base64,');
  });
});

// ─── Validation & Edge Cases ───────────────────────────────────────────

describe('QR validation & deep-link hardening', () => {
  it('buildUPIUri validates input (rejects invalid VPA, NaN/Infinity amount, invalid mc/mode)', () => {
    expect(() => buildUPIUri({ vpa: 'bad-vpa', name: 'Biz', amount: 100, orderId: 'o1' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz..name@ybl', name: 'Biz', amount: 100, orderId: 'o1' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: NaN, orderId: 'o1' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: Infinity, orderId: 'o1' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: 'o1', mc: '541' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: 'o1', mc: 'ABCD' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: 'o1', mode: 'auto' as any })).toThrow(InvalidConfigError);
  });

  it('buildIntentLinks includes gpayApp (gpay://) and androidIntent', () => {
    const links = buildIntentLinks('upi://pay?pa=biz@ybl&am=500.00&tr=ord_1&cu=INR');
    expect(links.gpay).toBe('tez://upi/pay?pa=biz@ybl&am=500.00&tr=ord_1&cu=INR');
    expect(links.gpayApp).toBe('gpay://upi/pay?pa=biz@ybl&am=500.00&tr=ord_1&cu=INR');
    expect(links.androidIntent).toBe('intent://pay?pa=biz@ybl&am=500.00&tr=ord_1&cu=INR#Intent;scheme=upi;end');
  });

  it('buildIntentLinks handles uppercase scheme and rejects invalid URIs', () => {
    const links = buildIntentLinks('UPI://PAY?pa=biz@ybl&am=10.00');
    expect(links.phonepe).toBe('phonepe://pay?pa=biz@ybl&am=10.00');
    expect(() => buildIntentLinks('https://example.com')).toThrow(InvalidConfigError);
    expect(() => buildIntentLinks('upi://pay?')).toThrow(InvalidConfigError);
    expect(() => buildIntentLinks('' as string)).toThrow(InvalidConfigError);
    // Security: block Android Intent fragment injection and control chars
    expect(() => buildIntentLinks('upi://pay?pa=biz@ybl&am=10#Intent;scheme=https;end')).toThrow(InvalidConfigError);
    expect(() => buildIntentLinks('upi://pay?pa=biz@ybl\r\n&am=10')).toThrow(InvalidConfigError);
    // Security: block path dot-segments and sub-paisa / >2-decimal QR amounts
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: '.' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: '..' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 0.001, orderId: 'o1' })).toThrow(InvalidConfigError);
    expect(() => buildUPIUri({ vpa: 'biz@ybl', name: 'Biz', amount: 100.004, orderId: 'o1' })).toThrow(InvalidConfigError);
  });

  it('generateUPIQRSvg and generateUPIQRBuffer return SVG string and PNG Buffer', async () => {
    const svg = await generateUPIQRSvg({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: 'svg_1' });
    expect(svg).toContain('<svg');
    const buf = await generateUPIQRBuffer({ vpa: 'biz@ybl', name: 'Biz', amount: 100, orderId: 'buf_1' });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(100);
  });
});

// ─── Google Pay API for India (v2.0 UPI) ──────────────────────────────

describe('buildGooglePayUPIRequest', () => {
  it('builds a spec-compliant Google Pay India UPI v2.0 PaymentDataRequest', () => {
    const req = buildGooglePayUPIRequest({
      vpa: 'merchant@okhdfcbank',
      name: 'My Store',
      amount: 499.5,
      orderId: 'ORD_GPAY_1',
      mc: '5411',
      note: 'Order #1',
      referenceUrl: 'https://mystore.com/orders/ORD_GPAY_1',
    });

    expect(req).toEqual({
      apiVersion: 2,
      apiVersionMinor: 0,
      allowedPaymentMethods: [
        {
          type: 'UPI',
          parameters: {
            payeeVpa: 'merchant@okhdfcbank',
            payeeName: 'My Store',
            referenceUrl: 'https://mystore.com/orders/ORD_GPAY_1',
            mcc: '5411',
            transactionReferenceId: 'ORD_GPAY_1',
          },
        },
      ],
      transactionInfo: {
        totalPriceStatus: 'FINAL',
        totalPrice: '499.50',
        currencyCode: 'INR',
        transactionNote: 'Order #1',
      },
    });
  });

  it('omits transactionNote when not provided', () => {
    const req = buildGooglePayUPIRequest({
      vpa: 'merchant@okaxis',
      name: 'Store',
      amount: 100,
      orderId: 'ORD_GPAY_2',
      mc: '5411',
      referenceUrl: 'https://mystore.com/pay',
    });
    expect(req.transactionInfo).not.toHaveProperty('transactionNote');
  });

  it('rejects missing/invalid mc and non-HTTPS or malformed referenceUrl', () => {
    expect(() => buildGooglePayUPIRequest({
      vpa: 'm@okaxis', name: 'S', amount: 100, orderId: 'o1', mc: '' as any, referenceUrl: 'https://mystore.com/pay',
    })).toThrow(InvalidConfigError);
    expect(() => buildGooglePayUPIRequest({
      vpa: 'm@okaxis', name: 'S', amount: 100, orderId: 'o1', mc: '5411', referenceUrl: 'http://mystore.com/pay',
    })).toThrow(/HTTPS/);
    expect(() => buildGooglePayUPIRequest({
      vpa: 'm@okaxis', name: 'S', amount: 100, orderId: 'o1', mc: '5411', referenceUrl: 'not-a-url',
    })).toThrow(InvalidConfigError);
  });
});
