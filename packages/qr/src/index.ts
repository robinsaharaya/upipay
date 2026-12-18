// ============================================================================
// @upipay/qr — Public API
// ============================================================================

export {
  generateUPIQR,
  generateUPIQRSvg,
  generateUPIQRBuffer,
  buildUPIUri,
  buildIntentLinks,
  buildGooglePayUPIRequest,
} from './qr.js';

export { validateQRRequest, validateOrderId, MAX_AMOUNT_RUPEES } from './validation.js';
export { UPIPayError, InvalidConfigError } from './errors.js';

export type {
  UPIQRRequest,
  UPIQRResponse,
  UPIIntentLink,
  GooglePayUPIRequestOptions,
  GooglePayUPIPaymentDataRequest,
} from './types.js';
