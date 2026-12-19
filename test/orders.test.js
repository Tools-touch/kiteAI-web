import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paymentConfig } from '../server/payments.js';
import { createApp } from '../server/app.js';
import { orderStore } from '../server/orders.js';

test('persist receipts and prevent repeat settlement across service restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'console-orders-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'orders.sqlite');
  const payment = paymentConfig('local', {});
  const registry = { read: async () => ({ enabled: true, path: '/api/report', version: '1' }) };
  const key = '19'.repeat(32);
  async function start() {
    const orders = orderStore(path, payment.info);
    const server = createApp({ registry, payment, orders }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const get = (route, options) => fetch('http://127.0.0.1:' + server.address().port + route, options);
    return {
      get, orders,
      async pay() {
        const auth = await (await get('/api/demo/authorize', { method: 'POST' })).json();
        return get('/api/report', { headers: { 'X-Console-Run': key, 'Payment-Signature': auth.paymentSignature } });
      },
      async close() {
        await new Promise(resolve => server.close(resolve));
        orders.close();
      }
    };
  }
  const first = await start();
  const result = await (await first.pay()).json();
  assert.ok(result.report);
  const pending = '20'.repeat(32);
  first.orders.reserve(pending);
  first.orders.change(pending, 'processing', 'settling', result);
  await first.close();
  const second = await start();
  t.after(() => second.close());
  const recovered = await (await second.get('/api/orders/' + key)).json();
  assert.equal(recovered.status, 'settled');
  assert.deepEqual(recovered.result.report, result.report);
  assert.match(recovered.result.receipt.transaction, /^demo-/);
  assert.equal((await second.pay()).status, 409);
  assert.equal((await second.get('/api/orders/' + pending)).status, 200);
  assert.equal((await second.get('/api/runs/' + pending)).status, 404);
  assert.equal(second.orders.reserve(pending), false);
  const other = orderStore(path, { ...payment.info, mode: 'passport' });
  assert.equal(other.get(key), undefined);
  other.close();
});
