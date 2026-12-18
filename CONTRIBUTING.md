# Contributing to UPIPay

Thanks for helping make free UPI payments accessible to every Indian developer! 🇮🇳

## Development Setup

```bash
git clone https://github.com/robinsaharaya/upipay.git
cd upipay
npm install
npm test          # Run tests
npm run typecheck # TypeScript check
npm run build     # Build ESM + CJS + types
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
        ├── adapters/   # phonepe.ts, paytm.ts
        ├── upi/qr.ts   # re-exports @upipay/qr
        └── utils/      # crypto, currency, ip-guard, logger, retry, sanitize, validation
examples/
└── node-server/        # Type-checked minimal HTTP server example
```

## Adding a New Free PSP

1. Create `src/adapters/your-psp.ts` implementing `IPSPAdapter`
2. Add credential types to `src/types.ts`
3. Add provider to `Provider` union type
4. Add required credentials to `src/utils/validation.ts`
5. Register in `src/client.ts` → `createAdapter()`
6. Add subpath export in `package.json` and `tsup.config.ts`
7. Write tests in `tests/`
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
3. Run `npm test && npm run typecheck && npm run build`
4. Submit PR with clear description

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
