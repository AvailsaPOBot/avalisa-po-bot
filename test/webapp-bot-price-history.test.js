const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const { JSDOM } = require('../dashboard/node_modules/jsdom');

// Opened from the bookmark, the bot attaches after PO has sent the chart's history. It used to
// sit at one candle, count that as "no signal" 20 times and stop, so Avalisa Bot never traded.
const root = path.resolve(__dirname, '..');
const runtime = fs.readFileSync(path.join(root, 'mobile-proof/ios/AvalisaMobileProof/ProofRuntime.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function lateStart(strategy, license = { allowed: true, plan: 'lifetime' }, chart = '<div class="current-symbol">EUR/USD OTC</div>') {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${chart}<div>QT Demo USD 100.00</div></body></html>`, {
    url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/', runScripts: 'outside-only',
  });
  const win = dom.window;
  await new Promise(resolve => (win.document.readyState === 'complete' ? resolve() : win.addEventListener('load', resolve)));
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 });
  win.fetch = async () => new Response(JSON.stringify(license), { status: 200, headers: { 'Content-Type': 'application/json' } });
  win.TextDecoder = TextDecoder; win.AbortController = AbortController; win.ArrayBuffer = ArrayBuffer;
  const sent = [];
  class FakeSocket extends win.EventTarget { constructor() { super(); this.readyState = 1; } send(data) { sent.push(data); } }
  win.WebSocket = FakeSocket;
  const socket = new FakeSocket();
  win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
  const proof = win.AvalisaProof;
  proof.setSettings({ settings: { strategy, intensity: 'low' } });
  const receive = async value => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    socket.dispatchEvent(new win.MessageEvent('message', { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
    await tick();
  };
  const asks = () => sent.filter(s => /changeSymbol/.test(s));
  const history = (from, seconds, period = 1) => ({ asset: 'EURUSD_otc', period, history: Array.from({ length: seconds }, (_, i) => [from + i, 1.1 + (i % 7) / 10000]) });
  return { win, proof, socket, receive, asks, history, state: proof.debug.state };
}
const START = 1797980400; // on a 30 s boundary

test('Avalisa Bot asks PO for the 30 s history once it has the price socket', async () => {
  const t = await lateStart('ai');
  try {
    t.proof.scan();
    assert.equal(t.asks().length, 0, 'nothing to ask before the socket is known');
    t.socket.send('3');
    await t.receive([['EURUSD_otc', START + 630, 1.1]]);
    t.proof.scan();
    t.proof.scan();
    assert.deepEqual(t.asks(), ['42["changeSymbol",{"asset":"EURUSD_otc","period":30}]'], 'asked once, for the pair on screen');
    await t.receive(t.history(START, 630, 30));
    assert.equal(JSON.parse(t.proof.snapshot()).candleCount, 21);
    t.proof.scan();
    assert.equal(t.asks().length, 1, 'no repeat once history has arrived');
  } finally { t.win.close(); }
});

test("PO's own one-second history is grouped into the 30 s candles the bot analyses", async () => {
  const t = await lateStart('ai');
  try {
    t.socket.send('3');
    await t.receive(t.history(START, 630, 1));
    const candles = t.state.candleBuffer['EURUSD_otc:30'];
    assert.equal(candles.length, 21);
    assert.equal(candles[1].time - candles[0].time, 30);
    await t.receive(t.history(START + 300, 630, 1));
    assert.equal(t.state.candleBuffer['EURUSD_otc:30'].length, 31, 'a later history extends the buffer');
    await t.receive(t.history(START + 9000, 630, 1));
    assert.equal(t.state.candleBuffer['EURUSD_otc:30'].length, 21, 'candles across a gap are dropped');
  } finally { t.win.close(); }
});

test('Martingale never asks for history and keeps the chart period', async () => {
  const t = await lateStart('martingale');
  try {
    t.socket.send('3');
    await t.receive([['EURUSD_otc', START, 1.1]]);
    t.proof.scan();
    assert.equal(t.asks().length, 0);
    await t.receive(t.history(START, 40, 1));
    assert.equal(t.state.activePeriod, 1);
  } finally { t.win.close(); }
});

test('waiting for history does not use up the skip streak', async () => {
  const t = await lateStart('ai');
  try {
    t.state.demoMode = 'confirmed';
    await t.proof.startBot();
    assert.equal(t.state.botRunning, true, t.state.lastTradeStatus);
    assert.equal(t.state.lastTradeStatus, 'loading price history (0/12)');
    assert.equal(t.state.aiSkipStreak, 0);
    t.proof.stopBot('test over');
  } finally { t.win.close(); }
});

test('a free plan is told why at once, not shown a loading message', async () => {
  const t = await lateStart('ai', { allowed: true, plan: 'free', tradesRemaining: 10 });
  try {
    t.state.demoMode = 'confirmed';
    await t.proof.startBot();
    assert.equal(t.state.botRunning, false);
    assert.match(t.state.lastTradeStatus, /requires Basic or Pro/i);
  } finally { t.win.close(); }
});

// Seen on a real iPhone, 23 Dec 2026: the chart said "Bitcoin OTC", the feed said BTCUSD_otc, and
// the bot waited for history under the wrong name.
test('a pair whose label is not its feed id gets its history, with no favourites on the page', async () => {
  const t = await lateStart('ai', undefined, '<div class="current-symbol">Bitcoin OTC</div>');
  const realNow = t.win.Date.now;
  let ahead = 0;
  t.win.Date.now = () => realNow() + ahead;
  try {
    t.socket.send('3');
    t.proof.scan();
    assert.equal(t.asks().length, 0, 'never asks with the label');
    ahead = 4000;
    await t.receive([['BTCUSD_otc', START + 630, 45421.5]]);
    t.proof.scan();
    assert.deepEqual(t.asks(), ['42["changeSymbol",{"asset":"BTCUSD_otc","period":30}]']);
    await t.receive({ ...t.history(START, 630, 30), asset: 'BTCUSD_otc' });
    t.proof.scan();
    assert.equal(JSON.parse(t.proof.snapshot()).candleCount, 21, 'still there after a scan re-reads the label');
  } finally { t.win.close(); }
});

test('the favourites bar gives the feed id at once; a pair just left is not mistaken for the new one', async () => {
  const bar = '<div class="assets-favorites-item" data-id="BTCUSD_otc"><span class="assets-favorites-item__label">Bitcoin OTC</span></div>';
  const t = await lateStart('ai', undefined, `<div class="current-symbol">Bitcoin OTC</div>${bar}`);
  try {
    t.proof.scan();
    assert.equal(t.state.activePair, 'BTCUSD_otc');
    await t.receive([['BTCUSD_otc', START, 45421.5]]);
    t.win.document.querySelector('.current-symbol').textContent = 'Gold OTC';
    t.proof.scan();
    assert.notEqual(t.state.activePair, 'BTCUSD_otc');
  } finally { t.win.close(); }
});
