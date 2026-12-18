# `@upipay/qr`

[![CI](https://github.com/robinsaharaya/upipay/actions/workflows/ci.yml/badge.svg)](https://github.com/robinsaharaya/upipay/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)](https://github.com/robinsaharaya/upipay/blob/main/LICENSE)

Zero-credential, browser-safe NPCI-compliant UPI QR code, payment URI, and app deep-link generator. Works in Node.js, React, Next.js, Vue, Svelte, and plain browsers.

- Full documentation: [github.com/robinsaharaya/upipay](https://github.com/robinsaharaya/upipay#readme)
- Author: **Robin Saharaya** (`robinsaharaya@gmail.com`)

```ts
import { generateUPIQR, buildIntentLinks, buildGooglePayUPIRequest } from '@upipay/qr';

const qr = await generateUPIQR({
  vpa: 'mybusiness@ybl',
  name: 'My Business',
  amount: 500,
  orderId: 'order_123',
});

const links = buildIntentLinks(qr.upiUri);
// links.generic, links.phonepe, links.gpay (tez://), links.gpayApp (gpay://),
// links.paytm, links.bhim, links.androidIntent

const gpayRequest = buildGooglePayUPIRequest({
  vpa: 'mybusiness@okhdfcbank',
  name: 'My Business',
  amount: 500,
  orderId: 'order_123',
  mc: '5411',
  referenceUrl: 'https://mybusiness.com/orders/order_123',
});
```
