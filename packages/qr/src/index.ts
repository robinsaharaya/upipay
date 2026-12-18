// ============================================================================
// @upipay/qr — Public API
// ============================================================================

export {
  generateUPIQR,
  generateUPIQRSvg,
  generateUPIQRBuffer,
  buildUPIUri,
  buildIntentLinks,
} from './qr.js';

export { validateQRRequest, validateOrderId, MAX_AMOUNT_RUPEES } from './validation.js';
export { UPIPayError, InvalidConfigError } from './errors.js';

export type {
  UPIQRRequest,
  UPIQRResponse,
  UPIIntentLink,
} from './types.js';
