import { getService, mountShell, paymentNetworks, readHistory, readJson, saveRecord, transferCheck } from './shell.js';

mountShell();
const root = document.getElementById('page');
const title = {
  '/': ['Developer console', 'Service Console', 'Request a service report through x402.'],
  '/services': ['Services', 'Service catalog', 'Explore the service registered on the configured chain.'],
  '/passport': ['Integration', 'Kite Agent Passport', 'Connect an official Passport agent as an external x402 payer.'],
  '/requests': ['Activity', 'Requests & receipts', 'Inspect calls made from this browser.'],
  '/registry': ['On-chain configuration', 'Service registry', 'Read the current ServiceRegistry entry from the configured RPC.']
}[location.pathname];

const [eyebrow, heading, subtitle] = title;
document.title = heading + ' · Kite Service Console';
root.innerHTML = `
  <section class="hero">
    <div><p class="eyebrow">${eyebrow}</p><h1>${heading}</h1><p class="subtitle">${subtitle}</p></div>
    <div class="orbit" aria-hidden="true"><i></i><i></i><i></i><b></b><b></b><b></b></div>
  </section>
  <div id="content" class="stack"></div>`;
const content = document.getElementById('content');
const value = (id, text) => { document.getElementById(id).textContent = text; };
const money = payment => payment.displayPrice + ' · ' + paymentNetworks[payment.mode];

function overview(service) {
  content.innerHTML = `
    <div class="summary">
      <section class="panel">
        <div class="panel-title"><h2>Run a service request</h2><span id="availability" class="badge"></span></div>
        <p>Get payment terms, submit an authorization and inspect the report and receipt.</p>
        <a class="primary inline-primary" href="/services/status-report">Open service</a>
      </section>
      <section class="panel">
        <h2>Environment</h2>
        <dl class="rows">
          <div><dt>Payment</dt><dd id="payment"></dd></div>
          <div><dt>Registry</dt><dd id="chain"></dd></div>
        </dl>
        <a href="/passport">Passport integration</a>
      </section>
    </div>`;
  value('availability', service.available ? 'Enabled' : 'Unavailable');
  document.getElementById('availability').classList.add(service.available ? 'good' : 'bad');
  value('payment', money(service.payment));
  value('chain', 'EVM chain ' + service.registry.chainId);
}

function catalog(service) {
  content.innerHTML = `
    <article class="panel catalog-card">
      <div><h2 id="name"></h2><div class="endpoint"><span>GET</span><code>/api/report</code></div></div>
      <span class="badge" id="status"></span>
      <dl class="rows">
        <div><dt>Price</dt><dd id="price"></dd></div>
        <div><dt>Config version</dt><dd id="version"></dd></div>
      </dl>
      <div class="toolbar"><a class="primary inline-primary" href="/services/status-report">View service &amp; request</a></div>
    </article>`;
  value('name', service.registry.name || 'Service status report');
  value('status', service.available ? 'Enabled' : 'Unavailable');
  document.getElementById('status').classList.add(service.available ? 'good' : 'bad');
  value('price', money(service.payment));
  value('version', service.registry.version === '0' ? 'Unregistered' : 'v' + service.registry.version);
}

function passport(service) {
  const mode = service.payment.mode;
  content.innerHTML = `
    <div class="summary">
      <section class="panel">
        <h2>Integration status</h2>
        <dl class="rows">
          <div><dt>Configured mode</dt><dd id="configured"></dd></div>
          <div><dt>Facilitator</dt><dd id="facilitator"></dd></div>
          <div><dt>Passport session</dt><dd id="session-status"></dd></div>
        </dl>
        <button class="secondary" id="check" type="button">Check facilitator</button>
        <p class="conditions" id="capability" role="status"></p>
      </section>
      <section class="panel">
        <h2>Connect an agent</h2>
        ${mode === 'passport' ? `
          <ol class="prose">
            <li>Set up a Passport agent and fund its wallet with Base USDC.</li>
            <li>Approve a session for the merchant and payment terms.</li>
            <li>Run the official client command shown alongside your service quote.</li>
          </ol>` : `
          <p class="prose">Passport uses the Base USDC merchant profile. Configure Passport mode to get an agent payment command and approve the session in Passport.</p>`}
        <div class="toolbar">
          ${mode === 'passport' ? '<a class="secondary" href="/services/status-report">Open service</a>' : ''}
          <a class="secondary" href="https://docs.gokite.ai/passport/payments">Official payment guide</a>
        </div>
      </section>
    </div>`;
  value('configured', mode === 'passport' ? 'Passport · Base USDC' : paymentNetworks[mode]);
  value('session-status', mode === 'passport' ? 'External · unverified' : 'Outside this payment mode');
  value('facilitator', mode === 'local' ? 'In-process simulator' : 'Pieverse x402 v2');
  value('capability', {
    local: 'This preview uses demo authorizations. Switch the server to Passport mode for an official payer.',
    passport: 'A facilitator capability check is read-only. Session and settlement are verified during a paid request.',
    'kite-testnet': 'This check covers the Kite Testnet x402 facilitator. Passport uses a separate Base USDC profile.'
  }[mode]);
  const button = document.getElementById('check');
  button.disabled = mode === 'local';
  button.addEventListener('click', async () => {
    button.disabled = true;
    value('capability', 'Checking advertised facilitator capabilities…');
    try {
      const check = await readJson(await fetch('/api/integration', { signal: AbortSignal.timeout(25_000) }));
      value('capability', check.supported
        ? 'The facilitator currently advertises x402 v2 exact on ' + service.payment.network + '.'
        : 'The facilitator did not advertise this network and scheme.');
    } catch (error) {
      value('capability', error.message);
    } finally {
      button.disabled = false;
    }
  });
}

function registry(service) {
  const entry = service.registry;
  content.innerHTML = `
    <section class="panel">
      <div class="panel-title"><h2 id="name"></h2><span class="badge cyan" id="block"></span></div>
      <dl class="rows">
        <div><dt>Network</dt><dd id="network"></dd></div>
        <div><dt>Contract</dt><dd class="address"><code id="address"></code><button class="copy" id="copy" type="button">Copy</button></dd></div>
        <div><dt>Service ID</dt><dd id="id"></dd></div>
        <div><dt>HTTP path</dt><dd id="path"></dd></div>
        <div><dt>Config version</dt><dd id="version"></dd></div>
        <div><dt>Contract state</dt><dd id="status"></dd></div>
      </dl>
      <p class="conditions">The contract supplies service metadata and availability. The x402 facilitator verifies and settles payments.</p>
      <span class="sr-only" role="status" id="copied"></span>
    </section>`;
  value('name', entry.name || 'Service status report');
  value('block', 'Block ' + entry.block);
  value('network', (entry.chainId === 31337 ? 'Local Anvil' : 'EVM chain') + ' · ' + entry.chainId);
  value('address', entry.address);
  value('id', entry.id);
  value('path', entry.path || 'Unregistered');
  value('version', entry.version === '0' ? 'Unregistered' : 'v' + entry.version);
  value('status', entry.enabled ? 'Enabled' : 'Disabled');
  document.getElementById('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(entry.address);
      value('copy', 'Copied');
      value('copied', 'Contract address copied');
    } catch {
      value('copied', 'Clipboard unavailable');
      value('copy', 'Copy failed');
    }
  });
}

async function lookup(key, output, button, label) {
  button.disabled = true;
  output.textContent = 'Checking order…';
  try {
    const response = await fetch('/api/orders/' + key, { signal: AbortSignal.timeout(10_000) });
    if (response.status === 404) {
      output.textContent = 'No saved payment in this environment. Quotes alone do not create an order.';
      return;
    }
    const order = await readJson(response);
    const states = {
      processing: 'Payment verification started',
      settling: 'Settlement requested',
      uncertain: 'Settlement unconfirmed. Check the payment before submitting again.',
      settled: 'Settled',
      failed: 'Request failed before a successful settlement'
    };
    output.textContent = states[order.status] + ' · ' + new Date(order.updated).toLocaleString();
    if (/^0x[a-f0-9]{64}$/i.test(order.tx)) {
      const controls = document.createElement('div');
      controls.className = 'toolbar';
      output.append(controls);
      transferCheck(controls, key);
    }
    if (order.result) {
      const { report, sha256, mode, receipt } = order.result;
      const bytes = new TextEncoder().encode(JSON.stringify(report));
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      if (digest !== sha256 || !receipt.success) throw new Error('Report or receipt verification failed.');
      const data = { report, sha256, receipt };
      saveRecord({ id: key, date: new Date(order.updated).toISOString(), mode, status: 'HTTP 200', data });
      if (label) label.textContent = 'HTTP 200 · ' + paymentNetworks[mode];
      const detail = document.createElement('pre');
      detail.textContent = JSON.stringify(data, null, 2);
      if (label) output.nextElementSibling.replaceWith(detail);
      else output.append(detail);
    }
  } catch (error) {
    output.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function requests() {
  content.innerHTML = `
    <section class="panel">
      <h2>Recent requests</h2>
      <p class="conditions">This browser remembers the latest 20 requests. Use the order key to recover a saved receipt after a restart.</p>
      <form id="lookup" class="toolbar">
        <input aria-label="Order key" placeholder="Paste an order key" required pattern="[a-f0-9]{64}" autocomplete="off">
        <button class="secondary">Look up order</button>
      </form>
      <div id="lookup-result" role="status"></div>
      <div class="records" id="records"></div>
      <a class="text-link" href="/services/status-report">Open service</a>
    </section>`;
  const form = document.getElementById('lookup');
  form.addEventListener('submit', event => {
    event.preventDefault();
    lookup(form.querySelector('input').value, document.getElementById('lookup-result'), form.querySelector('button'));
  });
  const list = document.getElementById('records');
  const records = readHistory();
  if (records.length === 0) {
    list.textContent = 'No requests yet.';
    list.classList.add('prose');
  }
  for (const record of records) {
    const element = document.createElement('details');
    element.className = 'record';
    const summary = document.createElement('summary');
    const date = new Date(record.date);
    summary.textContent = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'medium'
    }).format(date);
    const status = document.createElement('span');
    status.className = 'status-label';
    status.textContent = record.status + ' · ' + paymentNetworks[record.mode];
    const details = document.createElement('pre');
    details.textContent = JSON.stringify(record.data, null, 2);
    summary.append(status);
    const button = document.createElement('button');
    button.className = 'secondary';
    button.textContent = 'Refresh order';
    const result = document.createElement('div');
    result.setAttribute('role', 'status');
    const key = document.createElement('p');
    key.className = 'conditions order-key';
    key.textContent = 'Private order key · ' + record.id;
    button.addEventListener('click', () => lookup(record.id, result, button, status));
    element.append(summary, key, button, result, details);
    list.append(element);
  }
}

const views = { '/': overview, '/services': catalog, '/passport': passport, '/registry': registry };

if (location.pathname === '/requests') {
  requests();
  getService().catch(() => value('mode', 'Mode unavailable'));
} else {
  content.innerHTML = '<p class="prose" role="status">Reading service registration…</p>';
  try {
    views[location.pathname](await getService());
  } catch (error) {
    content.innerHTML = '<section class="panel"><p id="error" class="error" role="status"></p><a class="secondary" href="">Reload page</a></section>';
    value('error', error.message);
    value('mode', 'Mode unavailable');
  }
}
