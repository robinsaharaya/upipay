# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in UPIPay, please report it responsibly:

1. **DO NOT** create a public GitHub issue
2. Report privately via [GitHub Security Advisories](https://github.com/robinsaharaya/upipay/security/advisories/new) (preferred), or email **robinsaharaya@gmail.com**
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

We will respond within **48 hours** and aim to release a fix within **7 days**.

## Security Measures Built Into UPIPay

### Webhook Verification
- **PhonePe v2 webhooks:** Constant-time comparison of `Authorization` header against `SHA256(username:password)` (note: this digest is mandated by PhonePe's PG v2 webhook specification and is **not** a stored user password hash, so CodeQL `js/insufficient-password-hash` alerts on that line are documented false positives)
- **Static analysis (SAST):** GitHub CodeQL workflow (`javascript-typescript`) runs on every push, PR, and weekly schedule
- **Coverage gates:** CI enforces Vitest v8 coverage thresholds across lines, functions, branches, and statements
- **Constant-time comparison** (`crypto.timingSafeEqual`) — prevents timing attacks
- Both buffers are padded to the same length before comparison, preventing length-based timing leaks
- Null/undefined signature values are explicitly rejected before processing

### Replay Attack Prevention
- **Replay protection is opt-in** — pass `{ enableReplayProtection: true }` to `verifyWebhook()` to enable timestamp-based stale-webhook rejection
- PSPs embed the *transaction* timestamp (not the webhook delivery time), so a fixed tolerance window can silently reject legitimate delayed or retried webhooks; it is off by default for this reason
- When enabled, developers can configure the tolerance via `timestampToleranceSeconds` (default: 300 seconds)
- The PhonePe and Paytm adapters automatically parse payload timestamps (e.g. `timestamp`/`expireAt` for PhonePe, `TXNDATE` for Paytm), or developers can explicitly pass a custom/header timestamp via `options.timestamp`
- **Recommended primary mechanism**: enforce a `UNIQUE` constraint on `transactionId` in your database — this blocks duplicate processing regardless of delivery timing

### Amount Verification
- **Range limits**: ₹1 to ₹10,00,000 enforced on payment creation
- **`expectedAmount` verification**: Pass `expectedAmount` to `checkStatus()` — the SDK will throw if the PSP-returned amount doesn't match, preventing attacks where a ₹1 payment fulfills a ₹10,000 order
- **Float-safe conversion**: `rupeesToPaise()` utility prevents JavaScript floating-point precision bugs

### Input Validation
- **Order ID injection prevention** — only alphanumeric + hyphens/underscores allowed (enforced in both `createPayment` and `checkStatus`)
- **URL scheme blocking** — `javascript:`, `data:`, `vbscript:`, `file:` schemes rejected
- **HTTPS enforcement** — callback/redirect URLs must use HTTPS in production
- **Placeholder credential detection** — warns against dummy/test values in production
- **VPA format validation** — prevents UPI VPA injection
- **Salt index validation** — ensures PhonePe salt index is numeric

### Idempotency / Duplicate Payment Protection
- `verifyWebhook()` returns a `WebhookEvent` object containing `orderId`, `status`, `amount`, and `transactionId`
- Use `event.orderId` as a deduplication key in your database
- **You MUST enforce a unique constraint** on order IDs in your database and check a "fulfilled" flag before processing
- PSPs routinely retry webhook delivery 3-5 times — without idempotency, you risk double-shipping or double-crediting

### Rate Limiting (Your Responsibility)
- The SDK does not implement rate limiting (it's a library, not a server)
- **You MUST rate-limit your webhook endpoint** to prevent DoS attacks via fake webhook floods
- Even though each fake webhook will fail HMAC verification, the SHA256 computation is CPU-intensive
- Recommended: use `express-rate-limit`, Nginx rate limiting, or your cloud provider's WAF
- Suggested limit: 100 requests/minute per IP on webhook endpoints

### Secret Protection
- All credentials are **automatically redacted** in logs and error messages
- Sensitive fields (`saltKey`, `merchantKey`, `secret`, `password`, `token`, `apiKey`) are masked
- Debug mode respects masking — secrets never appear in console output
- Error messages from PSP APIs are truncated to prevent leaking internal details

### Network Security
- **30-second request timeout** (configurable) — prevents hanging connections
- All PSP API calls use HTTPS
- No data is stored or cached by the SDK

### Supply Chain Security
- **Minimal runtime dependencies**: only `qrcode` (for QR image generation); verified with `npm audit --omit=dev --audit-level=high` in CI
- No `postinstall` scripts in `upipay` or `@upipay/qr`
- Explicit `files` allowlist in `package.json` (`dist`, `README.md`, `CHANGELOG.md`, `LICENSE` for `upipay`; `dist`, `README.md` for `@upipay/qr`)
- Least-privilege GitHub Actions (`permissions: contents: read` globally; `id-token: write` scoped strictly to the publish job; all actions pinned to immutable 40-char commit SHAs; `npm ci --ignore-scripts` in publish job)
- `main` branch protected via GitHub Ruleset (blocks force pushes/deletions, requires linear history, PRs, and passing Node 18/20/22 CI checks)
- npm provenance attestation (`--provenance`) enabled on publish (compatible with npm OIDC Trusted Publishing)

## What UPIPay Does NOT Do

- ❌ Does NOT store any payment data
- ❌ Does NOT log sensitive customer information
- ❌ Does NOT make network requests except to the PSP APIs you configure
- ❌ Does NOT use `eval()`, `Function()`, or dynamic code execution
- ❌ Does NOT require any lifecycle scripts (`preinstall`, `postinstall`)

## Supported Node.js Versions

| Version | Status | Tested in CI |
|:--------|:-------|:-------------|
| 22.x    | ✅ Maintenance LTS | ✅ Yes |
| 20.x    | ⚠️ EOL (Apr 2026) — compatible | ✅ Yes |
| 18.x    | ⚠️ EOL (Apr 2025) — legacy `engines` floor | ✅ Yes |
| < 18    | ❌ Unsupported | ❌ No |
