// F4 (Board 2026-11-30): a licence or allowance stop in the middle of a ladder saves the
// ladder, as the payout halt does, so the next Start resumes instead of starting at step 0.
// Runs the real runTradeCycleUnsafe / preservePausedLadder / consumePausedLadder code in a vm
// with a fake chrome.storage.local. The save must never change the stop itself: no telemetry
// upload (its retry messages could replace the stop status), nothing at all at step 0, and a
// storage failure only means there is no "ladder saved" note. After a confirmed save the
// session record is removed (tests 9 to 14), so a reload cannot resume from it.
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
const SESSION = 'avalisaRuntimeSession';
const tick = () => new Promise(r => setImmediate(r));

function harness({ step = 0, amount = 1, license, allowanceBlock = null, storageMode = 'sync' } = {}) {
  // The session record persistRuntimeSession('resolved') left behind during the run.
  const store = { [SESSION]: { phase: 'resolved', running: true, stopRequested: false } };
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
      if (storageMode === 'drop') { setImmediate(cb); return; } // reports success, stores nothing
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
    clearRuntimeSession: async () => { calls.push('clearRuntimeSession'); delete store[SESSION]; },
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

// The saved ladder carries the recovery once the bot has stopped, so the session record must
// go (as at the other stops that keep the ladder). Left in place, a reload resumed the ladder
// from the session record without using up the saved copy, and a later Start could reopen an
// outdated rung.
const REASONS = [
  ['limit', LIMIT, null, 'license_limit'],
  ['network', NETWORK, null, 'license_network'],
  ['allowance', { allowed: true, plan: 'basic' }, ALLOWANCE, 'ai_allowance'],
];
const PLAIN = {
  limit: [['error', 'Trade limit reached (basic plan)'], ['error', 'Daily trade limit reached']],
  network: [['error', 'Network error — check connection']],
  allowance: [['error', ALLOWANCE.message], ['error', ALLOWANCE.reason]],
};

test('9. Mid-ladder stop writes the ladder first, then removes the session record once, and still says so', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = harness({ step: 2, amount: 4, license, allowanceBlock });
    await h.ctx.runTradeCycleUnsafe(3);
    assert.equal(h.store[KEY]?.reason, reason, `${name}: ladder written`);
    assert.equal(h.store[SESSION], undefined, `${name}: session record removed`);
    const clears = h.calls.filter(c => c === 'clearRuntimeSession').length;
    assert.equal(clears, 1, `${name}: session record removed once`);
    const setAt = h.calls.indexOf('storage.set');
    const clearAt = h.calls.indexOf('clearRuntimeSession');
    assert.ok(setAt >= 0 && setAt < clearAt, `${name}: ladder written before the session record goes`);
    assert.ok(h.calls.lastIndexOf('status') > clearAt, `${name}: note shown after the removal`);
    assert.match(h.statuses.at(-1)[1], /[Ll]adder saved for 30 minutes/, `${name}: saved note shown`);
    assert.deepEqual(h.statuses.slice(0, -1), PLAIN[name], `${name}: stop statuses unchanged before the note`);
    assert.deepEqual(h.telemetry, []);
  }
});

test('10. At step 0 nothing is written or removed and the statuses are exactly the plain stop', async () => {
  for (const [name, license, allowanceBlock] of REASONS) {
    const h = harness({ step: 0, amount: 1, license, allowanceBlock });
    const sessionBefore = h.store[SESSION];
    await h.ctx.runTradeCycleUnsafe(3);
    assert.equal(h.state.running, false, `${name}: bot is stopped`);
    assert.ok(!h.calls.includes('storage.set'), `${name}: no write at step 0`);
    assert.ok(!h.calls.includes('clearRuntimeSession'), `${name}: nothing removed at step 0`);
    assert.equal(h.store[SESSION], sessionBefore, `${name}: session record untouched`);
    assert.equal(h.store[KEY], undefined);
    assert.deepEqual(h.statuses, PLAIN[name], `${name}: statuses exactly the plain stop`);
    assert.deepEqual(h.telemetry, []);
  }
});

test('11. A write that reports success but stored nothing gives no note and keeps the session record', async () => {
  for (const stale of [null, { reason: 'payout_halt', currentAmount: 2, martingaleStep: 1, savedAt: 1 }]) {
    for (const [name, license, allowanceBlock] of REASONS) {
      const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'drop' });
      if (stale) h.store[KEY] = { ...stale };
      const sessionBefore = h.store[SESSION];
      await h.ctx.runTradeCycleUnsafe(3);
      assert.ok(h.calls.includes('storage.set'), `${name}: a save was attempted`);
      assert.equal(h.state.running, false, `${name}: bot is stopped`);
      assert.deepEqual(h.statuses, PLAIN[name], `${name}: statuses are the plain stop, no saved note`);
      assert.ok(!h.calls.includes('clearRuntimeSession'), `${name}: session record not removed`);
      assert.equal(h.store[SESSION], sessionBefore, `${name}: session record kept`);
    }
  }
});

test('12. A Start or Stop during the pending save keeps the (new run\'s) session record and gives no note', async () => {
  for (const [name, license, allowanceBlock] of REASONS) {
    for (const restart of ['generation', 'running']) {
      const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'hold' });
      const run = h.ctx.runTradeCycleUnsafe(3);
      await tick();
      assert.equal(h.pendingSets.length, 1, 'save must be pending');
      const before = h.statuses.length;
      if (restart === 'generation') h.state.cycleGeneration++;
      else h.state.running = true;
      const newRun = { phase: 'started', running: true, owner: 'new run' };
      h.store[SESSION] = newRun;
      h.pendingSets[0].cb();
      await run;
      assert.ok(!h.calls.includes('clearRuntimeSession'), `${name}/${restart}: session record not removed`);
      assert.equal(h.store[SESSION], newRun, `${name}/${restart}: the new run's session record is kept`);
      assert.equal(h.statuses.length, before, `${name}/${restart}: no status after the restart`);
    }
  }
});

// End to end with the real persistRuntimeSession / restoreRuntimeSession / clearRuntimeSession /
// consumePausedLadder / startBot / applyMartingaleLogic, one fake storage shared by the "pages"
// (a reload is a fresh state on the same storage) and a fake clock. Modelled on the reviewer's
// stale-ladder repro.
function world(mode) {
  const store = {};
  const clock = { now: 10_000_000 };
  const w = { store, clock, licence: { allowed: true, plan: 'basic' }, allowanceOn: false, cyclesStarted: [] };
  const chrome = { runtime: { getManifest: () => ({ version: 'x' }), lastError: null }, storage: { local: {
    set(o, cb) { Object.assign(store, JSON.parse(JSON.stringify(o))); setImmediate(cb); },
    get(keys, cb) {
      const out = {};
      for (const k of keys) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      setImmediate(() => cb(out));
    },
    remove(keys, cb) { for (const k of keys) delete store[k]; setImmediate(cb); },
  } } };
  const settings = { startAmount: 1, martingaleMultiplier: 2, martingaleSteps: 'infinite', strategy: 'martingale', delaySeconds: 6 };
  w.settings = settings;
  w.page = () => {
    const state = {
      running: false, stopRequested: false, stopAfterTrade: false, cycleGeneration: 0, tradeLock: false,
      isTradeOpen: false, martingaleStep: 0, currentAmount: 1, tradesCount: 0, lastDirection: null,
      usedDealIds: new Set(), reconciliationRequired: false, settings: { ...settings },
    };
    const ctx = vm.createContext({
      state, console: { log() {}, warn() {}, error() {} }, Math, Number, String, parseFloat, parseInt, Promise,
      Set, Infinity, Object, Array, JSON, setImmediate,
      Date: { now: () => clock.now }, chrome,
      PAUSED_LADDER_KEY: KEY, PAUSED_LADDER_MAX_AGE_MS: 30 * 60 * 1000,
      RUNTIME_SESSION_KEY: SESSION, RUNTIME_SESSION_MAX_AGE_MS: 10 * 60 * 1000,
      getDefaultSettings: () => ({ ...settings }),
      document: { getElementById: () => null },
      window: { confirm: () => true },
      updateStatus() {}, updateUI() {}, updateTradeCounter() {}, updateBottomStatus() {},
      setTimeout() { return 0; }, clearTimeout() {},
      checkLicense: async () => w.licence,
      getAiAllowanceBlock: () => (mode === 'allowance' && w.allowanceOn ? ALLOWANCE : null),
      checkPayoutBeforeTrade: async () => ({ proceed: false }),
      saveCurrentSettings: async () => {}, diagnosePOInterface() {}, assessPOLayoutHealth: () => ({ ok: true }),
      warmupCandleHistory: async () => {},
      runTradeCycle(gen) {
        w.cyclesStarted.push({ gen, amount: state.currentAmount, step: state.martingaleStep });
        return Promise.resolve();
      },
      sleep: async () => {},
    });
    vm.runInContext(
      section('function persistRuntimeSession', '// Merge-seed the buffer') +
      section('function stopAvalisaForDecision', '// v2.4.8: an unexpected error') +
      section('function isCycleActive', '// v2.4.8: a single balance') +
      section('async function runTradeCycleUnsafe', '// v2.3.1: stronger guard') +
      section('function applyMartingaleLogic', '// ─── UI Overlay') +
      section('async function startBot()', 'async function saveCurrentSettings') +
      section('function showLimitReachedMessage', 'function hideLimitReachedMessage'),
      ctx);
    return { ctx, state };
  };
  return w;
}
const flush = async () => { for (let i = 0; i < 20; i++) await tick(); };

// Page 1 runs mid-ladder at step 2 / $4 with the last result persisted, then the next cycle
// hits a licence limit, a licence network error or the allowance stop.
async function stopMidLadder(mode) {
  const w = world(mode);
  const p = w.page();
  Object.assign(p.state, { running: true, cycleGeneration: 5, martingaleStep: 2, currentAmount: 4, tradesCount: 3 });
  await p.ctx.persistRuntimeSession('resolved');
  if (mode === 'limit') w.licence = { allowed: false, plan: 'basic', reason: 'Daily trade limit reached' };
  if (mode === 'network') w.licence = { allowed: false, _networkError: true };
  if (mode === 'allowance') w.allowanceOn = true;
  await p.ctx.runTradeCycleUnsafe(5);
  await flush();
  assert.equal(p.state.running, false, `${mode}: stopped`);
  // The user reloads the tab one minute later, the cause has cleared.
  w.clock.now += 60_000;
  w.licence = { allowed: true, plan: 'basic' };
  w.allowanceOn = false;
  return w;
}

test('13. After a mid-ladder stop a reload does not resume the bot, and the saved rung is still there', async () => {
  for (const mode of ['limit', 'network', 'allowance']) {
    const w = await stopMidLadder(mode);
    const p = w.page();
    assert.equal(await p.ctx.restoreRuntimeSession(), false, `${mode}: reload does not resume`);
    assert.equal(p.state.running, false, `${mode}: bot stays stopped after the reload`);
    const resumed = await p.ctx.consumePausedLadder({ ...w.settings });
    assert.ok(resumed, `${mode}: the saved ladder is still there`);
    assert.equal(Number(resumed.currentAmount), 4, `${mode}: saved amount`);
    assert.equal(Number(resumed.martingaleStep), 2, `${mode}: saved step`);
  }
});

test('14. The reviewer\'s stale path no longer ends on an outdated rung', async () => {
  for (const mode of ['limit', 'network', 'allowance']) {
    for (const ending of ['pair', 'close']) {
      const w = await stopMidLadder(mode);
      let p = w.page();
      // The rung of the last trade the bot really resolved (none since the stop, unless it resumed).
      let truth = { amount: 4, step: 2 };
      const resumed = await p.ctx.restoreRuntimeSession();
      if (resumed) {
        // The resumed cycle trades and loses.
        w.clock.now += 70_000;
        p.ctx.applyMartingaleLogic('loss');
        await p.ctx.persistRuntimeSession('resolved');
        await flush();
        truth = { amount: p.state.currentAmount, step: p.state.martingaleStep };
      }
      if (ending === 'pair') {
        // A stop that neither saves nor clears.
        w.clock.now += 10_000;
        if (p.state.running) p.ctx.stopAvalisaForDecision('Pair changed after signal — restart to rescan');
        w.clock.now += 5 * 60_000;
      } else {
        // Tab closed, Pocket Option opened again 11 minutes later.
        w.clock.now += 11 * 60_000;
        p = w.page();
        await p.ctx.restoreRuntimeSession();
      }
      w.cyclesStarted = [];
      await p.ctx.startBot();
      await flush();
      const start = w.cyclesStarted[0];
      assert.ok(start, `${mode}/${ending}: Start runs a cycle`);
      assert.deepEqual({ amount: start.amount, step: start.step }, truth,
        `${mode}/${ending}: Start trades the true rung, not an outdated one`);
      assert.equal(resumed, false, `${mode}/${ending}: the reload did not resume`);
    }
  }
});

// Tests 15 to 17: the read-back must confirm THIS write. The new write fails silently ('drop')
// and another ladder is already in storage; the clock is frozen so savedAt is exact.
const T0 = 1_800_000_000_000;
class FrozenDate extends Date { static now() { return T0; } }
function staleLadderStop(name, license, allowanceBlock, stale) {
  const h = harness({ step: 2, amount: 4, license, allowanceBlock, storageMode: 'drop' });
  h.ctx.Date = FrozenDate;
  h.store[KEY] = { startAmount: 1, martingaleMultiplier: 2, martingaleSteps: 'infinite', ...stale };
  return h;
}
async function assertNoNoteSessionKept(h, name) {
  const sessionBefore = h.store[SESSION];
  await h.ctx.runTradeCycleUnsafe(3);
  assert.ok(h.calls.includes('storage.set'), `${name}: a save was attempted`);
  assert.equal(h.state.running, false, `${name}: bot is stopped`);
  assert.deepEqual(h.statuses, PLAIN[name], `${name}: statuses exactly the plain stop, no saved note`);
  assert.ok(!h.calls.includes('clearRuntimeSession'), `${name}: session record not removed`);
  assert.equal(h.store[SESSION], sessionBefore, `${name}: session record kept`);
}

test('15. A failed write with a fresh same-reason ladder at another amount in storage gives no note and keeps the session record', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = staleLadderStop(name, license, allowanceBlock,
      { reason, currentAmount: 2, martingaleStep: 2, savedAt: T0 });
    await assertNoNoteSessionKept(h, name);
  }
});

test('16. A failed write with a fresh same-reason ladder at another step in storage gives no note and keeps the session record', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = staleLadderStop(name, license, allowanceBlock,
      { reason, currentAmount: 4, martingaleStep: 1, savedAt: T0 });
    await assertNoNoteSessionKept(h, name);
  }
});

test('17. A failed write with an older identical ladder (saved 29 minutes ago) in storage gives no note and keeps the session record', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = staleLadderStop(name, license, allowanceBlock,
      { reason, currentAmount: 4, martingaleStep: 2, savedAt: T0 - 29 * 60 * 1000 });
    await assertNoNoteSessionKept(h, name);
  }
});

// Test 18 drives the real runTradeCycle -> runTradeCycleUnsafe -> handleTradeCycleError with the
// real clearRuntimeSession and persistRuntimeSession, modelled on the reviewer's faults-real.js.
function realCycleHarness({ license, allowanceBlock, removeThrows = false }) {
  const store = { [SESSION]: { phase: 'resolved', running: true, stopRequested: false } };
  const log = [];
  const statuses = [];
  const chrome = { runtime: { lastError: null, getManifest: () => ({ version: 'x' }) }, storage: { local: {
    set(o, cb) { log.push('set ' + Object.keys(o)); Object.assign(store, JSON.parse(JSON.stringify(o))); setImmediate(cb); },
    get(keys, cb) {
      log.push('get ' + keys);
      const out = {};
      for (const k of keys) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
      setImmediate(() => cb(out));
    },
    remove(keys, cb) {
      log.push('remove ' + keys);
      if (removeThrows) throw new Error('Extension context invalidated.');
      for (const k of keys) delete store[k];
      setImmediate(cb);
    },
  } } };
  const state = {
    running: true, stopRequested: false, cycleGeneration: 3, tradeLock: false, isTradeOpen: false,
    martingaleStep: 2, currentAmount: 4, tradesCount: 5, lastDirection: 'call', usedDealIds: new Set(),
    settings: { startAmount: 1, martingaleMultiplier: 2, martingaleSteps: 'infinite', strategy: 'martingale' },
    stopWatchdog: null,
  };
  const ctx = vm.createContext({
    state, console: { log() {}, warn() {}, error() {} }, Date, Math, Number, String, parseFloat, Promise,
    setImmediate, chrome, Object, Array, JSON, Set,
    PAUSED_LADDER_KEY: KEY, PAUSED_LADDER_MAX_AGE_MS: 30 * 60 * 1000,
    RUNTIME_SESSION_KEY: SESSION, RUNTIME_SESSION_MAX_AGE_MS: 10 * 60 * 1000, MAX_CYCLE_ERROR_RETRIES: 2,
    AvalisaTelemetry: { event(...a) { log.push('telemetry ' + a.join(',')); }, session(...a) { log.push('telemetry.session ' + a.join(',')); } },
    document: { getElementById: () => ({ style: {} }) },
    setTimeout() { log.push('setTimeout'); return 1; }, clearTimeout() {},
    updateStatus(kind, text) { statuses.push([kind, text]); log.push('status'); },
    updateUI() {}, updateTradeCounter() {}, getDefaultSettings: () => ({}),
    checkLicense: async () => license, getAiAllowanceBlock: () => allowanceBlock,
    sleep: async () => {},
    checkPayoutBeforeTrade: async () => { throw new Error('cycle continued past a stop'); },
  });
  vm.runInContext(
    section('function persistRuntimeSession', '// Merge-seed the buffer') +
    section('function isCycleActive', '// v2.4.8: a single balance') +
    section('function showLimitReachedMessage', 'function hideLimitReachedMessage') +
    section('async function handleTradeCycleError', 'async function chooseAvalisaOpportunity') +
    section('async function runTradeCycle(', '// v2.3.1: stronger guard'),
    ctx,
  );
  return { ctx, state, store, log, statuses };
}

test('18. A session-record removal that throws leaves the stop as it is, keeps the note, and never reaches the cycle-error retry', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = realCycleHarness({ license, allowanceBlock, removeThrows: true });
    let settled = false;
    h.ctx.runTradeCycle(3).then(() => { settled = true; });
    for (let i = 0; i < 30; i++) await tick();
    assert.ok(settled, `${name}: the cycle settles`);
    assert.ok(h.log.includes('remove ' + SESSION), `${name}: the removal was attempted`);
    assert.equal(h.store[KEY]?.reason, reason, `${name}: ladder written`);
    assert.equal(h.state.running, false, `${name}: bot is stopped`);
    assert.equal(h.state.cycleGeneration, 3, `${name}: generation unchanged`);
    assert.deepEqual(h.statuses.slice(0, -1), PLAIN[name], `${name}: stop statuses unchanged before the note`);
    assert.match(h.statuses.at(-1)[1], /[Ll]adder saved for 30 minutes/, `${name}: saved note shown`);
    assert.ok(!h.statuses.some(s => s[0] === 'running'), `${name}: no running status after the stop`);
    assert.ok(!h.log.includes('set ' + SESSION), `${name}: no write of the session record`);
    assert.ok(!h.log.includes('setTimeout'), `${name}: no reload timer`);
  }
});

test('19. A Start or Stop while the session-record removal is pending gives no saved note after the removal', async () => {
  for (const [name, license, allowanceBlock] of REASONS) {
    for (const event of ['start', 'stop']) {
      const h = harness({ step: 2, amount: 4, license, allowanceBlock });
      const held = [];
      h.ctx.clearRuntimeSession = () => new Promise(resolve => {
        h.calls.push('clearRuntimeSession');
        held.push(() => { delete h.store[SESSION]; resolve(); });
      });
      const run = h.ctx.runTradeCycleUnsafe(3);
      for (let i = 0; i < 10 && held.length === 0; i++) await tick();
      assert.equal(held.length, 1, `${name}/${event}: removal must be pending`);
      const before = h.statuses.length;
      h.state.cycleGeneration++; // both Start and stopBot bump the generation
      if (event === 'start') h.state.running = true;
      held[0]();
      await run;
      assert.equal(h.statuses.length, before, `${name}/${event}: no status after the release`);
      assert.ok(!h.statuses.some(s => /[Ll]adder saved/.test(s[1])), `${name}/${event}: no saved note`);
    }
  }
});

// Tests 20 and 21 (review of the savedAt check): the exact bound, and the reason condition.
test('20. A failed write with an identical ladder saved 1 ms before this write started gives no note and keeps the session record', async () => {
  for (const [name, license, allowanceBlock, reason] of REASONS) {
    const h = staleLadderStop(name, license, allowanceBlock,
      { reason, currentAmount: 4, martingaleStep: 2, savedAt: T0 - 1 });
    await assertNoNoteSessionKept(h, name);
  }
});

test('21. A failed write with a fresh ladder of another reason at the same amount and step gives no note and keeps the session record', async () => {
  for (const [name, license, allowanceBlock] of REASONS) {
    const h = staleLadderStop(name, license, allowanceBlock,
      { reason: 'payout_halt', currentAmount: 4, martingaleStep: 2, savedAt: T0 });
    await assertNoNoteSessionKept(h, name);
  }
});
