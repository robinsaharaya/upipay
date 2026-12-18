# Contributing to UPIPay

Thanks for helping make free UPI payments accessible to every Indian developer! 🇮🇳

## Development Setup

```bash
git clone https://github.com/robinsaharaya/upipay.git
cd upipay
npm install
npm run build         # Build @upipay/qr, upipay, and example
npm run typecheck     # TypeScript strict check across all workspaces
npm test              # Run all tests (Vitest)
npm run test:coverage # Run tests with enforced v8 coverage thresholds
npm run pack:dry-run  # Verify publishable npm tarballs
```

## Project Structure

```
packages/
├── qr/                 # @upipay/qr — zero-credential, browser-safe UPI QR & deep links (SSOT)
└── upipay/             # upipay — main SDK (bundles @upipay/qr; 1 runtime dep: qrcode)
    └── src/
        ├── types.ts
        ├── errors.ts
        ├── client.ts
        ├── index.ts
        ├── interfaces/psp-adapter.ts
        ├── adapters/   # phonepe-v2.ts, phonepe.ts (legacy), paytm.ts
        ├── upi/qr.ts   # re-exports @upipay/qr
        └── utils/      # crypto, currency, ip-guard, logger, retry, sanitize, validation
examples/
└── node-server/        # Type-checked minimal HTTP server example
```

## Adding a New Free PSP

1. Create `packages/upipay/src/adapters/your-psp.ts` implementing `IPSPAdapter`
2. Add credential types to `packages/upipay/src/types.ts`
3. Add provider to `Provider` union type
4. Add required credentials to `packages/upipay/src/utils/validation.ts`
5. Register in `packages/upipay/src/client.ts` → `createAdapter()`
6. Add subpath export in `packages/upipay/package.json` and `packages/upipay/tsup.config.ts`
7. Write mocked HTTP tests in `packages/upipay/tests/`
8. Update `README.md`

## Important Rules

### Only Free PSPs
We only support PSPs that offer **zero-commission** merchant accounts. Do not add paid payment gateways (Razorpay PG, Stripe, etc.). The whole point of UPIPay is avoiding middleman fees.

### Security First
- All webhook verification must use `constantTimeEqual` (never `===` for signatures)
- All credentials must be validated before use
- Never log sensitive data — use the `Logger` class which auto-masks secrets
- All URLs must be validated against dangerous schemes

### Code Quality
- TypeScript strict mode — no `any` without justification
- Every public function needs JSDoc comments
- All changes need tests

## Submitting a PR

1. Fork and create a branch: `git checkout -b feat/your-feature`
2. Make changes and add tests
3. Run `npm run build && npm run typecheck && npm run test:coverage && npm run pack:dry-run`
4. Submit a PR to `main` (all required Node 18/20/22 CI checks must pass)

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
