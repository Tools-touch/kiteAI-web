const byId = id => document.getElementById(id);

export function walletPanel(onChange, onError) {
  let api;
  let provider;
  let state = {};
  let revision = 0;
  let locked = false;
  let loading = false;
  const connect = byId('wallet-connect');
  const switchChain = byId('wallet-switch');
  const switchAccount = byId('wallet-account');
  const disconnect = byId('wallet-disconnect');
  const refresh = byId('wallet-refresh');
  const onKite = () => Boolean(state.address) && state.chainId === api.kiteChain;

  function render() {
    byId('wallet-address').textContent = state.address || 'Disconnected';
    byId('wallet-network').textContent = onKite() ? 'KiteAI Testnet · ' + state.chainId
      : state.chainId ? 'Chain ' + state.chainId : '—';
    byId('wallet-token').textContent = state.funds?.pieUSD ?? '—';
    byId('wallet-native').textContent = state.funds?.kite ?? '—';
    const status = byId('balance-status');
    status.textContent = state.status || '';
    status.classList.toggle('error', Boolean(state.status));
    connect.hidden = Boolean(state.address);
    switchAccount.hidden = disconnect.hidden = !state.address;
    switchChain.hidden = !state.address || onKite();
    refresh.hidden = !onKite();
    for (const button of [connect, switchAccount, switchChain, refresh, disconnect]) {
      button.disabled = locked || loading;
    }
    refresh.textContent = loading ? 'Checking…' : 'Refresh balances';
  }

  async function sync() {
    if (!provider) return;
    const current = ++revision;
    loading = true;
    render();
    try {
      const next = await api.readWallet(provider);
      if (current !== revision) return;
      if (state.address !== next.address || state.chainId !== next.chainId) onChange();
      state = next;
      if (onKite()) {
        const funds = await api.balances(provider, state.address);
        if (current !== revision) return;
        state.funds = funds;
        if (!funds.sufficient) state.status = 'At least 0.01 pieUSD is required. Refresh after funding.';
      }
    } catch {
      if (current !== revision) return;
      state.funds = undefined;
      state.status = 'Wallet data unavailable. Refresh to try again.';
      onChange();
    } finally {
      if (current === revision) {
        loading = false;
        onChange(false);
      }
    }
  }

  function changed() {
    state = {};
    onChange();
    void sync();
  }

  function detach() {
    revision++;
    provider?.removeListener?.('accountsChanged', changed);
    provider?.removeListener?.('chainChanged', changed);
    provider?.removeListener?.('disconnect', detach);
    provider = undefined;
    state = {};
    loading = false;
    onChange();
  }

  async function interact(operation) {
    if (loading || locked) return;
    loading = true;
    render();
    try {
      if (!provider) {
        const injected = window.ethereum;
        if (typeof injected?.request !== 'function' || typeof injected.on !== 'function') {
          throw new Error('An injected EVM wallet is required for browser payments.');
        }
        api = await import('/assets/wallet.js');
        provider = injected;
        provider.on('accountsChanged', changed);
        provider.on('chainChanged', changed);
        provider.on('disconnect', detach);
      }
      onError('');
      await operation(api, provider);
    } catch (error) {
      onError(error.code === 4001 ? 'Wallet request declined.' : error.code === 4902
        ? 'Add KiteAI Testnet (chain 2368) in your wallet, then switch to it.'
        : 'Check your wallet. You can also switch accounts in the extension.');
    } finally {
      loading = false;
      if (provider) await sync();
      else render();
    }
  }

  connect.addEventListener('click', () => interact((client, wallet) => client.connectWallet(wallet)));
  switchChain.addEventListener('click', () => interact((client, wallet) => client.switchWalletChain(wallet)));
  switchAccount.addEventListener('click', () => interact((_client, wallet) =>
    wallet.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })));
  refresh.addEventListener('click', sync);
  disconnect.addEventListener('click', detach);

  return {
    ready: () => onKite() && state.funds?.sufficient && !loading,
    address: () => state.address,
    refresh: sync,
    makeQuote: input => api.walletQuote({ ...input, address: state.address }),
    sign: (quote, isCurrent) => api.signWalletQuote(provider, quote, isCurrent),
    lock(value) {
      locked = value;
      render();
    }
  };
}
