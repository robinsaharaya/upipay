// ============================================================================
// @upipay/qr — NPCI UPI QR Code & Deep-Link Generator
// ============================================================================
// Zero-credential, browser-safe module for generating NPCI-compliant UPI QR
// codes, payment URIs, and app-specific intent links.

import QRCode from 'qrcode';
import type {
  UPIQRRequest,
  UPIQRResponse,
  UPIIntentLink,
  GooglePayUPIRequestOptions,
  GooglePayUPIPaymentDataRequest,
} from './types.js';
import { InvalidConfigError } from './errors.js';
import { validateQRRequest } from './validation.js';

/**
 * Build a standard NPCI-compliant UPI URI.
 *
 * Format: `upi://pay?pa=VPA&pn=Name&am=Amount&tr=TransactionRef&cu=INR`
 *
 * > **QR-Only Flow Limitation:** Raw UPI URIs have no webhook or Status API.
 * > Verify payment receipt manually or use the PSP adapters in `upipay`.
 */
export function buildUPIUri(request: UPIQRRequest): string {
  validateQRRequest(request);

  const params = new URLSearchParams();
  params.set('pa', request.vpa);
  params.set('pn', request.name);
  params.set('am', request.amount.toFixed(2));
  params.set('tr', request.orderId);
  params.set('cu', 'INR');

  const mode = request.mode ?? 'fixed';
  if (mode === 'fixed') {
    params.set('mode', '04');
  }

  if (request.mc) {
    params.set('mc', request.mc);
  }

  if (request.note) {
    params.set('tn', request.note);
  }

  return `upi://pay?${params.toString()}`;
}

/**
 * Generate UPI deep links for specific mobile payment apps.
 *
 * Note on real-world compatibility:
 * - **Personal vs Merchant VPAs:** Commercial links using `mode=04`, `tr`, or
 *   locked amounts work reliably on verified merchant VPAs (with `mc`). Personal
 *   VPAs may trigger security warnings or blocks in GPay/PhonePe.
 * - **Google Pay:** `gpay` uses legacy `tez://upi/pay?...` for backward
 *   compatibility; `gpayApp` provides `gpay://upi/pay?...` for newer iOS builds.
 * - **Android Chrome / WebViews:** Prefer `generic` (`upi://pay?...`) or
 *   `androidIntent` (`intent://pay?...#Intent;scheme=upi;end`).
 */
export function buildIntentLinks(upiUri: string): UPIIntentLink {
  if (typeof upiUri !== 'string') {
    throw new InvalidConfigError('upiUri must be a valid "upi://pay?..." string');
  }
  const trimmedUri = upiUri.trim();
  const match = /^upi:\/\/pay\?/i.exec(trimmedUri);
  if (!match) {
    throw new InvalidConfigError('upiUri must start with "upi://pay?"');
  }
  const queryString = trimmedUri.slice(match[0].length);
  if (!queryString) {
    throw new InvalidConfigError('upiUri must contain payment query parameters');
  }
  // Reject fragment (`#`) and control characters to prevent Android Intent directive injection
  if (queryString.includes('#') || /[\x00-\x1f\x7f]/.test(queryString)) {
    throw new InvalidConfigError('upiUri must not contain fragments (#) or control characters');
  }

  return {
    generic: trimmedUri,
    phonepe: `phonepe://pay?${queryString}`,
    gpay: `tez://upi/pay?${queryString}`,
    gpayApp: `gpay://upi/pay?${queryString}`,
    paytm: `paytmmp://pay?${queryString}`,
    bhim: `upi://pay?${queryString}`,
    androidIntent: `intent://pay?${queryString}#Intent;scheme=upi;end`,
  };
}

/**
 * Generate a UPI QR code as a base64 PNG data URL.
 */
export async function generateUPIQR(request: UPIQRRequest): Promise<UPIQRResponse> {
  validateQRRequest(request);
  const upiUri = buildUPIUri(request);
  const qrImage = await QRCode.toDataURL(upiUri, {
    errorCorrectionLevel: 'H',
    type: 'image/png',
    width: 400,
    margin: 2,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  return {
    upiUri,
    qrImage,
    orderId: request.orderId,
    amount: request.amount,
  };
}

/**
 * Generate a UPI QR code as a raw SVG string.
 */
export async function generateUPIQRSvg(request: UPIQRRequest): Promise<string> {
  validateQRRequest(request);
  const upiUri = buildUPIUri(request);
  return QRCode.toString(upiUri, {
    errorCorrectionLevel: 'H',
    type: 'svg',
    width: 400,
    margin: 2,
  });
}

/**
 * Build an official Google Pay API for India (`apiVersion: 2`, `type: 'UPI'`)
 * `PaymentDataRequest` payload for client-side `pay.js` / `loadPaymentData()`.
 *
 * Validates VPA, amount, orderId, 4-digit MCC (`mc`), and HTTPS `referenceUrl`.
 *
 * > **Important:** Google Pay for Business India does not expose a standalone
 * > server-to-server webhook or refund REST API. Always reconcile payments
 * > server-side via your acquiring bank or PSP (`phonepe-v2` / `paytm`).
 */
export function buildGooglePayUPIRequest(
  options: GooglePayUPIRequestOptions,
): GooglePayUPIPaymentDataRequest {
  validateQRRequest(options);

  if (!options.mc || !/^\d{4}$/.test(options.mc)) {
    throw new InvalidConfigError('mc (4-digit Merchant Category Code) is required for Google Pay API for India');
  }

  if (typeof options.referenceUrl !== 'string') {
    throw new InvalidConfigError('referenceUrl must be a valid https:// URL for Google Pay API for India');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.referenceUrl.trim());
  } catch {
    throw new InvalidConfigError('referenceUrl must be a valid https:// URL for Google Pay API for India');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new InvalidConfigError('referenceUrl must use HTTPS for Google Pay API for India');
  }

  return {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: [
      {
        type: 'UPI',
        parameters: {
          payeeVpa: options.vpa,
          payeeName: options.name,
          referenceUrl: parsedUrl.toString(),
          mcc: options.mc,
          transactionReferenceId: options.orderId,
        },
      },
    ],
    transactionInfo: {
      totalPriceStatus: 'FINAL',
      totalPrice: options.amount.toFixed(2),
      currencyCode: 'INR',
      ...(options.note ? { transactionNote: options.note } : {}),
    },
  };
}

/**
 * Generate a UPI QR code as a raw PNG Buffer (Node.js).
 */
export async function generateUPIQRBuffer(request: UPIQRRequest): Promise<Buffer> {
  validateQRRequest(request);
  const upiUri = buildUPIUri(request);
  return QRCode.toBuffer(upiUri, {
    errorCorrectionLevel: 'H',
    type: 'png',
    width: 400,
    margin: 2,
  });
}
