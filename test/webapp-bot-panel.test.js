const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const { JSDOM } = require('../dashboard/node_modules/jsdom');

// Seen on a real iPhone (2026-10-15): a licence check that timed out left a signed-in user
// looking signed out, with Start greyed out and no way to retry short of reloading.
const root = path.resolve(__dirname, '..');
const runtime = fs.readFileSync(path.join(root, 'mobile-proof/ios/AvalisaMobileProof/ProofRuntime.js'), 'utf8');
const panel = fs.readFileSync(path.join(root, 'dashboard/public/webapp-bot/panel.js'), 'utf8');

test('a network failure keeps the signed-in view and offers Retry', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div>QT Demo USD 100.00</div></body></html>', {
    url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  win.localStorage.setItem('avalisa.webappBot.auth.v1', JSON.stringify({ jwt: 'jwt-1', userId: 'u1', userEmail: 'a@b.c' }));
  win.fetch = async () => { const e = new Error('Fetch is aborted'); e.name = 'AbortError'; throw e; };
  try {
    win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
    await new Promise(r => setTimeout(r, 50));
    win.AvalisaProof.debug.state.demoMode = 'confirmed';
    win.AvalisaProof.scan = () => {};
    win.eval(`${panel}\n//# sourceURL=panel.js`);
    await new Promise(r => setTimeout(r, 50));
    // The runtime's own scan cannot read this stub page, so pin the mode the panel reads.
    const snap = JSON.parse(win.AvalisaProof.snapshot());
    assert.equal(snap.authStatus, 'error');
    const shadow = win.document.getElementById('avalisa-webapp-bot').shadowRoot;
    const realSnapshot = win.AvalisaProof.snapshot;
    win.AvalisaProof.snapshot = () => JSON.stringify({ ...JSON.parse(realSnapshot()), demoMode: 'confirmed' });
    win.AvalisaWebappPanel.render();
    assert.equal(shadow.querySelector('.auth-in').hidden, false, 'still shown as signed in');
    assert.equal(shadow.querySelector('.auth-out').hidden, true, 'no sign-in prompt');
    assert.equal(shadow.querySelector('.start').disabled, false, 'Retry is tappable');
    assert.match(shadow.querySelector('.start').textContent, /Retry/);
    assert.match(shadow.querySelector('.status').textContent, /Could not reach the Avalisa server/);

    // Retry must only re-check the plan — never start the bot (seen on the Board's iPhone:
    // the check timed out while the backend woke up, and Retry was wired to Start).
    let started = 0, checked = 0;
    win.AvalisaProof.startBot = () => { started += 1; };
    win.AvalisaProof.checkLicense = async () => { checked += 1; };
    shadow.querySelector('.start').click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(started, 0, 'Retry did not start the bot');
    assert.equal(checked, 1, 'Retry re-checked the plan');
    assert.equal(shadow.querySelector('.plan').textContent, '…', 'no guessed plan badge while unknown');
  } finally {
    win.close();
  }
});

// Phone UX (2026-11-08): the open panel covers ~2/3 of the PO chart. It folds to the header
// when the bot starts and unfolds when it stops (stop reason / demo-limit card must be seen),
// without overwriting the user's saved open/closed choice.
test('the panel folds when the bot starts and unfolds when it stops', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div>QT Demo USD 100.00</div></body></html>', {
    url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  win.fetch = async () => { throw new Error('offline in test'); };
  try {
    win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
    await new Promise(r => setTimeout(r, 50));
    win.AvalisaProof.scan = () => {};
    win.eval(`${panel}\n//# sourceURL=panel.js`);
    await new Promise(r => setTimeout(r, 50));
    const shadow = win.document.getElementById('avalisa-webapp-bot').shadowRoot;
    const dock = shadow.querySelector('.dock');
    const realSnapshot = win.AvalisaProof.snapshot;
    let running = false;
    win.AvalisaProof.snapshot = () => JSON.stringify({ ...JSON.parse(realSnapshot()), botRunning: running });
    win.AvalisaWebappPanel.render();
    assert.equal(dock.classList.contains('closed'), false, 'opens by default');

    running = true; win.AvalisaWebappPanel.render();
    assert.equal(dock.classList.contains('closed'), true, 'folded once running');
    running = true; win.AvalisaWebappPanel.render();
    assert.equal(dock.classList.contains('closed'), true, 'stays folded while running');

    shadow.querySelector('.toggle').click();
    assert.equal(dock.classList.contains('closed'), false, 'user can still open it while running');

    running = false; win.AvalisaWebappPanel.render();
    assert.equal(dock.classList.contains('closed'), false, 'unfolded after stop');
    assert.equal(win.localStorage.getItem('avalisa.webappBot.panelOpen.v1'), 'true', 'saved choice untouched by auto-fold');
  } finally {
    win.close();
  }
});

// Accessibility (2026-11-30): status changes are announced to screen readers, the 1 s refresh
// does not rewrite (and so re-announce) an unchanged status, and the fold button reports its state.
test('the status is a polite live region and the fold button reports open or closed', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div>QT Demo USD 100.00</div></body></html>', {
    url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  win.fetch = async () => { throw new Error('offline in test'); };
  try {
    win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
    await new Promise(r => setTimeout(r, 50));
    win.AvalisaProof.scan = () => {};
    win.eval(`${panel}\n//# sourceURL=panel.js`);
    await new Promise(r => setTimeout(r, 50));
    const shadow = win.document.getElementById('avalisa-webapp-bot').shadowRoot;
    const status = shadow.querySelector('.status');
    const live = shadow.querySelector('.status-live');
    assert.equal(status.getAttribute('role'), null, 'the visible line is not itself a live region');
    assert.equal(status.getAttribute('aria-live'), null);
    assert.equal(live.getAttribute('role'), 'status');
    assert.equal(live.getAttribute('aria-live'), 'polite');
    win.AvalisaWebappPanel.render();
    assert.equal(live.textContent, status.textContent);
    const node = live.firstChild;
    win.AvalisaWebappPanel.render();
    assert.equal(live.firstChild, node, 'unchanged status text is not re-announced');

    const toggle = shadow.querySelector('.toggle');
    const before = toggle.getAttribute('aria-expanded');
    assert.match(before, /^(true|false)$/);
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), before === 'true' ? 'false' : 'true');
    assert.equal(shadow.querySelector('.dock').classList.contains('closed'), before === 'true');
  } finally {
    win.close();
  }
});

// A settling countdown rewrites lastTradeStatus every result poll; the visible line follows it,
// but screen readers only hear it again when the words change, not when a digit ticks.
test('a settling countdown tick updates the visible status without re-announcing it', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div>QT Demo USD 100.00</div></body></html>', {
    url: 'https://m.po.trade/en/cabinet/demo-quick-high-low/',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  win.TextDecoder = TextDecoder;
  win.AbortController = AbortController;
  win.fetch = async () => { throw new Error('offline in test'); };
  try {
    win.eval(`${runtime}\n//# sourceURL=ProofRuntime.js`);
    await new Promise(r => setTimeout(r, 50));
    win.AvalisaProof.scan = () => {};
    win.eval(`${panel}\n//# sourceURL=panel.js`);
    await new Promise(r => setTimeout(r, 50));
    const shadow = win.document.getElementById('avalisa-webapp-bot').shadowRoot;
    const status = shadow.querySelector('.status');
    const live = shadow.querySelector('.status-live');
    const base = JSON.parse(win.AvalisaProof.snapshot());
    const show = (patch) => {
      win.AvalisaProof.snapshot = () => JSON.stringify(Object.assign({}, base, { botRunning: true, demoMode: 'confirmed' }, patch));
      win.AvalisaWebappPanel.render();
    };
    show({ lastTradeStatus: 'trade open $1; settling (12s left)' });
    assert.match(status.textContent, /settling \(12s left\)/);
    assert.match(live.textContent, /settling \(12s left\)/);
    const node = live.firstChild;
    show({ lastTradeStatus: 'trade open $1; settling (11s left)' });
    assert.match(status.textContent, /settling \(11s left\)/, 'the visible line still counts down');
    assert.equal(live.firstChild, node, 'a countdown tick is not re-announced');
    show({ lastTradeStatus: 'waiting for next signal' });
    assert.match(live.textContent, /waiting for next signal/, 'a new status is announced');
    show({ lastTradeStatus: '' });
    assert.equal(status.textContent, 'Status: Running · Demo', 'no dangling separator before a trade status exists');
  } finally {
    win.close();
  }
});
