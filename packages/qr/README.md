# `@upipay/qr`

Zero-credential, browser-safe NPCI-compliant UPI QR code, payment URI, and app deep-link generator. Works in Node.js, React, Next.js, Vue, Svelte, and plain browsers.

See the main repository documentation at [github.com/robinsaharaya/upipay](https://github.com/robinsaharaya/upipay).

```ts
import { generateUPIQR, buildUPIUri, buildIntentLinks } from '@upipay/qr';

const qr = await generateUPIQR({
  vpa: 'mybusiness@ybl',
  name: 'My Business',
  amount: 500,
  orderId: 'order_123',
});

const links = buildIntentLinks(qr.upiUri);
// links.generic, links.phonepe, links.gpay (tez://), links.gpayApp (gpay://), links.paytm, links.bhim, links.androidIntent
```
