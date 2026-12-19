import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isWalletAddress, sameAddress } from '../shared/kite-wallet.js';

export const validKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function orderStore(filename, payment) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, updated INTEGER NOT NULL,
      payer TEXT, result TEXT, tx TEXT
    );
  `);
  const id = key => createHash('sha256').update([payment.mode, payment.payTo.toLowerCase(), key].join(':')).digest('hex');
  const reserve = db.prepare(`
    INSERT INTO orders (id,status,updated,payer) VALUES (?, 'processing', ?, ?)
    ON CONFLICT(id) DO UPDATE SET status='processing', updated=excluded.updated,
      payer=excluded.payer, result=NULL, tx=NULL WHERE orders.status='failed'
  `);
  const change = db.prepare('UPDATE orders SET status=?, updated=?, result=?, tx=? WHERE id=? AND status=?');
  const find = db.prepare('SELECT status, updated, payer, result, tx FROM orders WHERE id=?');
  return {
    close: () => db.close(),
    reserve(key, payer) {
      return reserve.run(id(key), Date.now(), isWalletAddress(payer) ? payer : null).changes === 1;
    },
    change(key, from, to, result, tx) {
      return change.run(to, Date.now(), result ? JSON.stringify(result) : null, tx ?? null, id(key), from).changes === 1;
    },
    get(key) {
      if (!validKey(key)) return;
      const row = find.get(id(key));
      if (!row) return;
      const { result, ...order } = row;
      if (order.status === 'settled') order.result = JSON.parse(result);
      return order;
    }
  };
}

// Keep the reservation through ambiguous outcomes, even when the HTTP client disconnects.
export function trackedPayments(client, store, payment) {
  const context = new AsyncLocalStorage();
  const facilitator = {
    getSupported: () => client.getSupported(),
    verify: (...args) => client.verify(...args),
    async settle(...args) {
      const order = context.getStore();
      if (!order) return client.settle(...args);
      const { key, response, payer } = order;
      if (!order.started) {
        if (!response || !store.change(key, 'processing', 'settling', response)) {
          throw new Error('Unable to reserve settlement');
        }
        order.started = true;
      }
      let receipt;
      try {
        receipt = await client.settle(...args);
      } catch (error) {
        const pending = error.errorReason === 'settlement_pending';
        store.change(key, 'settling', pending ? 'settling' : 'uncertain', response, error.transaction || store.get(key).tx);
        throw error;
      }
      if (receipt.errorReason === 'settlement_pending' && !receipt.success) {
        store.change(key, 'settling', 'settling', response, receipt.transaction);
        return receipt;
      }
      const local = payment.mode === 'local';
      const pattern = local ? /^demo-[a-f0-9]{64}$/ : /^0x[a-f0-9]{64}$/i;
      if (receipt.success === true && receipt.network === payment.network &&
          pattern.test(receipt.transaction) && (!payer || !receipt.payer || sameAddress(receipt.payer, payer))) {
        store.change(key, 'settling', 'settled', { ...response, receipt }, receipt.transaction);
      } else if (receipt.success === false && !receipt.transaction && !store.get(key).tx) {
        store.change(key, 'settling', 'failed');
      } else {
        store.change(key, 'settling', 'uncertain', response, receipt.transaction || store.get(key).tx);
        if (receipt.success) throw new Error('Unexpected settlement receipt');
      }
      return receipt;
    }
  };
  return {
    facilitator,
    run(key, payer, res, next) {
      if (!store.reserve(key, payer)) return res.status(409).json({ error: 'Order already submitted. Check its receipt.' });
      const order = { key, payer };
      res.locals.order = order;
      res.once('finish', () => {
        if (!order.started) store.change(key, 'processing', 'failed');
        else store.change(key, 'settling', 'uncertain', order.response, store.get(key).tx);
      });
      return context.run(order, next);
    }
  };
}
