const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const { JSDOM } = require('../dashboard/node_modules/jsdom');

// Real iPhone, signed-in demo account, 23 Dec 2026: Start amount $1, PO's box held 2.2 from an
// earlier run, and the first order went out at $2.20. PO had put its old value back just after
// the bot wrote $1. An order must never leave with an amount PO is not showing.
const root = path.resolve(__dirname, '..');
const runtime = fs.readFileSync(path.join(root, 'mobile-proof/ios/AvalisaMobileProof/ProofRuntime.js'), 'utf8');

// revert(value, writeCount) -> true when PO throws the bot's write away a moment later.
async function page(revert) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body><div class="current-symbol">EUR/USD OTC</div>
    <div class="balance-info-block__label">QT Demo</div><div>QT Demo USD 100.00</div>
    <div class="block--bet-amount"><div class="value__val"><input type="text" value="2.2"></div></div>
    <a class="btn btn-call">BUY</a><a class="btn btn-put">SELL</a></body></html>`, {
    url: 'https://pocketoption.com/en/cabinet/demo-quick-high-low/', runScripts: 'outside-only',
  });
  const win = dom.window;
  await new Promise(resolve => (win.document.readyState === 'complete' ? resolve() : win.addEventListener('load', resolve)));
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 });
  win.fetch = async () => new Response('{"allowed":true,"plan":"lifetime"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const input = win.document.querySelector('input');
  let accepted = '2.2';
  let writes = 0;
  input.addEventListener('change', () => {
    writes += 1;
    if (revert(input.value, writes)) win.setTimeout(() => { input.value = accepted; }, 50);
    else accepted = input.value;
  });
  const orders = [];
  win.document.querySelectorAll('.btn').forEach(b => b.addEventListener('click', () => orders.push(accepted)));
  const sent = [];
  win.WebSocket = class { constructor() { this.readyState = 1; } send(data) { sent.push(data); } addEventListener() {} };
  win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
  const proof = win.AvalisaProof;
  proof.debug.state.demoMode = 'confirmed';
  const order = async amount => {
    const ready = await proof.debug.prepareAmountAsync(amount);
    const placed = proof.debug.placeDemoTrade
      ? proof.debug.placeDemoTrade('call', amount, { allowProofMartingale: true, botInternal: true })
      : null;
    return { ready, placed };
  };
  return { win, proof, input, orders, order, sent };
}

test('PO drops the first write: the bot writes again and orders the right stake', async () => {
  const t = await page((_value, n) => n === 1);
  try {
    const { ready } = await t.order(1);
    assert.equal(ready, true);
    assert.equal(Number(t.input.value), 1);
    assert.deepEqual(t.orders.map(Number), [1]);
  } finally { t.win.close(); }
});

test('PO keeps refusing the amount: no order at all', async () => {
  const t = await page(() => true);
  try {
    const { ready, placed } = await t.order(1);
    assert.equal(ready, false);
    assert.equal(placed, false);
    assert.deepEqual(t.orders, []);
  } finally { t.win.close(); }
});

test('PO already shows the right amount: it is left alone', async () => {
  let writes = 0;
  const t = await page(() => { writes += 1; return false; });
  try {
    const { ready } = await t.order(2.2);
    assert.equal(ready, true);
    assert.equal(writes, 0);
    assert.deepEqual(t.orders.map(Number), [2.2]);
  } finally { t.win.close(); }
});

test('phone layout: a deposit box elsewhere on the page is never taken for the amount', async () => {
  const t = await page(() => false);
  try {
    t.win.document.querySelector('.value__val').textContent = '2.2';
    t.win.document.body.insertAdjacentHTML('beforeend', '<div class="js-amount-block"><input type="text" value="10"></div>');
    const deposit = t.win.document.querySelector('.js-amount-block input');
    const { ready, placed } = await t.order(1);
    assert.equal(deposit.value, '10', 'the deposit box is untouched');
    assert.equal(ready, false);
    assert.equal(placed, false);
    assert.deepEqual(t.orders, []);
  } finally { t.win.close(); }
});

// Same iPhone session: the $1 order opened, then the $2 step was replayed as a socket message that
// PO ignored. The bot sat on "waiting trade-open confirmation $2" and stopped after one loss.
test('a recovery step above $1 presses the real button, never a replayed socket order', async () => {
  const t = await page(() => false);
  try {
    new t.win.WebSocket('wss://po.invalid').send('42["openOrder",{"asset":"BTCUSD_otc","amount":1,"action":"call","isDemo":1,"time":60}]');
    t.sent.length = 0;
    const { ready, placed } = await t.order(2);
    assert.equal(ready, true);
    assert.equal(placed, true);
    assert.deepEqual(t.orders.map(Number), [2]);
    assert.deepEqual(t.sent, []);
  } finally { t.win.close(); }
});
