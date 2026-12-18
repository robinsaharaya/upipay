// ============================================================================
// @upipay/qr — Input Validation
// ============================================================================

import type { UPIQRRequest } from './types.js';
import { InvalidConfigError } from './errors.js';

/** Maximum UPI amount in rupees (₹10,00,000 / 10 Lakh) — single source of truth */
export const MAX_AMOUNT_RUPEES = 1_000_000;

/** Order ID: alphanumeric + hyphens/underscores/dots (prevents injection) */
const ORDER_ID_PATTERN = /^[a-zA-Z0-9_\-\.]{1,128}$/;

/** Merchant Category Code (NPCI / ISO 18245): 4-digit numeric string */
const MCC_PATTERN = /^\d{4}$/;

/** Validate an orderId against injection patterns. Throws InvalidConfigError on invalid input. */
export function validateOrderId(orderId: string): void {
  if (!orderId || typeof orderId !== 'string' || orderId.trim() === '') {
    throw new InvalidConfigError('orderId is required');
  }
  if (!ORDER_ID_PATTERN.test(orderId)) {
    throw new InvalidConfigError('orderId must be 1-128 characters, alphanumeric with hyphens/underscores/dots only');
  }
  if (orderId === '.' || orderId === '..') {
    throw new InvalidConfigError('orderId cannot be "." or ".."');
  }
}

/** Validate a UPI QR / payment link request. Throws InvalidConfigError on invalid input. */
export function validateQRRequest(req: UPIQRRequest): void {
  if (!req.vpa || typeof req.vpa !== 'string' || !req.vpa.includes('@')) {
    throw new InvalidConfigError('vpa must be a valid UPI VPA (e.g., "business@ybl")');
  }
  if (req.vpa.length > 255 || req.vpa.includes('..') || !/^[a-zA-Z0-9.\-_]+@[a-zA-Z0-9]+$/.test(req.vpa)) {
    throw new InvalidConfigError('vpa format is invalid. Expected: "name@provider" (e.g., "mybiz@ybl")');
  }
  if (!req.name || typeof req.name !== 'string' || req.name.trim() === '') {
    throw new InvalidConfigError('name (business name) is required');
  }
  if (req.name.length > 100) {
    throw new InvalidConfigError('name must be 100 characters or less');
  }
  if (typeof req.amount !== 'number' || !Number.isFinite(req.amount) || req.amount < 0.01) {
    throw new InvalidConfigError('amount must be at least ₹0.01 (e.g., 500.00)');
  }
  if (req.amount > MAX_AMOUNT_RUPEES) {
    throw new InvalidConfigError(`amount exceeds maximum of ₹${MAX_AMOUNT_RUPEES}`);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(String(req.amount))) {
    throw new InvalidConfigError('amount must not exceed 2 decimal places');
  }
  if (!req.orderId || typeof req.orderId !== 'string' || req.orderId.trim() === '') {
    throw new InvalidConfigError('orderId is required for transaction tracking');
  }
  validateOrderId(req.orderId);
  if (req.mode !== undefined && req.mode !== 'fixed' && req.mode !== 'open') {
    throw new InvalidConfigError('mode must be either "fixed" or "open"');
  }
  if (req.mc !== undefined && (typeof req.mc !== 'string' || !MCC_PATTERN.test(req.mc))) {
    throw new InvalidConfigError('mc (Merchant Category Code) must be a 4-digit numeric string (e.g., "5411")');
  }
  if (req.note && req.note.length > 255) {
    throw new InvalidConfigError('note must be 255 characters or less');
  }
}
