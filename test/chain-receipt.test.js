import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeEventTopics, erc20Abi, toHex } from 'viem';
import { paymentConfig } from '../server/payments.js';
import { checkTransfer } from '../server/chain-receipt.js';

const payer = '0x' + '11'.repeat(20);
const payTo = '0x' + '22'.repeat(20);
const other = '0x' + '33'.repeat(20);
const order = { payer, tx: '0x' + '44'.repeat(32) };

for (const mode of ['passport', 'kite-testnet']) {
  test(mode + ' checks the chain, transaction and ERC-20 Transfer log', async () => {
    const { info } = paymentConfig(mode, { PAY_TO: payTo });
    const transfer = (from = payer, to = payTo) => ({
      address: info.asset, data: toHex(BigInt(info.amount), { size: 32 }),
      topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } })
    });
    const receipt = { transactionHash: order.tx, status: 'success', blockNumber: 12n, logs: [transfer()] };
    const reader = {
      getChainId: async () => Number(info.network.split(':')[1]),
      getTransactionReceipt: async ({ hash }) => {
        assert.equal(hash, order.tx);
        return receipt;
      }
    };
    const check = () => checkTransfer(reader, order, info);
    assert.equal((await check()).status, 'matched');
    for (const logs of [
      [], [transfer(other)], [transfer(payer, other)], [transfer(), transfer()],
      [{ ...transfer(), address: other }], [{ ...transfer(), removed: true }],
      [{ ...transfer(), data: toHex(BigInt(info.amount) - 1n, { size: 32 }) }]
    ]) {
      receipt.logs = logs;
      assert.equal((await check()).status, 'mismatch');
    }
    receipt.status = 'reverted';
    assert.equal((await check()).status, 'reverted');
    reader.getTransactionReceipt = async () => { throw Object.assign(new Error(), { name: 'TransactionReceiptNotFoundError' }); };
    assert.equal((await check()).status, 'pending');
    reader.getChainId = async () => 1;
    assert.equal((await check()).status, 'wrong-network');
  });
}
