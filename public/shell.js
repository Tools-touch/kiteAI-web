const links = [
  ['/', 'Overview'],
  ['/services', 'Services'],
  ['/passport', 'Passport'],
  ['/requests', 'Requests'],
  ['/registry', 'Registry']
];

export const paymentNetworks = {
  local: 'Local simulation',
  passport: 'Base mainnet',
  'kite-testnet': 'KiteAI Testnet'
};

export function mountShell() {
  const shell = document.getElementById('shell');
  if (!shell) return;
  shell.innerHTML = `
    <div class="topbar-inner">
      <a href="/" class="brand"><span class="kite" aria-hidden="true"></span><span>Kite Service Console</span></a>
      <span class="badge mode" id="mode">Loading mode</span>
    </div>
    <nav class="nav" aria-label="Console navigation">
      ${links.map(([url, name]) => `<a href="${url}">${name}</a>`).join('')}
    </nav>`;
  const path = location.pathname === '/services/status-report' ? '/services' : location.pathname;
  shell.querySelector(`.nav a[href="${path}"]`)?.setAttribute('aria-current', 'page');
}

export function showMode(mode) {
  const badge = document.getElementById('mode');
  if (!badge) return;
  badge.textContent = mode === 'passport' ? 'Passport · Base mainnet' : paymentNetworks[mode];
}

export async function readJson(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new Error((body && body.error) || 'HTTP ' + response.status);
  }
  if (body === null || typeof body !== 'object') {
    throw new Error('Unexpected response format.');
  }
  return body;
}

export async function getService() {
  const service = await readJson(await fetch('/api/service', { signal: AbortSignal.timeout(10_000) }));
  if (service && service.payment) {
    showMode(service.payment.mode);
  }
  return service;
}

const historyKey = 'kite-console-requests-v1';

export function readHistory() {
  try {
    const records = JSON.parse(localStorage.getItem(historyKey) || '[]');
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

export function saveRecord(record) {
  try {
    const records = readHistory().filter(entry => entry.id !== record.id);
    localStorage.setItem(historyKey, JSON.stringify([record, ...records].slice(0, 20)));
    return true;
  } catch {
    return false;
  }
}

const transferMessages = {
  pending: 'Waiting for a mined transaction.',
  reverted: 'Transaction reverted.',
  mismatch: 'Transfer details differ from this order.',
  'missing-payer': 'Payer unavailable for comparison.',
  'wrong-network': 'RPC returned a different network.',
  unavailable: 'No chain transaction available.'
};

function transferMessage(result) {
  if (result.status === 'matched') {
    return 'Token, amount, payer and recipient matched at block ' + result.block + '.';
  }
  return transferMessages[result.status] || 'Unable to verify transfer.';
}

export function transferCheck(container, key) {
  container.replaceChildren();
  const button = document.createElement('button');
  button.className = 'secondary';
  button.textContent = 'Check on-chain transfer';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  container.append(button, status);
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Reading payment network…';
    try {
      const result = await readJson(await fetch('/api/orders/' + key + '/transfer', {
        signal: AbortSignal.timeout(12_000)
      }));
      status.textContent = transferMessage(result);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
