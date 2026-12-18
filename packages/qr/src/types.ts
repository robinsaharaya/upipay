// ============================================================================
// @upipay/qr — UPI QR & Deep-Link Types
// ============================================================================

/**
 * Request to generate a UPI QR code or payment link.
 */
export interface UPIQRRequest {
  /** Your UPI VPA / Virtual Payment Address (e.g., 'yourbusiness@ybl') */
  vpa: string;

  /** Business/Merchant display name */
  name: string;

  /** Amount in rupees (e.g., 500.00 for ₹500) */
  amount: number;

  /** Your unique order/transaction reference ID */
  orderId: string;

  /** Optional transaction note shown in UPI app */
  note?: string;

  /**
   * QR amount mode.
   * - `'fixed'` (default): sets NPCI `mode=04` to request a non-editable amount
   * - `'open'`: omits `mode=04` so the user can edit the amount in their UPI app
   */
  mode?: 'fixed' | 'open';

  /** Optional Merchant Category Code (4-digit MCC as per NPCI/ISO 18245) */
  mc?: string;
}

/**
 * Generated UPI QR code response.
 */
export interface UPIQRResponse {
  /** The UPI URI string (upi://pay?pa=...&pn=...&am=...&tr=...) */
  upiUri: string;

  /** Base64-encoded PNG data URL of the QR code */
  qrImage: string;

  /** The order ID passed in the request */
  orderId: string;

  /** Amount in rupees */
  amount: number;
}

/**
 * UPI deep links / intents for mobile apps.
 */
export interface UPIIntentLink {
  /** Generic UPI intent URI (opens any UPI app) */
  generic: string;

  /** PhonePe-specific deep link */
  phonepe: string;

  /** Google Pay deep link (legacy `tez://` scheme, still widely registered) */
  gpay: string;

  /** Modern Google Pay deep link (`gpay://` scheme, preferred on newer iOS builds) */
  gpayApp?: string;

  /** Paytm deep link */
  paytm: string;

  /** BHIM app deep link */
  bhim: string;

  /** Android Chrome / WebView intent URI (`intent://pay?...#Intent;scheme=upi;end`) */
  androidIntent?: string;
}

/**
 * Input options for building an official Google Pay API for India (`v2.0` `UPI`)
 * client-side `PaymentDataRequest` payload.
 *
 * Note: Google Pay API for India is a **client-side** checkout button / intent
 * trigger — it does **not** provide a standalone server-to-server webhook or
 * refund REST API without an acquiring bank or PSP backend.
 */
export interface GooglePayUPIRequestOptions extends UPIQRRequest {
  /** 4-digit Merchant Category Code (required by Google Pay API for India) */
  mc: string;

  /** HTTPS URL referencing the order/transaction page (required by Google Pay API for India) */
  referenceUrl: string;
}

/**
 * Official Google Pay API for India (`apiVersion: 2`, `type: 'UPI'`)
 * `PaymentDataRequest` object for `paymentsClient.loadPaymentData(...)`.
 */
export interface GooglePayUPIPaymentDataRequest {
  apiVersion: 2;
  apiVersionMinor: 0;
  allowedPaymentMethods: Array<{
    type: 'UPI';
    parameters: {
      payeeVpa: string;
      payeeName: string;
      referenceUrl: string;
      mcc: string;
      transactionReferenceId: string;
    };
  }>;
  transactionInfo: {
    totalPriceStatus: 'FINAL';
    totalPrice: string;
    currencyCode: 'INR';
    transactionNote?: string;
  };
}
