// ============================================================================
// UPIPay — Minimal Node.js HTTP Server Example
// ============================================================================
// Demonstrates zero-dependency integration using Node's built-in `http` module:
// - GET  /health    → server health check
// - POST /qr        → generate NPCI-compliant UPI QR + deep links (no PSP creds)
// - POST /webhook   → verify webhook signature before confirming via checkStatus()

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { generateUPIQR, buildIntentLinks, rupeesToPaise, UPIPay } from 'upipay';

const port = Number(process.env['PORT'] ?? 3000);

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createPhonePeClient(): UPIPay | null {
  const merchantId = process.env['PHONEPE_MERCHANT_ID'];
  const saltKey = process.env['PHONEPE_SALT_KEY'];
  const saltIndex = process.env['PHONEPE_SALT_INDEX'] ?? '1';
  if (!merchantId || !saltKey) return null;

  return new UPIPay({
    provider: 'phonepe',
    environment: process.env['PHONEPE_ENV'] === 'production' ? 'production' : 'sandbox',
    credentials: { merchantId, saltKey, saltIndex },
  });
}

const client = createPhonePeClient();

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') {
      sendJson(res, 200, { ok: true, pspConfigured: client !== null });
      return;
    }

    if (req.method === 'POST' && req.url === '/qr') {
      const raw = await readRawBody(req);
      const body = JSON.parse(raw.toString('utf8')) as {
        vpa: string;
        name: string;
        amount: number;
        orderId: string;
        mc?: string;
      };
      const qr = await generateUPIQR(body);
      const links = buildIntentLinks(qr.upiUri);
      sendJson(res, 200, {
        ...qr,
        amountPaise: rupeesToPaise(body.amount),
        links,
      });
      return;
    }

    if (req.method === 'POST' && req.url === '/webhook') {
      if (!client) {
        sendJson(res, 503, { error: 'PhonePe credentials not configured' });
        return;
      }
      const raw = await readRawBody(req);
      const signature = String(req.headers['x-verify'] ?? '');
      const event = client.verifyWebhook(raw, signature);
      if (!event.verified) {
        sendJson(res, 401, { error: 'Invalid webhook signature' });
        return;
      }
      // Production note: load authoritative expectedAmount from your database
      // and confirm via client.checkStatus(event.orderId, { expectedAmount }).
      sendJson(res, 200, { ok: true, orderId: event.orderId, status: event.status });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
  }
});

server.listen(port, () => {
  console.log(`UPIPay example server listening on http://localhost:${port}`);
});
