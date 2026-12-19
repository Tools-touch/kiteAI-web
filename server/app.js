import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { paymentMiddleware, x402ResourceServer } from '@x402/express';
import { localFacilitator } from './payments.js';
import { REPORT_PATH } from './registry.js';
import { checkTransfer, paymentReader } from './chain-receipt.js';
import { orderStore, trackedPayments, validKey } from './orders.js';
import { walletQuotes } from './wallet-quotes.js';
import { walletBrowserAsset } from './wallet-asset.js';
import { KITE_WALLET } from '../shared/kite-wallet.js';

const font = fileURLToPath(new URL('../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', import.meta.url));
const views = fileURLToPath(new URL('./views', import.meta.url));
const publicFiles = fileURLToPath(new URL('../public', import.meta.url));

function available(service) {
  return service.enabled && service.version !== '0' && service.path === REPORT_PATH;
}

function createReport(service) {
  return {
    reportId: randomUUID(),
    generatedAt: new Date().toISOString(),
    status: 'operational',
    registry: service
  };
}

export function createApp({ registry, payment, publicOrigin, facilitator, report = createReport, now, orders, reader = paymentReader(payment.info.mode) }) {
  const app = express();
  app.disable('x-powered-by');
  app.enable('case sensitive routing');
  app.enable('strict routing');
  const { info, price, requirements } = payment;
  const resource = publicOrigin && publicOrigin + REPORT_PATH;
  const quotes = walletQuotes({ payment: info, resource, now });
  const local = info.mode === 'local' ? localFacilitator(requirements) : undefined;
  const store = orders ?? orderStore(':memory:', info);
  const tracked = trackedPayments(facilitator ?? local ?? payment.facilitator, store, info);
  const paymentServer = new x402ResourceServer(tracked.facilitator)
    .register(info.network, new ExactEvmScheme());
  const paymentGate = paymentMiddleware({
    ['GET ' + REPORT_PATH]: {
      accepts: {
        scheme: requirements.scheme, network: info.network, payTo: requirements.payTo,
        price, maxTimeoutSeconds: requirements.maxTimeoutSeconds
      },
      ...(resource && { resource }),
      description: 'Service status and registry report',
      mimeType: 'application/json'
    }
  }, paymentServer);

  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const readRegistry = async (res) => {
    try {
      return await registry.read();
    } catch {
      res.status(503).json({ error: 'Service registry is unavailable' });
    }
  };

  app.get('/api/service', async (_req, res) => {
    const registryEntry = await readRegistry(res);
    if (!registryEntry) return;
    res.json({
      registry: registryEntry, available: available(registryEntry), payment: info,
      ...(publicOrigin && { endpoint: publicOrigin + REPORT_PATH })
    });
  });

  app.get('/api/integration', async (_req, res) => {
    if (local) return res.json({ mode: info.mode, supported: null, sessionVerified: false });
    try {
      const { kinds } = await (facilitator ?? payment.facilitator).getSupported();
      const supported = kinds.some(kind => kind.x402Version === 2 &&
        kind.scheme === 'exact' && kind.network === info.network);
      res.json({ mode: info.mode, supported, sessionVerified: false });
    } catch {
      res.status(502).json({ error: 'Facilitator capability check failed' });
    }
  });

  app.get('/api/runs/:key', (req, res) => {
    const order = store.get(req.params.key);
    if (!order?.result) return res.status(404).json({ error: 'No settled result for this request' });
    res.json(order.result);
  });

  app.get('/api/orders/:key/transfer', async (req, res) => {
    const order = store.get(req.params.key);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    try {
      res.json(await checkTransfer(reader, order, info));
    } catch {
      res.status(502).json({ error: 'Chain lookup unavailable. Check again later.' });
    }
  });

  app.get('/api/orders/:key', (req, res) => {
    const order = store.get(req.params.key);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json(order);
  });

  if (local) {
    app.post('/api/demo/authorize', async (req, res) => {
      const service = await readRegistry(res);
      if (!service) return;
      if (!available(service)) return res.status(503).json({ error: 'Service is disabled or misconfigured' });
      const resource = { url: req.protocol + '://' + req.get('host') + REPORT_PATH, mimeType: 'application/json' };
      res.json({ paymentSignature: encodePaymentSignatureHeader(local.authorize(resource)) });
    });
  }

  app.all(REPORT_PATH, async (req, res, next) => {
    if (req.method !== 'GET') return res.set('Allow', 'GET').status(405).json({ error: 'Use GET' });
    const service = await readRegistry(res);
    if (!service) return;
    if (!available(service)) return res.status(503).json({ error: 'Service is disabled or misconfigured' });
    const signature = req.get('Payment-Signature') || req.get('X-Payment');
    let payload;
    if (signature) {
      try {
        payload = decodePaymentSignatureHeader(signature);
      } catch {
        delete req.headers['payment-signature'];
        delete req.headers['x-payment'];
      }
    }
    const key = req.get('X-Console-Run');
    const quote = quotes.check({
      key: validKey(key) ? key : undefined, wallet: req.get('X-Console-Wallet'),
      payload, version: service.version, hasQuery: req.originalUrl.includes('?')
    });
    if (quote.error) return res.status(quote.status).json({ error: quote.error });
    if (quote.header) res.set('X-Console-Quote', quote.header);
    res.locals.registryVersion = service.version;
    if (payload && key !== undefined && !validKey(key)) {
      return res.status(400).json({ error: 'Invalid order key' });
    }
    quote.consume?.();
    if (payload && key) return tracked.run(key, payload.payload?.authorization?.from, res, next);
    next();
  }, paymentGate, async (_req, res) => {
    const service = await readRegistry(res);
    if (!service) return;
    if (!available(service) || service.version !== res.locals.registryVersion) {
      return res.status(503).json({ error: 'Service configuration changed during the request' });
    }
    try {
      const result = await report(service);
      const sha256 = createHash('sha256').update(JSON.stringify(result)).digest('hex');
      const response = { report: result, sha256, mode: info.mode };
      if (res.locals.order) res.locals.order.response = response;
      res.json(response);
    } catch {
      res.status(502).json({ error: 'Report generation failed' });
    }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found' }));
  if (info.mode === KITE_WALLET.mode) {
    app.get('/assets/wallet.js', async (_req, res) => {
      res.type('text/javascript').send(await walletBrowserAsset());
    });
  }
  app.get('/assets/bricolage.woff2', (_req, res) => res.sendFile(font));
  app.get(['/services', '/passport', '/requests', '/registry'], (_req, res) => {
    res.sendFile('pages.html', { root: views });
  });
  app.get('/services/status-report', (_req, res) => {
    res.sendFile('detail.html', { root: views });
  });
  app.get('/', (_req, res) => res.sendFile('pages.html', { root: views }));
  app.use(express.static(publicFiles, { index: false }));
  return app;
}
