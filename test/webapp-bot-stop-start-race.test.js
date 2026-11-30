const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const { JSDOM } = require('../dashboard/node_modules/jsdom');

// Phone bot F2 (Board, 30 Nov 2026): Stop then Start could place two orders, because a trade
// cycle that was part-way through its awaits when Stop was tapped woke up, saw botRunning true
// again (the new Start) and clicked. These tests load the real runtime in jsdom, hold the
// licence check (the first await of every cycle) with a fetch resolved by hand, and count
// orders as clicks on the CALL/PUT buttons. The amount is $1, so the runtime never takes the
// direct-socket path (that path is only used for amounts above $1): button clicks are every order.
//
// AVALISA_RUNTIME_PATH lets the same tests run against another copy of the runtime, e.g. the
// pre-fix one from `git show f138078:mobile-proof/ios/AvalisaMobileProof/ProofRuntime.js`.
const root = path.resolve(__dirname, '..');
const runtimePath = process.env.AVALISA_RUNTIME_PATH
  ? path.resolve(process.env.AVALISA_RUNTIME_PATH)
  : path.join(root, 'mobile-proof/ios/AvalisaMobileProof/ProofRuntime.js');
const runtime = fs.readFileSync(runtimePath, 'utf8');

const BOT_STORAGE_KEY = 'avalisa.mobileProof.botState.v1';
const ALLOWED = { allowed: true, plan: 'basic', tradesRemaining: null, tradesLimit: null, aiTradesAllowance: 10, aiTradesUsed: 0 };

const EXPIRY = '<div class="block--expiration-inputs"><div class="block__title">Time</div><div class="control__value"><div class="value__val">00:00:30</div></div></div>';
const BUTTONS = '<button class="btn-call">CALL</button><button class="btn-put">PUT</button>';
// Amount control as a plain input: the amount step does not wait.
const INPUT_PAGE = `<div>QT Demo USD 100.00</div>${EXPIRY}<input type="number" value="1">${BUTTONS}`;
// Amount control as PO mobile's keypad (no <input>): the amount step awaits the keypad.
const KEYPAD_PAGE = `<div>QT Demo USD 100.00</div>${EXPIRY}
  <div class="block--bet-amount"><span class="amount-field">$10</span></div>
  <div class="modal" hidden>
    ${[1, 2, 3, 4, 5, 6, 7, 8, 9, '.', 0].map(k => `<div class="virtual-keyboard__input">${k}</div>`).join('')}
    <div class="virtual-keyboard__input"><svg viewBox="0 0 10 10"><path d="M0 0"/></svg></div>
  </div>${BUTTONS}`;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label, timeoutMs = 4000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await wait(10);
  }
}

function load(body, { savedBot = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    url: 'https://m.pocketoption.com/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  const hiddenNode = el => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hasAttribute('hidden') || /display:\s*none/i.test(node.getAttribute('style') || '')) return true;
    }
    return false;
  };
  win.Element.prototype.getBoundingClientRect = function rect() {
    const on = !hiddenNode(this);
    return { x: 0, y: 0, top: 0, left: 0, right: on ? 100 : 0, bottom: on ? 30 : 0, width: on ? 100 : 0, height: on ? 30 : 0 };
  };

  const statuses = [];
  win.webkit = { messageHandlers: { avalisaProof: { postMessage(json) {
    try { statuses.push(JSON.parse(json).lastTradeStatus); } catch (_) {}
  } } } };

  // Licence checks are queued and answered by hand while `hold` is on; everything else
  // (and every licence check while `hold` is off) is answered at once.
  const net = { hold: false, pending: [], licenseChecks: 0 };
  const reply = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  win.fetch = (url) => {
    const { pathname } = new URL(String(url));
    if (pathname !== '/api/license/check') return Promise.resolve(reply({ success: true }));
    net.licenseChecks += 1;
    if (!net.hold) return Promise.resolve(reply(ALLOWED));
    return new Promise(resolve => net.pending.push(() => resolve(reply(ALLOWED))));
  };
  net.release = () => { const next = net.pending.shift(); assert.ok(next, 'a licence check is pending'); next(); };
  net.releaseAll = () => { net.hold = false; while (net.pending.length) net.pending.shift()(); };
  net.waitPending = (count, label) => until(() => net.pending.length >= count, label || `${count} pending licence check(s)`);

  const warnings = [];
  win.console = { ...console, log() {}, error() {}, warn: (...args) => warnings.push(args) };

  if (savedBot) win.localStorage.setItem(BOT_STORAGE_KEY, JSON.stringify(savedBot));

  const orders = [];
  win.document.querySelectorAll('.btn-call, .btn-put').forEach(button => {
    button.addEventListener('click', () => orders.push(button.textContent));
  });

  win.eval(`${runtime}\n//# sourceURL=runtime.js`);
  const proof = win.AvalisaProof;
  proof.setSettings({ settings: { direction: 'call', payoutAction: 'off', delaySeconds: 600 } });
  return { win, proof, net, orders, statuses, warnings, state: proof.debug.state };
}

// The keypad opens `openDelayMs` after the amount block is tapped (null = never) and the keys
// edit the amount shown in .amount-field. `entered` resolves when the runtime first taps it.
function wireKeypad(win, openDelayMs) {
  const doc = win.document;
  const pad = { value: '10', taps: 0 };
  const block = doc.querySelector('.block--bet-amount');
  const field = doc.querySelector('.amount-field');
  const modal = doc.querySelector('.modal');
  pad.entered = new Promise(resolve => { pad.markEntered = resolve; });
  block.addEventListener('click', () => {
    pad.taps += 1;
    pad.markEntered();
    if (!modal.hasAttribute('hidden')) { modal.setAttribute('hidden', ''); return; }
    if (openDelayMs != null) win.setTimeout(() => modal.removeAttribute('hidden'), openDelayMs);
  });
  doc.querySelectorAll('.virtual-keyboard__input').forEach(key => {
    key.addEventListener('click', () => {
      if (key.querySelector('svg')) pad.value = pad.value.slice(0, -1);
      else pad.value += key.textContent.trim();
      field.textContent = `$${pad.value || '0'}`;
    });
  });
  return pad;
}

function close(ctx) {
  try { ctx.net.releaseAll(); } catch (_) {}
  try { ctx.proof.stopBot('test end'); } catch (_) {}
  ctx.win.close();
}

test('Stop then Start while the first cycle awaits the licence check places exactly one order', async () => {
  const ctx = load(INPUT_PAGE);
  try {
    const { proof, net, orders } = ctx;
    await wait(20); // boot licence check
    net.hold = true;
    const firstStart = proof.startBot();
    await net.waitPending(1, 'Start licence check');
    net.release();
    await net.waitPending(1, 'first cycle licence check'); // cycle 1 now parked in ensureTradeAccess
    proof.stopBot('user tapped Stop');
    const secondStart = proof.startBot();
    await net.waitPending(2, 'second Start licence check');
    net.pending.splice(1, 1)[0](); // answer the second Start first
    await net.waitPending(2, 'second cycle licence check');
    net.releaseAll(); // the old cycle and the new cycle both wake up
    await Promise.all([firstStart, secondStart]);
    await wait(100);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
    assert.equal(ctx.state.botRunning, true);
  } finally { close(ctx); }
});

test('Stop while the cycle is typing the amount (no Start) places zero orders', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, orders, win } = ctx;
    await wait(20);
    const pad = wireKeypad(win, 300);
    const start = proof.startBot();
    await pad.entered; // the cycle has tapped the amount block and is waiting for the keypad
    proof.stopBot('user tapped Stop');
    await start;
    await until(() => pad.value === '1' && win.document.querySelector('.modal').hasAttribute('hidden'), 'amount typed and keypad closed');
    await wait(200);
    assert.equal(orders.length, 0, `orders placed after Stop: ${orders.length}`);
    assert.equal(ctx.state.botRunning, false);
  } finally { close(ctx); }
});

test('Stop while a Start awaits the licence check: the bot does not start', async () => {
  const ctx = load(INPUT_PAGE);
  try {
    const { proof, net, orders } = ctx;
    await wait(20);
    net.hold = true;
    const start = proof.startBot();
    await net.waitPending(1, 'Start licence check');
    proof.stopBot('user tapped Stop');
    net.releaseAll();
    const result = await start;
    await wait(100);
    assert.equal(result, false, 'startBot() resolves false');
    assert.equal(ctx.state.botRunning, false);
    assert.equal(orders.length, 0, `orders placed: ${orders.length}`);
  } finally { close(ctx); }
});

test('two Starts in flight run one cycle and place one order', async () => {
  const ctx = load(INPUT_PAGE);
  try {
    const { proof, net, orders } = ctx;
    await wait(20);
    const before = net.licenseChecks;
    net.hold = true;
    const a = proof.startBot();
    const b = proof.startBot();
    await net.waitPending(2, 'both Start licence checks');
    net.releaseAll();
    await Promise.all([a, b]);
    await wait(100);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
    // Two Start checks plus exactly one cycle check.
    assert.equal(net.licenseChecks - before, 3, 'one trade cycle ran');
    assert.equal(ctx.state.botRunning, true);
  } finally { close(ctx); }
});

test('an error from a cancelled cycle does not stop the new bot', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, net, win } = ctx;
    await wait(20);
    const pad = wireKeypad(win, null); // keypad never opens: cycle 1 keeps polling for it
    const firstStart = proof.startBot();
    await pad.entered;
    net.hold = true;
    proof.stopBot('user tapped Stop');
    const secondStart = proof.startBot();
    await net.waitPending(1, 'second Start licence check');
    net.release();
    await net.waitPending(1, 'second cycle licence check'); // new bot running, its cycle parked
    assert.equal(ctx.state.botRunning, true);
    // The old cycle's next keypad poll throws.
    let thrown = 0;
    const realQsa = win.document.querySelectorAll;
    win.document.querySelectorAll = function failing(selector) {
      if (selector === '.virtual-keyboard__input') { thrown += 1; throw new Error('PO page changed under the old cycle'); }
      return realQsa.call(this, selector);
    };
    try { await firstStart; } finally { win.document.querySelectorAll = realQsa; }
    assert.ok(thrown >= 1, 'the old cycle really threw');
    assert.equal(ctx.state.botRunning, true, 'new bot still running');
    assert.equal(ctx.state.lastBotError, null, 'no safe-stop recorded');
    assert.ok(ctx.warnings.length >= 1, 'the ignored error is logged as a warning');
    net.releaseAll();
    await secondStart;
  } finally { close(ctx); }
});

test('restored bot plus Stop then Start inside 2.5 s runs one cycle', async () => {
  const savedBot = {
    savedAt: Date.now(), phase: 'resolved', botRunning: true, botInTrade: false, botMode: 'demo-martingale',
    martingaleStep: 0, nextAmount: 1, botTradesRemaining: 0, tradesCount: 0, lastDirection: null,
    settings: { direction: 'call', payoutAction: 'off', delaySeconds: 600 },
  };
  const ctx = load(INPUT_PAGE, { savedBot });
  try {
    const { proof, net, orders } = ctx;
    assert.equal(ctx.state.botRunning, true, 'bot restored from storage');
    await wait(20);
    net.hold = true;
    proof.stopBot('user tapped Stop');
    const start = proof.startBot();
    await net.waitPending(1, 'Start licence check');
    net.release();
    await net.waitPending(1, 'new cycle licence check'); // the new cycle is parked
    await wait(2700); // the 2.5 s restore timer has fired
    const parkedCycles = net.pending.length;
    net.releaseAll();
    await start;
    await wait(100);
    assert.equal(parkedCycles, 1, `trade cycles in flight after the restore timer: ${parkedCycles}`);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
  } finally { close(ctx); }
});

test('a plain single Start places one order and reaches "confirming open"', async () => {
  const ctx = load(INPUT_PAGE);
  try {
    const { proof, orders, statuses } = ctx;
    await wait(20);
    assert.equal(await proof.startBot(), true);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
    assert.deepEqual(orders, ['CALL']);
    assert.ok(statuses.some(s => /bot placed CALL for \$1; confirming open/.test(String(s))), statuses.join(' | '));
    assert.equal(ctx.state.botRunning, true);
    assert.equal(ctx.state.botInTrade, true);
  } finally { close(ctx); }
});
