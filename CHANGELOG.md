# Changelog

All notable changes to **upipay** are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).  
Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.3.0] — 2026-12-19

### Added
- **`buildGooglePayUPIRequest()`** in `@upipay/qr` (re-exported from `upipay` & `upipay/qr`): builds a validated, official **Google Pay API for India (`apiVersion: 2`, `type: 'UPI'`)** `PaymentDataRequest` payload (enforces 4-digit `mc`, HTTPS `referenceUrl`, valid VPA/amount/orderId)
- Documented why Google Pay for Business India has no standalone server-to-server webhook/refund REST adapter (no dummy/mock adapter added)

### Security
- Includes the linear-time `isValidEmail()` fix (resolving CodeQL `js/polynomial-redos` alert #3) in the published npm tarball
- **Independent security audit fixes** before release:
  - Blocked `.` and `..` path dot-segments in `validateOrderId()` and enforced `validateOrderId()` + environment check directly inside all PSP adapters (protecting direct subpath imports)
  - Blocked `#` fragment and ASCII control-character injection in `buildIntentLinks()` (`androidIntent`)
  - Enforced `>= ₹0.01` and max 2 decimal places in `validateQRRequest()` (prevents `0.00` fixed-amount QRs)
  - Hardened `maskSecrets()` / `Logger` (fully redacts secrets `< 24` chars including 16-char Paytm AES-128 keys, masks auth/token/checksum headers, breaks circular refs, prevents `__proto__` reassignment)
  - Stripped control chars & clamped `maxLength` in `sanitizePspError()`; case-insensitive `::ffff:` unwrap in `ip-guard`; `Number.isSafeInteger` check in `rupeesToPaise()`; strict rupee-string parsing in Paytm adapter; `redirect: 'error'` on outbound PSP `fetch()` calls; fixed `PhonePeAdapter.checkStatus()` `success: status === 'SUCCESS'` and aligned `mapRefundStatus()`
  - Fixed `PhonePeV2Adapter` OAuth2 `401` cache-race, forced refresh promise handling, `expires_at` validation, `Authorization` header precedence, and `RefundError` metadata preservation
  - Tightened `wrapProviderError()` `fetch` check and capped `withRetry()` `maxAttempts` at 10
  - Pinned all GitHub Actions in `ci.yml` and `codeql.yml` to immutable 40-char commit SHAs, added `--ignore-scripts` in publish job, removed `NODE_AUTH_TOKEN` from `version_check`, and quoted shell vars
  - Added 64 KiB body cap & generic error responses in `examples/node-server/src/server.ts`

---

## [1.2.0] — 2026-12-18

### Added
- **`PhonePeV2Adapter` (`upipay/phonepe-v2` & `provider: 'phonepe-v2'`)**: official PhonePe PG v2 OAuth2 Standard Checkout API (`/v1/oauth/token` + `identity-manager`, `/checkout/v2/pay`, `/checkout/v2/order/{id}/status`, `/payments/v2/refund`, `/payments/v2/refund/{id}/status`, and constant-time `Authorization: SHA256(username:password)` webhook verification) with token caching, concurrent-request deduplication, and single retry on HTTP `401`
- **`checkRefundStatus()`**: added to `IPSPAdapter`, `UPIPay`, `PhonePeV2Adapter`, `PhonePeAdapter` (v1), and `PaytmAdapter` (`/v2/refund/status`)
- **Retry jitter & HTTP `429` handling**: `withRetry()` now applies bounded equal jitter by default and honors clamped `Retry-After` headers via `parseRetryAfterMs()`; errors now carry optional `statusCode`, `providerCode`, and `retryAfterMs`
- **Auto `idempotencyKey` on PhonePe v1**: generates a UUID `X-IDEMPOTENCY-KEY` when callers omit it
- **IP guard `replaceDefaults`**: allows swapping built-in PSP CIDR lists without rebuilding the SDK
- **CodeQL SAST & coverage gates**: added `.github/workflows/codeql.yml` and `@vitest/coverage-v8` threshold enforcement in CI

---

## [1.1.0] — 2026-12-18

### Added
- **Monorepo architecture**: restructured into npm workspaces (`packages/upipay`, `packages/qr`, `examples/node-server`) with `@upipay/qr` as the zero-credential, browser-safe SSOT bundled into `upipay` (JS, CJS, and `.d.ts` — single runtime dependency `qrcode`)
- **Deep-link & refund extensions (non-breaking)**: added optional `gpayApp` (`gpay://upi/pay?...`) and `androidIntent` (`intent://pay?...#Intent;scheme=upi;end`) to `UPIIntentLink`, and optional `callbackUrl` to `CreateRefundRequest`
- **Repository & CI standards**: added active `main` branch protection ruleset, grouped Dependabot config, `CODEOWNERS`, PR/issue templates, `.editorconfig`, `.nvmrc`, least-privilege CI (`permissions: contents: read`), and `npm audit --omit=dev --audit-level=high`
- **Test suite expansion**: expanded from 120 to 145 passing tests with mocked HTTP adapter tests (`packages/upipay/tests/adapters.test.ts`) and regression tests

### Fixed
- **Paytm wire-body signature mismatch**: `createPayment()`, `checkStatus()`, and `createRefund()` now embed the exact `stableStringify(body)` string signed by the checksum directly in the HTTP JSON payload instead of re-serializing `body` in insertion order
- **Paytm refund endpoint**: updated `createRefund()` from `/v3/order/refund` to the official `/refund/apply` endpoint
- **Paytm `head.txnSToken`**: removed unsupported `txnSToken` input field from `initiateTransaction` (`txnToken` is returned by Paytm, not supplied as an idempotency header)
- **Paytm webhook checksum fallback**: allow passing `''` as the `signature` argument when `CHECKSUMHASH` is present inside the webhook payload (still rejects missing/invalid/oversized checksums)
- **Paytm URL encoding & key validation**: URL-encode `mid`, `orderId`, and `txnToken`; guard `parseFloat(txnAmount)` against `NaN`; validate `merchantKey` length (`>= 16`) in `PaytmAdapter` constructor
- **PhonePe status & refund fixes**: URL-encode `merchantId` and `orderId` in `checkStatus()`, return actual `result.success` instead of hardcoded `true`, map `AUTHORIZATION_FAILED`/`TRANSACTION_NOT_FOUND` to `FAILED` and `PAYMENT_DECLINED`/`TIMED_OUT` refund codes to `FAILED`, omit empty `callbackUrl` on refund requests, and add optional `callbackUrl` to `CreateRefundRequest`
- **PhonePe v1 deprecation notice**: document that PhonePe deprecated v1 (`saltKey`/`saltIndex`, `/pg/v1/*`) in favor of v2 OAuth2 (`/checkout/v2/*`)
- **Network timeout retries**: `wrapError()` in both adapters now treats `TimeoutError`, `AbortError`, `ECONNRESET`, and `ENOTFOUND` as retriable `NetworkError`
- **Indian phone number validation**: `validatePaymentRequest()` now normalizes via `normalizePhoneNumber()` first, fixing rejection of valid 10-digit numbers starting with `91` (e.g. `9123456789`) and supporting `0`/`091` prefixes
- **URL, timeout, config, and refund validation**: parse URLs with `new URL()` (rejecting invalid URLs and non-HTTP/HTTPS schemes), check `Number.isFinite` for timeout and QR amount, trim placeholder checks, reject array `credentials`, validate `mc` (4-digit MCC) and `mode`, validate `refund` requests in `client.createRefund()`
- **QR & deep link hardening**: `buildUPIUri()` now calls `validateQRRequest()`; `buildIntentLinks()` validates `upi://pay?` prefix and adds optional `gpayApp` (`gpay://upi/pay?...`) and `androidIntent` (`intent://pay?...#Intent;scheme=upi;end`) links alongside existing fields
- **Currency precision**: `rupeesToPaise()` now parses whole/fractional digits as integers (fixing `rupeesToPaise(1.005) === 100` → `101`) and throws `TypeError` for `Infinity`/`-Infinity`
- **IP guard & utilities**: strict IPv4 octet regex, trim IP before matching, flatten comma-separated `X-Forwarded-For` arrays; clamp `withRetry()` options; omit `undefined` object keys in `stableStringify()`

### Changed
- **Documentation**: updated repository URLs and author metadata to `Robin Saharaya <robinsaharaya@gmail.com>` (`robinsaharaya/upipay`); clarified PhonePe PG pricing vs zero-MDR policy and free alternatives (Issue #1); added UPI deep-linking troubleshooting for GPay/PhonePe/Paytm on Android, iOS, and personal vs merchant VPAs (Issue #2); fixed Paytm checksum description and Fastify/NestJS webhook examples

---

## [1.0.0] — 2026-06-03

### Initial release

#### Added

**Core payment flow**
- `UPIPay` — unified client class supporting PhonePe Business and Paytm Business free merchant APIs (0% MDR)
- `client.createPayment()` — initiates a hosted UPI payment session and returns a redirect URL
- `client.checkStatus()` — queries PSP Status API to confirm final payment state; includes built-in exponential back-off (3 attempts, 1 s / 2 s / 4 s) on transient network failures
- `client.verifyWebhook()` — authenticates PSP callbacks with HMAC-SHA256 / AES-128-CBC checksums using constant-time comparison (`crypto.timingSafeEqual`)
- `client.createRefund()` — initiates full or partial refunds via PhonePe `/pg/v1/refund` and Paytm `/refund/apply` (updated from `/v3/order/refund` in 1.1.0)

**UPI QR Code generation**
- `generateUPIQR()` — NPCI-compliant PNG QR code (base64 data URL)
- `generateUPIQRSvg()` — SVG string variant
- `generateUPIQRBuffer()` — raw PNG `Buffer` for saving to disk
- `buildUPIUri()` — raw `upi://pay?...` URI for sharing via WhatsApp / SMS
- `buildIntentLinks()` — deep links for PhonePe, Google Pay, Paytm, and BHIM

**Security controls**
- Webhook replay protection is opt-in (`enableReplayProtection: true`) — stale webhooks (> 5 minutes) are rejected when enabled; DB idempotency on `transactionId` is recommended as the primary defense
- `expectedAmount` verification in `verifyWebhook()` and `checkStatus()` — prevents amount-substitution attacks
- `createPhonePeWebhookGuard()` / `createPaytmWebhookGuard()` — Express-compatible IP allowlisting middleware; requests from outside the PSP's published CIDR ranges are dropped at the transport layer before any cryptographic work is performed
- `sanitizePspError()` — extracts only safe scalar fields from upstream error responses; prevents internal details from propagating into thrown errors or APM logs
- Order ID restricted to `[a-zA-Z0-9_\-.]` — blocks SQL injection, XSS, and path traversal
- `javascript:`, `data:`, `vbscript:`, `file:` URL schemes blocked on callback and redirect URLs
- HTTPS enforced on all URLs in production mode
- Placeholder credential detection — throws on dummy values like `your_salt_key`
- Browser / React Native runtime guard — throws if instantiated in a client-side bundle
- Secret auto-redaction in all log output

**Idempotency**
- `idempotencyKey` field on `CreatePaymentRequest` — forwarded as `X-IDEMPOTENCY-KEY` on PhonePe to prevent duplicate sessions on network retries

**Utilities**
- `rupeesToPaise()` — float-safe rupee-to-paise conversion (`5.99 × 100 = 599`, not `599.0000000000001`)
- `withRetry()` — exponential back-off retry wrapper (exported from `upipay/utils`)
- `sanitizePspError()` — PSP error body sanitiser (exported from `upipay/utils`)

**Types**
- Full TypeScript type surface: `UPIPayConfig`, `UPIPayOptions`, `CreatePaymentRequest`, `CreatePaymentResponse`, `PaymentStatusResponse`, `WebhookEvent`, `WebhookVerifyOptions`, `CheckStatusOptions`, `CreateRefundRequest`, `RefundResponse`, `RefundStatus`, `UPIPayError`, `PaymentError`, `NetworkError`, `RefundError`, `WebhookGuardOptions`

**Package**
- ESM + CommonJS dual output via `tsup`
- Sub-path exports: `upipay`, `upipay/phonepe`, `upipay/paytm`, `upipay/qr`, `upipay/utils`
- Zero runtime dependencies (except `qrcode` for QR image rendering)
- npm provenance attestation via GitHub Actions CI
- Tested on Node.js 18, 20, and 22

---

## Versioning policy

| Change type | Version bump |
|:---|:---|
| New PSP adapter, new API method | Minor — `1.x.0` |
| Behaviour change, type rename, removed export | Major — `x.0.0` |
| Defect resolution, documentation, internal refactor | Patch — `1.0.x` |

> This is a **stable v1 release**. The public API (`UPIPay`, `generateUPIQR`, all exported types) is considered stable and will not change without a major version bump.

[1.3.0]: https://github.com/robinsaharaya/upipay/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/robinsaharaya/upipay/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/robinsaharaya/upipay/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/robinsaharaya/upipay/releases/tag/v1.0.0
