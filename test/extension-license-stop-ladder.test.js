// F4 (Board 2026-11-30): a licence or allowance stop in the middle of a ladder saves the
// ladder, as the payout halt does, so the next Start resumes instead of starting at step 0.
// Runs the real runTradeCycleUnsafe / preservePausedLadder / consumePausedLadder code in a vm
// with a fake chrome.storage.local. The save must never change the stop itself: no telemetry
// upload (its retry messages could replace the stop status), nothing at all at step 0, and a
// storage failure only means there is no "ladder saved" note.
// AVALISA_LICENSE_LADDER_SOURCE can point at another content.js (used to prove the tests
// fail on the code before the fix).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.AVALISA_LICENSE_LADDER_SOURCE || 'extension/content.js', 'utf8');
function section(a, b) {
  const start = source.indexOf(a);
  assert.ok(start >= 0, `missing ${a}`);
  const end = source.indexOf(b, start);
  assert.ok(end > start, `missing ${b}`);
  return source.slice(start, end);
}

const KEY = 'avalisaPausedLadder';
const tick = () => new Promise(r => setImmediate(r));

function harness({ step = 0, amount = 1, license, allowanceBlock = null, storageMode = 'sync' } = {}) {
  const store = {};
  const pendingSets = [];
  const calls = []; // ordered log of status / ui / storage events
  const statuses = [];
  const telemetry = [];
  const state = {
    running: true, stopRequested: false, cycleGeneration: 3, tradeLock: false, isTradeOpen: false,
    martingaleStep: step, currentAmount: amount, tradesCount: 5, lastDirection: 'call',
    usedDealIds: new Set(),
    settings: { startAmount: 1, martingaleMultiplier: 2, martingaleSteps: 'infinite', strategy: 'martingale' },
  };
  const chrome = { storage: { local: {
    set(obj, cb) {
      calls.push('storage.set');
      if (storageMode === 'throw') throw new Error('Extension context invalidated.');
      if (storageMode === 'never') { pendingSets.push({ obj, cb: null }); return; }
      if (storageMode === 'hold') { pendingSets.push({ obj, cb: () => { Object.assign(store, obj); cb(); } }); return; }
      Object.assign(store, obj); setImmediate(cb);
    },
    get(keys, cb) { const out = {}; for (const k of keys) if (k in store) out[k] = store[k]; setImmediate(() => cb(out)); },
    remove(keys, cb) { for (const k of keys) delete store[k]; setImmediate(cb); },
  } } };
  const ctx = vm.createContext({
    state, console, Date, Math, Number, String, parseFloat, Promise, setImmediate, chrome,
    PAUSED_LADDER_KEY: KEY, PAUSED_LADDER_MAX_AGE_MS: 30 * 60 * 1000,
    AvalisaTelemetry: { event(name, reason) { telemetry.push([name, reason]); } },
    document: { getElementById: () => ({ style: {} }) },
    updateStatus(kind, text) { statuses.push([kind, text]); calls.push('status'); },
    updateUI() { calls.push('updateUI'); },
    checkLicense: async () => license,
    getAiAllowanceBlock: () => allowanceBlock,
    clearRuntimeSession: async () => {},
    sleep: async () => {},
    runTradeCycle: async () => {},
    checkPayoutBeforeTrade: async () => { throw new Error('cycle continued past a stop'); },
  });
  vm.runInContext(
    section('function isCycleActive', 'function setTradeLock') +
    section('function preservePausedLadder', 'function clearRuntimeSession') +
    section('function showLimitReachedMessage', 'function hideLimitReachedMessage') +
    section('async function runTradeCycleUnsafe', '// v2.3.1: stronger guard'),
    ctx,
  );
  return { ctx, state, store, pendingSets, calls, statuses, telemetry };
}

const LIMIT = { allowed: false, plan: 'basic', reason: 'Daily trade limit reached' };
const NETWORK = { allowed: false, _networkError: true };
const ALLOWANCE = {
  reason: 'Avalisa Bot trade allowance exhausted',
  message: 'Avalisa Bot allowance reached (20/20). Upgrade to Pro for unlimited Avalisa Bot trades.',
};

test('1. Limit reached at step 2 / $4 saves the ladder and says so', async () => {
  const h = harness({ step: 2, amount: 4, license: LIMIT });
  await h.ctx.runTradeCycleUnsafe(3);
  const saved = h.store[KEY];
  assert.ok(saved, 'paused ladder must be written');
  assert.equal(saved.reason, 'license_limit');
  assert.equal(saved.currentAmount, 4);
  assert.equal(saved.martingaleStep, 2);
  assert.equal(h.state.running, false);
  assert.match(h.statuses.at(-1)[1], /ladder saved for 30 minutes/);
  assert.equal(h.statuses.at(-1)[1], 'Daily trade limit reached — ladder saved for 30 minutes');
  assert.deepEqual(h.telemetry, [], 'the save sends no telemetry');
});

test('2. Limit reached at step 0 writes nothing and shows exactly what it showed before', async () => {
  const h = harness({ step: 0, amount: 1, license: LIMIT });
  await h.ctx.runTradeCycleUnsafe(3);
  assert.equal(h.store[KEY], undefined);
  assert.equal(h.state.running, false);
  assert.deepEqual(h.statuses, [
    ['error', 'Trade limit reached (basic plan)'],
    ['error', 'Daily trade limit reached'],
  ]);
  assert.deepEqual(h.telemetry, [], 'no new upload at step 0');
  assert.ok(!h.calls.includes('storage.set'), 'no storage write at step 0');
});

test('3. Network error mid-ladder saves without telemetry and tells the user to press Start', async () => {
  const h = harness({ step: 1, amount: 2, license: NETWORK });
  await h.ctx.runTradeCycleUnsafe(3);
  assert.ok(h.store[KEY], 'paused ladder must be written');
  assert.equal(h.store[KEY].reason, 'license_network');
  assert.deepEqual(h.telemetry, [], 'no telemetry on the network-error branch');
  assert.equal(h.state.running, false);
  assert.equal(h.statuses[0][1], 'Network error — check connection');
  assert.equal(h.statuses.at(-1)[1],
    'Network error — check connection. Ladder saved for 30 minutes — press Start to resume.');
});

test('4. Allowance exhausted mid-ladder saves the ladder and says so', async () => {
  const h = harness({ step: 3, amount: 8, license: { allowed: true, plan: 'basic' }, allowanceBlock: ALLOWANCE });
  await h.ctx.runTradeCycleUnsafe(3);
  assert.ok(h.store[KEY], 'paused ladder must be written');
  assert.equal(h.store[KEY].reason, 'ai_allowance');
  assert.equal(h.store[KEY].martingaleStep, 3);
  assert.equal(h.state.running, false);
  assert.equal(h.statuses.at(-1)[1], 'Avalisa Bot trade allowance exhausted — ladder saved for 30 minutes');
  assert.deepEqual(h.telemetry, [], 'the save sends no telemetry');
});

test('5. A Start during the pending save does not get the saved-ladder note', async () => {
  for (const [license, allowanceBlock] of [[LIMIT, null], [NETWORK, null], [{ allowed: true }, ALLOWANCE]]) {
    for (const restart of ['generation', 'running']) {
      const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'hold' });
      const run = h.ctx.runTradeCycleUnsafe(3);
      await tick();
      assert.equal(h.pendingSets.length, 1, 'save must be pending');
      const before = h.statuses.length;
      if (restart === 'generation') h.state.cycleGeneration++;
      else h.state.running = true;
      h.pendingSets[0].cb();
      await run;
      assert.equal(h.statuses.length, before, `no status after a ${restart} restart`);
      assert.ok(!h.statuses.some(s => /ladder saved|Ladder saved/.test(s[1])));
    }
  }
});

test('6. A storage write that never returns does not delay the stop', async () => {
  for (const [license, allowanceBlock] of [[LIMIT, null], [NETWORK, null], [{ allowed: true }, ALLOWANCE]]) {
    const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'never' });
    let settled = false;
    h.ctx.runTradeCycleUnsafe(3).then(() => { settled = true; });
    await tick(); await tick();
    assert.equal(h.state.running, false);
    assert.ok(h.calls.includes('updateUI'));
    const setAt = h.calls.indexOf('storage.set');
    if (setAt >= 0) assert.ok(h.calls.indexOf('updateUI') < setAt, 'stop (updateUI) happens before the save');
    assert.ok(h.statuses.length >= 1, 'stop status shown before the save');
    assert.equal(settled, setAt < 0, 'cycle only waits when a save was issued');
  }
});

test('7. Start resumes the saved ladder with unchanged settings and drops it with a changed multiplier', async () => {
  const h = harness({ step: 2, amount: 4, license: LIMIT });
  assert.equal(await h.ctx.preservePausedLadder('license_limit'), true);
  const resumed = await h.ctx.consumePausedLadder({ ...h.state.settings });
  assert.ok(resumed);
  assert.equal(resumed.currentAmount, 4);
  assert.equal(resumed.martingaleStep, 2);
  assert.equal(h.store[KEY], undefined, 'consumed marker is cleared');

  assert.equal(await h.ctx.preservePausedLadder('license_limit'), true);
  assert.equal(await h.ctx.consumePausedLadder({ ...h.state.settings, martingaleMultiplier: 3 }), null);
});

test('8. A storage write that throws leaves the stop exactly as it was before the fix', async () => {
  const plain = {
    limit: [['error', 'Trade limit reached (basic plan)'], ['error', 'Daily trade limit reached']],
    network: [['error', 'Network error — check connection']],
    allowance: [['error', ALLOWANCE.message], ['error', ALLOWANCE.reason]],
  };
  for (const [name, license, allowanceBlock] of [
    ['limit', LIMIT, null], ['network', NETWORK, null], ['allowance', { allowed: true }, ALLOWANCE],
  ]) {
    const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'throw' });
    await h.ctx.runTradeCycleUnsafe(3); // must resolve, not reject into the cycle-error handler
    assert.ok(h.calls.includes('storage.set'), `${name}: a save was attempted`);
    assert.equal(h.state.running, false, `${name}: bot is stopped`);
    assert.deepEqual(h.statuses, plain[name], `${name}: statuses are the plain stop, no saved note`);
    assert.equal(h.store[KEY], undefined);
    assert.deepEqual(h.telemetry, []);
  }
});
