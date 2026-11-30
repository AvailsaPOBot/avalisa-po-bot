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

// `timeScale` > 1 runs the runtime's timers and clock that many times faster (only the tests
// that wait for a trade result use it), as the reviewer's repro does.
// `beforeEval(win)` runs just before the runtime is loaded (test 19 installs a fake socket).
function load(body, { savedBot = null, timeScale = 1, beforeEval = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    url: 'https://m.pocketoption.com/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  if (timeScale !== 1) {
    const realSetTimeout = win.setTimeout.bind(win);
    win.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, Math.max(0, (Number(ms) || 0) / timeScale), ...args);
    const realNow = win.Date.now.bind(win.Date);
    const t0 = realNow();
    win.Date.now = () => t0 + (realNow() - t0) * timeScale;
  }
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
  // (and every licence check while `hold` is off) is answered at once. A queued check is
  // answered with ALLOWED unless the test passes another licence body to it.
  const net = { hold: false, pending: [], licenseChecks: 0 };
  const reply = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  win.fetch = (url) => {
    const { pathname } = new URL(String(url));
    if (pathname !== '/api/license/check') return Promise.resolve(reply({ success: true }));
    net.licenseChecks += 1;
    if (!net.hold) return Promise.resolve(reply(ALLOWED));
    return new Promise(resolve => net.pending.push(licence => resolve(reply(licence || ALLOWED))));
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

  if (beforeEval) beforeEval(win);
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

// PO's expiry picker: a grid of .dops__timeframes-item options, hidden until the expiry value
// is tapped. Append it to a page with `pickerHtml(['30s', '1m', '5m'])`.
function pickerHtml(labels) {
  return `<div class="dops" hidden>${labels.map(l => `<div class="dops__timeframes-item">${l}</div>`).join('')}</div>`;
}

// Tapping the expiry value opens the picker `openDelayMs` later (a second tap closes it);
// tapping an option sets PO's expiry to it and closes the picker. `picker.log` records both.
function wirePicker(win, openDelayMs) {
  const doc = win.document;
  const CLOCK = { '30s': '00:00:30', '1m': '00:01:00', '5m': '00:05:00' };
  const value = doc.querySelector('.block--expiration-inputs .value__val');
  const grid = doc.querySelector('.dops');
  const picker = { log: [], value };
  value.addEventListener('click', () => {
    if (!grid.hasAttribute('hidden')) { grid.setAttribute('hidden', ''); picker.log.push('closed'); return; }
    picker.log.push('trigger tapped');
    win.setTimeout(() => { grid.removeAttribute('hidden'); picker.log.push('opened'); }, openDelayMs);
  });
  grid.querySelectorAll('.dops__timeframes-item').forEach(option => {
    option.addEventListener('click', () => {
      value.textContent = CLOCK[option.textContent.trim()];
      grid.setAttribute('hidden', '');
      picker.log.push(`option ${option.textContent.trim()} clicked`);
    });
  });
  return picker;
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

// F2 completion (review, 30 Nov 2026), change A: PO's expiry is checked again right before the
// click, because it can change while the amount is being typed.

test('8. expiry changes while the amount is typed: zero orders and the bot stops saying why', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, orders, win, state } = ctx;
    await wait(20);
    const pad = wireKeypad(win, 300);
    const expiry = win.document.querySelector('.block--expiration-inputs .value__val');
    let rewritten = false;
    // The first key the runtime taps proves the keypad is open: PO's expiry changes right then.
    win.document.querySelectorAll('.virtual-keyboard__input').forEach(key => key.addEventListener('click', () => {
      if (!rewritten) { rewritten = true; expiry.textContent = '00:01:00'; }
    }));
    await proof.startBot();
    await wait(100);
    assert.ok(rewritten, 'the expiry was rewritten while the keypad was open');
    assert.ok(pad.taps >= 1, 'the amount step ran');
    assert.equal(orders.length, 0, `orders placed: ${orders.length}`);
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, 'bot stopped: Pocket Option expiry changed before the order (00:01:00 instead of 00:00:30)');
  } finally { close(ctx); }
});

test('9. a cancelled cycle that sets 1m after the new cycle confirmed 30s never gets an order clicked on the wrong expiry', async () => {
  const ctx = load(KEYPAD_PAGE + pickerHtml(['30s', '1m', '5m']));
  try {
    const { proof, win, state } = ctx;
    await wait(20);
    wireKeypad(win, 700);
    const picker = wirePicker(win, 300);
    const clicks = [];
    win.document.querySelectorAll('.btn-call, .btn-put').forEach(button => button.addEventListener('click', () => {
      clicks.push({ poExpirySeconds: proof.debug.parseDurationToSeconds(picker.value.textContent), confirmedExpirySeconds: state.confirmedExpirySeconds });
    }));
    proof.setSettings({ settings: { timeframe: 'M1' } });
    const first = proof.startBot(); // cycle A wants 1m; PO shows 30s, so A opens the picker
    await until(() => picker.log.includes('trigger tapped'), 'cycle A tapped the expiry');
    proof.stopBot('user tapped Stop');
    proof.setSettings({ settings: { timeframe: 'S30' } });
    const second = proof.startBot(); // cycle B: 30s already set, then types the amount
    await Promise.all([first, second]);
    await wait(200);
    // The interleaving really happened: B confirmed 30s, then A's late tap set 1m.
    assert.equal(state.lastExpiryStatus, '30s: already set');
    assert.ok(picker.log.includes('option 1m clicked'), picker.log.join(' | '));
    for (const click of clicks) {
      assert.equal(click.poExpirySeconds, click.confirmedExpirySeconds,
        `order clicked on PO expiry ${click.poExpirySeconds}s while the bot confirmed ${click.confirmedExpirySeconds}s`);
    }
    // Zero clicks must be because the bot stopped on the changed expiry, not for another reason.
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, 'bot stopped: Pocket Option expiry changed before the order (00:01:00 instead of 00:00:30)');
  } finally { close(ctx); }
});

test('10. keypad page, expiry untouched: a plain Start places exactly one order', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, orders, win, state, statuses } = ctx;
    await wait(20);
    const pad = wireKeypad(win, 300);
    assert.equal(await proof.startBot(), true);
    await wait(100);
    assert.equal(pad.value, '1', 'amount typed');
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
    assert.equal(state.botRunning, true);
    assert.equal(state.confirmedExpirySeconds, 30);
    assert.ok(statuses.some(s => /bot placed CALL for \$1; confirming open/.test(String(s))), statuses.join(' | '));
  } finally { close(ctx); }
});

// Tests 11-13 kill the single-check mutants the review listed as surviving.

test('11. a cancelled cycle whose licence check answers allowed:false after Stop then Start does not stop the new bot', async () => {
  const ctx = load(INPUT_PAGE);
  try {
    const { proof, net, orders, statuses, state } = ctx;
    await wait(20);
    net.hold = true;
    const firstStart = proof.startBot();
    await net.waitPending(1, 'Start licence check');
    net.release();
    await net.waitPending(1, 'first cycle licence check'); // cycle A parked in ensureTradeAccess
    proof.stopBot('user tapped Stop');
    const secondStart = proof.startBot();
    await net.waitPending(2, 'second Start licence check');
    net.pending.splice(1, 1)[0](); // the second Start is allowed
    await net.waitPending(2, 'second cycle licence check'); // cycle B parked too
    net.pending.shift()({ allowed: false, reason: 'trade limit reached' }); // cycle A is refused
    await firstStart;
    assert.ok(statuses.some(s => /blocked: trade limit reached/.test(String(s))), 'cycle A really got the refusal');
    assert.equal(state.botRunning, true, 'new bot still running after the old cycle was refused');
    net.releaseAll();
    await secondStart;
    await wait(100);
    assert.equal(state.botRunning, true);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
  } finally { close(ctx); }
});

test('12. a cancelled cycle whose expiry step fails after Stop then Start does not stop the new bot', async () => {
  const ctx = load(INPUT_PAGE + pickerHtml(['30s', '5m'])); // 1m is not offered
  try {
    const { proof, net, orders, state } = ctx;
    await wait(20);
    const picker = wirePicker(ctx.win, 300);
    proof.setSettings({ settings: { timeframe: 'M1' } });
    const firstStart = proof.startBot(); // cycle A asks for 1m and opens the picker
    await until(() => picker.log.includes('trigger tapped'), 'cycle A tapped the expiry');
    net.hold = true;
    proof.stopBot('user tapped Stop');
    proof.setSettings({ settings: { timeframe: 'S30' } });
    const secondStart = proof.startBot();
    await net.waitPending(1, 'second Start licence check');
    net.release();
    await net.waitPending(1, 'second cycle licence check'); // new bot running, its cycle parked
    await firstStart; // cycle A: picker opened without 1m, so its expiry step failed
    assert.ok(picker.log.includes('opened'), picker.log.join(' | '));
    assert.ok(!picker.log.some(e => e.startsWith('option')), 'cycle A could not pick 1m');
    assert.equal(state.botRunning, true, 'new bot still running after the old cycle failed its expiry step');
    net.releaseAll();
    await secondStart;
    await wait(100);
    assert.equal(state.botRunning, true);
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
  } finally { close(ctx); }
});

test('13. after a safe-stop on an unexpected error, a cycle still in flight places no order', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, orders, win, state } = ctx;
    await wait(20);
    const pad = wireKeypad(win, 300);
    const start = proof.startBot();
    await pad.entered; // the cycle is waiting for the keypad
    proof.debugStopSafely('PO page changed'); // handleBotError
    await start;
    await until(() => pad.value === '1' && win.document.querySelector('.modal').hasAttribute('hidden'), 'amount typed and keypad closed');
    await wait(200);
    assert.ok(state.lastBotError, 'safe-stop recorded');
    assert.equal(state.botRunning, false);
    assert.equal(orders.length, 0, `orders placed after the safe-stop: ${orders.length}`);
  } finally { close(ctx); }
});

// F2 completion, change B: a ladder-ceiling stop inside the result step ends the cycle.

// Runs one $1 trade that loses on a $1 ceiling, so the next step ($2) is over the ceiling and
// the bot stops. Timers run 20x fast: the 30 s expiry resolves in ~1.6 s, the 6 s trade delay
// is 300 ms.
async function ladderCeilingStop() {
  const ctx = load(INPUT_PAGE, { timeScale: 20 });
  const { proof, orders, state, win } = ctx;
  const balance = win.document.body.firstElementChild;
  win.document.querySelectorAll('.btn-call, .btn-put').forEach(button => button.addEventListener('click', () => {
    balance.textContent = `QT Demo USD ${(100 - orders.length).toFixed(2)}`; // the stake leaves the balance and never comes back
  }));
  proof.setSettings({ settings: { startAmount: 1, maxProofAmount: 1, martingaleSteps: 'infinite', martingaleMultiplier: 2, delaySeconds: 6, timeframe: 'S30' } });
  await wait(20);
  assert.equal(await proof.startBot(), true);
  assert.equal(orders.length, 1, 'first order');
  await until(() => !state.botRunning, 'ladder ceiling stop', 8000);
  return ctx;
}

test('14. a ladder-ceiling stop keeps its reason and arms no next trade: a Start within the delay places one order, no Start places none', async () => {
  // (a) Start again within the trade delay.
  let ctx = await ladderCeilingStop();
  try {
    const { proof, net, orders, state } = ctx;
    const stopStatus = state.lastTradeStatus;
    net.hold = true;
    const start = proof.startBot();
    await net.waitPending(1, 'Start licence check');
    net.release();
    await net.waitPending(1, 'new cycle licence check'); // the new cycle is parked
    await wait(400); // the 6 s trade delay (300 ms here) has passed
    const parkedCycles = net.pending.length;
    net.releaseAll();
    await start;
    await wait(100);
    assert.equal(parkedCycles, 1, `trade cycles in flight after the trade delay: ${parkedCycles}`);
    assert.equal(orders.length - 1, 1, `orders after the second Start: ${orders.length - 1}`);
    assert.ok(stopStatus.startsWith('bot Martingale stopped:'), `status after the stop: ${stopStatus}`);
  } finally { close(ctx); }

  // (b) No Start: nothing runs when the delay has passed.
  ctx = await ladderCeilingStop();
  try {
    const { net, orders, state } = ctx;
    assert.ok(state.lastTradeStatus.startsWith('bot Martingale stopped:'), `status after the stop: ${state.lastTradeStatus}`);
    const checksBefore = net.licenseChecks;
    await wait(600); // twice the trade delay
    assert.equal(net.licenseChecks - checksBefore, 0, 'no licence check after the stop');
    assert.equal(orders.length, 1, `orders after the stop: ${orders.length - 1}`);
    assert.equal(state.botRunning, false);
    assert.ok(state.lastTradeStatus.startsWith('bot Martingale stopped:'), `status after the delay: ${state.lastTradeStatus}`);
  } finally { close(ctx); }
});

// F2 completion, last look (review, 30 Nov 2026): the expiry check must be the last thing before
// the click. placeDemoTrade's amount step taps the first visible button labelled like OK or
// Apply, which can commit an expiry still pending in PO's picker after runBotTrade's check.

// PO's expiry picker in its "choose, then Apply" form: tapping an option only marks it pending;
// the expiry changes when Apply is tapped. `open` shows the picker from the start.
function applyPickerHtml(labels, { open = false } = {}) {
  return `<div class="dops" ${open ? '' : 'hidden'}>${labels.map(l => `<div class="dops__timeframes-item">${l}</div>`).join('')}<button class="dops__apply">Apply</button></div>`;
}

function wireApplyPicker(win, openDelayMs) {
  const doc = win.document;
  const CLOCK = { '30s': '00:00:30', '1m': '00:01:00', '5m': '00:05:00' };
  const value = doc.querySelector('.block--expiration-inputs .value__val');
  const grid = doc.querySelector('.dops');
  const picker = { log: [], value, pending: null };
  value.addEventListener('click', () => {
    if (!grid.hasAttribute('hidden')) { grid.setAttribute('hidden', ''); picker.log.push('closed'); return; }
    picker.log.push('trigger tapped');
    win.setTimeout(() => { grid.removeAttribute('hidden'); picker.log.push('opened'); }, openDelayMs);
  });
  grid.querySelectorAll('.dops__timeframes-item').forEach(option => {
    option.addEventListener('click', () => {
      picker.pending = option.textContent.trim();
      picker.log.push(`option ${picker.pending} tapped (pending)`);
    });
  });
  grid.querySelector('.dops__apply').addEventListener('click', () => {
    if (picker.pending) value.textContent = CLOCK[picker.pending];
    grid.setAttribute('hidden', '');
    picker.log.push(`Apply clicked -> ${value.textContent}`);
  });
  return picker;
}

// Records PO's expiry and the bot's confirmed expiry at every CALL/PUT click.
function recordClicks(ctx, picker) {
  const clicks = [];
  ctx.win.document.querySelectorAll('.btn-call, .btn-put').forEach(button => button.addEventListener('click', () => {
    clicks.push({ poExpirySeconds: ctx.proof.debug.parseDurationToSeconds(picker.value.textContent), confirmedExpirySeconds: ctx.state.confirmedExpirySeconds });
  }));
  return clicks;
}

function assertNoOrderOnWrongExpiry(clicks) {
  for (const click of clicks) {
    assert.equal(click.poExpirySeconds, click.confirmedExpirySeconds,
      `order clicked on PO expiry ${click.poExpirySeconds}s while the bot confirmed ${click.confirmedExpirySeconds}s`);
  }
}

const CHANGED_60_FOR_30 = 'bot stopped: Pocket Option expiry changed before the order (00:01:00 instead of 00:00:30)';

test('15. a cycle cancelled by Stop leaves 1m pending behind Apply: the next cycle never clicks on 1m and stops saying why', async () => {
  const ctx = load(KEYPAD_PAGE + applyPickerHtml(['30s', '1m', '5m']));
  try {
    const { proof, win, state } = ctx;
    await wait(20);
    wireKeypad(win, 300);
    const picker = wireApplyPicker(win, 300);
    const clicks = recordClicks(ctx, picker);
    proof.setSettings({ settings: { timeframe: 'M1' } });
    const first = proof.startBot(); // cycle A wants 1m: opens the picker and taps 1m (pending)
    await until(() => picker.log.some(e => e.startsWith('option')), 'cycle A tapped an option');
    proof.stopBot('user tapped Stop');
    proof.setSettings({ settings: { timeframe: 'S30' } });
    const second = proof.startBot(); // cycle B: 30s already set, picker still open with 1m pending
    await Promise.all([first, second]);
    await wait(300);
    // The interleaving really happened: B confirmed 30s, then the amount step's blind tap hit Apply.
    assert.equal(state.lastExpiryStatus, '30s: already set');
    assert.ok(picker.log.includes('option 1m tapped (pending)'), picker.log.join(' | '));
    assert.ok(picker.log.includes('Apply clicked -> 00:01:00'), picker.log.join(' | '));
    assertNoOrderOnWrongExpiry(clicks);
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, CHANGED_60_FOR_30);
  } finally { close(ctx); }
});

test('16. the user tapped 1m in an open picker and not Apply: the bot never clicks on 1m and stops saying why', async () => {
  const ctx = load(KEYPAD_PAGE + applyPickerHtml(['30s', '1m', '5m'], { open: true }));
  try {
    const { proof, win, state } = ctx;
    await wait(20);
    wireKeypad(win, 300);
    const picker = wireApplyPicker(win, 300);
    const clicks = recordClicks(ctx, picker);
    proof.setSettings({ settings: { timeframe: 'S30' } });
    win.document.querySelectorAll('.dops__timeframes-item')[1].click(); // the user taps 1m
    await proof.startBot();
    await wait(300);
    assert.equal(state.lastExpiryStatus, '30s: already set');
    assert.ok(picker.log.includes('Apply clicked -> 00:01:00'), picker.log.join(' | '));
    assertNoOrderOnWrongExpiry(clicks);
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, CHANGED_60_FOR_30);
  } finally { close(ctx); }
});

test('17. control: the amount step blindly taps an OK button that changes nothing: exactly one order, the bot keeps running', async () => {
  const ctx = load(`${KEYPAD_PAGE}<button class="notice-ok">OK</button>`);
  try {
    const { proof, orders, win, state, statuses } = ctx;
    await wait(20);
    wireKeypad(win, 300);
    let okTaps = 0;
    win.document.querySelector('.notice-ok').addEventListener('click', () => { okTaps += 1; });
    proof.setSettings({ settings: { timeframe: 'S30' } });
    assert.equal(await proof.startBot(), true);
    await wait(100);
    assert.ok(okTaps >= 1, 'the blind tap hit the OK button');
    assert.equal(orders.length, 1, `orders placed: ${orders.length}`);
    assert.equal(state.botRunning, true);
    assert.equal(state.confirmedExpirySeconds, 30);
    assert.ok(statuses.some(s => /bot placed CALL for \$1; confirming open/.test(String(s))), statuses.join(' | '));
  } finally { close(ctx); }
});

test('18. the expiry cannot be read at the click: zero orders and the bot stops saying it could not read it', async () => {
  const ctx = load(KEYPAD_PAGE);
  try {
    const { proof, orders, win, state } = ctx;
    await wait(20);
    const pad = wireKeypad(win, 300);
    let removed = false;
    // While the amount is typed, PO's expiry block goes away and the saved duration is unparsable.
    win.document.querySelectorAll('.virtual-keyboard__input').forEach(key => key.addEventListener('click', () => {
      if (removed) return;
      removed = true;
      win.document.querySelector('.block--expiration-inputs').remove();
      state.duration = '-';
    }));
    proof.setSettings({ settings: { timeframe: 'S30' } });
    await proof.startBot();
    await wait(100);
    assert.ok(removed, 'the expiry was removed while the keypad was open');
    assert.ok(pad.taps >= 1, 'the amount step ran');
    assert.equal(orders.length, 0, `orders placed: ${orders.length}`);
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, 'bot stopped: Pocket Option expiry could not be read before the order (expected 00:00:30)');
  } finally { close(ctx); }
});

// Test 19 uses $2, so the runtime sends the order as a socket frame (the direct-socket path) built
// from a captured order frame, before any of placeDemoTrade's taps. Orders are counted as frames.
// `unreadable` (test 22): at the first key tap PO's expiry block goes away and the saved duration
// is unparsable, as in test 18.
async function directSocketRun({ changeExpiry, unreadable = false }) {
  const sent = [];
  const ctx = load(KEYPAD_PAGE, {
    beforeEval(win) {
      class FakeSocket { constructor(url) { this.url = url; this.readyState = 1; } send(data) { sent.push(data); } addEventListener() {} }
      win.WebSocket = FakeSocket;
    },
  });
  const { proof, win } = ctx;
  const socket = new win.WebSocket('wss://po.invalid/socket');
  socket.send('42["openOrder",{"asset":"EURUSD_otc","amount":1,"action":"call","isDemo":1,"time":30}]'); // PO's own order, captured
  const before = sent.length;
  const pad = wireKeypad(win, 300);
  let rewritten = false;
  if (changeExpiry) {
    const expiry = win.document.querySelector('.block--expiration-inputs .value__val');
    win.document.querySelectorAll('.virtual-keyboard__input').forEach(key => key.addEventListener('click', () => {
      if (!rewritten) { rewritten = true; expiry.textContent = '00:01:00'; }
    }));
  }
  if (unreadable) {
    win.document.querySelectorAll('.virtual-keyboard__input').forEach(key => key.addEventListener('click', () => {
      if (rewritten) return;
      rewritten = true;
      win.document.querySelector('.block--expiration-inputs').remove();
      ctx.state.duration = '-';
    }));
  }
  proof.setSettings({ settings: { timeframe: 'S30', startAmount: 2 } });
  await wait(20);
  await proof.startBot();
  await wait(100);
  return { ctx, frames: sent.slice(before), pad, rewritten };
}

test('19. direct-socket order ($2): an expiry change while the amount is typed sends no frame; untouched, exactly one frame for $2', async () => {
  // (a) The expiry changes to 1m while the amount is typed.
  let run = await directSocketRun({ changeExpiry: true });
  try {
    const { ctx, frames, pad, rewritten } = run;
    assert.ok(rewritten, 'the expiry was rewritten while the keypad was open');
    assert.ok(pad.taps >= 1, 'the amount step ran');
    assert.equal(frames.length, 0, `order frames sent: ${frames.join(' ')}`);
    assert.equal(ctx.orders.length, 0, `button orders: ${ctx.orders.length}`);
    assert.equal(ctx.state.botRunning, false);
    assert.equal(ctx.state.lastTradeStatus, CHANGED_60_FOR_30);
  } finally { close(run.ctx); }

  // (b) Control: expiry untouched.
  run = await directSocketRun({ changeExpiry: false });
  try {
    const { ctx, frames } = run;
    assert.equal(frames.length, 1, `order frames sent: ${frames.join(' ')}`);
    const order = JSON.parse(frames[0].replace(/^\d*42/, ''))[1];
    assert.equal(order.amount, 2);
    assert.equal(ctx.orders.length, 0, `button orders: ${ctx.orders.length}`);
    assert.equal(ctx.state.botRunning, true);
  } finally { close(run.ctx); }
});

// Tests 20-22 (review of e3b5451): each covers one guard on its own.

const COULD_NOT_READ_30 = 'bot stopped: Pocket Option expiry could not be read before the order (expected 00:00:30)';

// A "Good job" promo popover over a plain-input page (setAmountValue taps nothing there), with
// PO's picker open. Its close button sits top right (its own rect passes closePOPopovers'
// position test); tapping it taps Apply and hides the popover. `pending1m`: the user tapped 1m.
async function popoverRun({ pending1m }) {
  const page = `<div>QT Demo USD 100.00</div>${EXPIRY}<input type="number" value="1">${BUTTONS}`
    + '<div class="po-popup">Good job <button class="popup-close">x</button></div>'
    + applyPickerHtml(['30s', '1m', '5m'], { open: true });
  const ctx = load(page);
  const { proof, win } = ctx;
  await wait(20);
  const picker = wireApplyPicker(win, 300);
  const clicks = recordClicks(ctx, picker);
  const closeBtn = win.document.querySelector('.popup-close');
  closeBtn.getBoundingClientRect = () => ({ x: 900, y: 0, top: 0, left: 900, right: 930, bottom: 30, width: 30, height: 30 });
  const run = { ctx, picker, clicks, closeTaps: 0 };
  closeBtn.addEventListener('click', () => {
    run.closeTaps += 1;
    win.document.querySelector('.dops__apply').click();
    win.document.querySelector('.po-popup').setAttribute('hidden', '');
  });
  proof.setSettings({ settings: { timeframe: 'S30' } });
  if (pending1m) win.document.querySelectorAll('.dops__timeframes-item')[1].click();
  await proof.startBot();
  await wait(200);
  return run;
}

test('20. closing a promo popover commits a pending 1m just before the click: zero orders and the bot stops saying why; a close that changes nothing: one order', async () => {
  // (a) The close tap commits the 1m the user left pending.
  let run = await popoverRun({ pending1m: true });
  try {
    const { ctx, picker, clicks, closeTaps } = run;
    assert.ok(closeTaps >= 1, 'the popover close button was tapped');
    assert.ok(picker.log.includes('Apply clicked -> 00:01:00'), picker.log.join(' | '));
    assertNoOrderOnWrongExpiry(clicks);
    assert.equal(ctx.orders.length, 0, `orders placed: ${ctx.orders.length}`);
    assert.equal(ctx.state.botRunning, false);
    assert.equal(ctx.state.lastTradeStatus, CHANGED_60_FOR_30);
  } finally { close(run.ctx); }

  // (b) Control: the same popover, nothing pending, so its close tap changes nothing.
  run = await popoverRun({ pending1m: false });
  try {
    const { ctx, picker, closeTaps } = run;
    assert.ok(closeTaps >= 1, 'the popover close button was tapped');
    assert.equal(picker.value.textContent, '00:00:30');
    assert.equal(ctx.orders.length, 1, `orders placed: ${ctx.orders.length}`);
    assert.equal(ctx.state.botRunning, true);
    assert.equal(ctx.state.confirmedExpirySeconds, 30);
  } finally { close(run.ctx); }
});

test('21. the expiry becomes unreadable only at the last look (the blind OK tap): zero orders and the bot stops saying it could not read it', async () => {
  const ctx = load(`${KEYPAD_PAGE}<button class="notice-ok">OK</button>`);
  try {
    const { proof, orders, win, state } = ctx;
    await wait(20);
    wireKeypad(win, 300);
    let okTaps = 0;
    let readAtCheck = null;
    // runBotTrade's check runs before placeDemoTrade: the expiry is still readable there.
    win.document.querySelector('.notice-ok').addEventListener('click', () => {
      okTaps += 1;
      if (okTaps > 1) return;
      readAtCheck = win.document.querySelector('.block--expiration-inputs .value__val')?.textContent;
      win.document.querySelector('.block--expiration-inputs').remove();
      state.duration = '-';
    });
    proof.setSettings({ settings: { timeframe: 'S30' } });
    await proof.startBot();
    await wait(100);
    assert.ok(okTaps >= 1, 'the blind tap hit the OK button');
    assert.equal(readAtCheck, '00:00:30', 'the expiry was readable until the blind tap');
    assert.equal(state.lastExpiryStatus, '30s: already set');
    assert.equal(orders.length, 0, `orders placed: ${orders.length}`);
    assert.equal(state.botRunning, false);
    assert.equal(state.lastTradeStatus, COULD_NOT_READ_30);
  } finally { close(ctx); }
});

test('22. direct-socket order ($2): the expiry becomes unreadable while the amount is typed: no frame, the bot stops saying it could not read it', async () => {
  const run = await directSocketRun({ changeExpiry: false, unreadable: true });
  try {
    const { ctx, frames, pad, rewritten } = run;
    assert.ok(rewritten, 'the expiry was removed while the keypad was open');
    assert.ok(pad.taps >= 1, 'the amount step ran');
    assert.equal(frames.length, 0, `order frames sent: ${frames.join(' ')}`);
    assert.equal(ctx.orders.length, 0, `button orders: ${ctx.orders.length}`);
    assert.equal(ctx.state.botRunning, false);
    assert.equal(ctx.state.lastTradeStatus, COULD_NOT_READ_30);
  } finally { close(run.ctx); }
});
