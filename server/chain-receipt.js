import { createPublicClient, erc20Abi, http, parseEventLogs } from 'viem';
import { isWalletAddress, sameAddress } from '../shared/kite-wallet.js';

export function paymentReader(mode) {
  const rpc = {
    'kite-testnet': 'https://rpc-testnet.gokite.ai',
    passport: 'https://mainnet.base.org'
  }[mode];
  if (rpc) return createPublicClient({ transport: http(rpc, { timeout: 5000, retryCount: 0 }) });
}

export async function checkTransfer(client, order, payment) {
  if (!client || !/^0x[a-f0-9]{64}$/i.test(order.tx)) return { status: 'unavailable' };
  const payer = order.payer || order.result?.receipt.payer;
  if (!isWalletAddress(payer)) return { status: 'missing-payer' };
  if ('eip155:' + await client.getChainId() !== payment.network) return { status: 'wrong-network' };
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: order.tx });
  } catch (error) {
    if (error.name === 'TransactionReceiptNotFoundError') return { status: 'pending' };
    throw error;
  }
  if (receipt.transactionHash.toLowerCase() !== order.tx.toLowerCase()) return { status: 'mismatch' };
  if (receipt.status !== 'success') return { status: 'reverted' };
  const transfers = parseEventLogs({
    abi: erc20Abi, eventName: 'Transfer', strict: true,
    logs: receipt.logs.filter(log => !log.removed && sameAddress(log.address, payment.asset))
  });
  const matching = transfers.filter(({ args }) => sameAddress(args.from, payer) && sameAddress(args.to, payment.payTo));
  if (matching.length !== 1 || matching[0].args.value !== BigInt(payment.amount)) return { status: 'mismatch' };
  return {
    status: 'matched', block: String(receipt.blockNumber), payer, recipient: payment.payTo,
    asset: payment.asset, amount: payment.amount, network: payment.network, transaction: order.tx
  };
}
