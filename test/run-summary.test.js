// The panel says what a losing run costs before Start and what the session did after Stop.
// Both are display only. These tests hold the numbers to the bot's own ladder.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('../dashboard/node_modules/jsdom');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const block = source => source.slice(source.indexOf('// >>> avalisa-run-summary'), source.indexOf('// <<< avalisa-run-summary'));
const content = read('extension/content.js');
const panel = read('dashboard/public/webapp-bot/panel.js');
const runtime = read('dashboard/public/webapp-bot/runtime.js');
const R = vm.runInNewContext(`${read('extension/runSummary.js')};AvalisaRunSummary`, { Object });
const plain = value => JSON.parse(JSON.stringify(value));

// Cut one function out of a source file by its braces.
function fn(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, header);
  let depth = 0;
  for (let i = source.indexOf('{', source.indexOf(')', start)); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unclosed');
}

test('desktop and phone use the same block', () => {
  assert.ok(block(panel).length > 1000);
  assert.equal(block(panel), block(read('extension/runSummary.js')));
});

test('the cost is what the bot really stakes, on every setting, desktop and phone', () => {
  const settings = [];
  for (const startAmount of [1, 2, 5, 7.5]) for (const martingaleMultiplier of [2, 2.2, 2.4, 2.6, 2.8, 3])
    for (const martingaleSteps of ['infinite', '1', '2', '3', '4', '5', '6', '8', '10', '12']) settings.push({ startAmount, martingaleMultiplier, martingaleSteps });
  const desktop = vm.createContext({ console: { log() {} }, clearPausedLadder: async () => {} });
  vm.runInContext(`var state; ${fn(content, 'function applyMartingaleLogic(')}`, desktop);
  const phone = vm.createContext({});
  vm.runInContext(`var state, stopped; function stopBot(r) { stopped = r; } ${fn(runtime, 'function maxAllowedProofAmount(')} ${fn(runtime, 'function applyMartingale(')}`, phone);

  for (const s of settings) {
    const want = { start: s.startAmount, mult: s.martingaleMultiplier, steps: s.martingaleSteps };
    const length = s.martingaleSteps === 'infinite' ? 20 : Number(s.martingaleSteps) + 1;
    desktop.state = { settings: s, currentAmount: s.startAmount, martingaleStep: 0 };
    const real = [];
    for (let i = 0; i < length; i++) { real.push(desktop.state.currentAmount); desktop.applyMartingaleLogic('loss'); }
    assert.deepEqual(plain(R.losingRun(want).stakes.slice(0, length)), real, JSON.stringify(s));
    if (s.martingaleSteps !== 'infinite') {
      assert.equal(desktop.state.currentAmount, s.startAmount, 'then back to the start amount');
      assert.equal(R.losingRun(want).stakes.length, length);
    }

    phone.state = { settings: { ...s, maxProofAmount: 64 }, nextAmount: s.startAmount, martingaleStep: 0 };
    phone.stopped = null;
    const onPhone = [];
    for (let i = 0; i < length && !phone.stopped; i++) { onPhone.push(phone.state.nextAmount); phone.applyMartingale('loss'); }
    const run = plain(R.losingRun({ ...want, cap: 64 }));
    assert.deepEqual(run.stakes, onPhone, `phone ${JSON.stringify(s)}`);
    assert.equal(run.stopAt !== null, !!phone.stopped, `phone stop ${JSON.stringify(s)}`);
  }
});

test('the cost line, in words', () => {
  const cost = o => plain(R.cost({ start: 1, mult: 2, ...o }));
  assert.deepEqual(cost({ steps: '2', balance: 100 }), { value: '$7', warn: false, detail: '3 losses in a row: $1 + $2 + $4. Then back to $1.' });
  assert.deepEqual(cost({ steps: '5', balance: 100 }), { value: '$63', warn: true, detail: '6 losses in a row: $1 up to $32. Then back to $1.' });
  assert.deepEqual(cost({ steps: '5', balance: 20 }), { value: '$63', warn: true, detail: '6 losses in a row: $1 up to $32. Your $20 covers 4 losses in a row ($15). The next trade needs $16, so the bot stops there.' });
  assert.deepEqual(cost({ steps: 'infinite', balance: 100 }), { value: 'No limit', warn: true, detail: 'Your $100 covers 6 losses in a row ($63). The next trade needs $64, so the bot stops there. Set Martingale Steps to limit it.' });
  assert.equal(cost({ steps: 'infinite' }).detail, '5 losses in a row cost $31, 8 cost $255. Set Martingale Steps to limit it.');
  assert.deepEqual(cost({ steps: 'infinite', cap: 64, balance: 50000 }), { value: '$127', warn: false, detail: '7 losses in a row: $1 up to $64. Then the bot stops: the next trade needs $128, over the $64 phone limit.' });
  assert.match(cost({ start: 5, steps: '2', balance: 3 }).detail, /Your \$3 does not cover the first trade\./);
});

test('session totals: result, lowest point, biggest trade, losing streak', () => {
  const trades = [['win', 1, 0.92], ['loss', 1], ['loss', 2], ['tie', 4], ['loss', 4], ['win', 1, 0.92]];
  const t = trades.reduce((s, [result, amount, exact]) => R.add(s, { result, amount, exact }), { account: 'Demo' });
  assert.deepEqual(plain(R.summary(t, 6, 'Demo')), {
    title: 'Last session (Demo)', value: '$5.16 down', note: '',
    rows: [['Won and lost', '2 and 3, 1 tie'], ['Lowest point', '$6.08 down'], ['Biggest trade', '$4'], ['Most losses in a row', '3']],
  });
  assert.equal(R.summary(null, 0), null, 'no session, nothing shown');
  assert.equal(R.summary({}, 0), null, 'started and stopped before a trade');
  assert.match(R.summary(t, 7).note, /^1 trade has no confirmed result and is not counted/);
  assert.equal(R.summary({}, 1).value, 'No result yet');
});

test('what a trade paid: Pocket Option’s figure first, then a balance change that fits the payout', () => {
  assert.equal(R.paid({ result: 'win', amount: 10, exact: 9.2, before: 100, after: 100 }), 9.2);
  assert.equal(R.paid({ result: 'win', amount: 10, before: 100, after: 109.2, payout: 92 }), 9.2);
  assert.equal(R.paid({ result: 'win', amount: 1, before: 49999, after: 49999.88, payout: 92 }), 0.88, 'PO paid 88% on a 92% button');
  assert.equal(R.paid({ result: 'win', amount: 10, before: 100, after: 104, payout: 92 }), 9.2, 'balance still counting up');
  assert.equal(R.paid({ result: 'win', amount: 10, before: 100, after: 609.2, payout: 92 }), 9.2, 'a deposit is not a win');
  assert.equal(R.paid({ result: 'loss', amount: 10, before: 100, after: 100 }), -10);
  assert.equal(R.paid({ result: 'win', amount: 10 }), null);
  assert.match(R.summary(R.add(null, { result: 'win', amount: 10 }), 1).value, /Even/);
  assert.equal(R.add(null, { result: 'win', amount: 10 }).about, true);
});

test('the summary can never stop a trade: every hook in the trade loop is guarded', () => {
  for (const name of ['renderRunCost', 'renderRunSummary', 'saveRunTotals', 'beginRunTotals', 'recordRunTrade', 'restoreRunTotals']) {
    assert.match(fn(content, `function ${name}(`), /\{\s*try \{/, name);
  }
  const context = vm.createContext({ debugLog() {}, state: { runTotals: {}, recentCloseEvents: [] } });
  vm.runInContext(`${fn(content, 'function saveRunTotals(')} ${fn(content, 'function recordRunTrade(')}`, context);
  assert.doesNotThrow(() => context.recordRunTrade({ result: 'win', amount: 1 }), 'runSummary.js missing');
  const trading = fn(content, 'function applyMartingaleLogic(') + fn(runtime, 'function applyMartingale(');
  assert.doesNotMatch(trading, /runTotals|RunSummary/, 'the ladder never reads the summary');
});

test('phone panel: cost before Start, nothing while running, the summary after Stop', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div>QT Demo USD 100.00</div></body></html>', { url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/', runScripts: 'outside-only' });
  const win = dom.window;
  Object.assign(win, { TextDecoder, AbortController, fetch: async () => { throw new Error('offline in test'); } });
  try {
    win.eval(runtime);
    await new Promise(r => setTimeout(r, 50));
    win.AvalisaProof.scan = () => {};
    const real = win.AvalisaProof.snapshot;
    let over = { balance: '$100.00', botRunning: false };
    win.AvalisaProof.snapshot = () => JSON.stringify({ ...JSON.parse(real()), ...over });
    win.eval(panel);
    const $ = s => win.document.getElementById('avalisa-webapp-bot').shadowRoot.querySelector(s);
    assert.equal($('.run-cost [data-run=value]').textContent, '$127');
    assert.match($('.run-cost [data-run=detail]').textContent, /Your \$100 covers 6 losses in a row \(\$63\)/);
    $('[data-k=martingaleSteps]').value = '2';
    $('[data-k=martingaleSteps]').dispatchEvent(new win.Event('input'));
    assert.equal($('.run-cost [data-run=value]').textContent, '$7');
    assert.equal($('.run-summary').hidden, true);

    const runTotals = win.AvalisaRunSummary.add({ account: 'Demo' }, { result: 'loss', amount: 1 });
    over = { ...over, botRunning: true, tradesCount: 1, runTotals };
    win.AvalisaWebappPanel.render();
    assert.equal($('.run-summary').hidden, true, 'hidden while running');
    over = { ...over, botRunning: false };
    win.AvalisaWebappPanel.render();
    assert.equal($('.run-summary').hidden, false);
    assert.equal($('.run-summary [data-run=value]').textContent, '$1 down');
  } finally { win.close(); }
});
