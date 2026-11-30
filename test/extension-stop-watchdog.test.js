// F1 (Board 2026-11-30): Stop pressed during a trade must not quarantine a trade that is
// still open. The watchdog waits until the result is due plus a grace period, re-arms when
// the due time moved, and is cleared when the trade ends normally.
// AVALISA_STOP_WATCHDOG_SOURCE can point at another content.js (used to prove the tests
// fail on the code before the fix).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.AVALISA_STOP_WATCHDOG_SOURCE || 'extension/content.js', 'utf8');
function section(a, b) {
  const start = source.indexOf(a);
  assert.ok(start >= 0, `missing ${a}`);
  const end = source.indexOf(b, start);
  assert.ok(end > start, `missing ${b}`);
  return source.slice(start, end);
}

const GRACE = 120000;

function harness() {
  const clock = { now: 1_000_000 };
  const state = {
    running: true, stopRequested: false, stopAfterTrade: false, cycleGeneration: 0,
    reconciliationRequired: false, settings: { startAmount: 1 },
  };
  const timers = []; // { fn, ms, id, cleared }
  const phases = [];
  const statuses = [];
  const ctx = vm.createContext({
    state, console, Math, Number,
    Date: { now: () => clock.now },
    setTimeout(fn, ms) { const t = { fn, ms, id: timers.length + 1, cleared: false }; timers.push(t); return t.id; },
    clearTimeout(id) { const t = timers.find(x => x.id === id); if (t) t.cleared = true; },
    updateUI() {}, updateBottomStatus() {},
    updateStatus(kind, text) { statuses.push([kind, text]); },
    persistRuntimeSession: async p => { phases.push(p); return true; },
    clearRuntimeSession: async () => {}, clearPausedLadder: async () => {},
  });
  vm.runInContext(
    section('function isCycleActive', '// v2.4.8: a single balance') +
    section('function stopBot()', 'async function saveCurrentSettings'),
    ctx,
  );
  const live = () => timers.filter(t => !t.cleared);
  const fire = async t => { t.fn(); await new Promise(r => setImmediate(r)); };
  return { ctx, state, clock, timers, live, fire, phases, statuses };
}

// A trade confirmed open; its result is due `dueInMs` from now.
function tradeOpen(h, dueInMs) {
  h.ctx.setTradeLock('trade_open');
  h.state.tradeResultDueAt = h.clock.now + dueInMs;
}

test('1. Stop 5 s into an M5 trade waits for the result instead of 60 s, and an early fire re-arms', async () => {
  const h = harness();
  tradeOpen(h, 303000);
  h.clock.now += 5000; // Stop 5 s in: due in 298 s
  const dueAt = h.state.tradeResultDueAt;
  h.ctx.stopBot();
  assert.equal(h.state.stopAfterTrade, true);
  assert.equal(h.live().length, 1, 'Stop must arm one watchdog');
  const first = h.live()[0];
  assert.equal(first.ms, dueAt + GRACE - h.clock.now);
  assert.equal(first.ms, 298000 + GRACE);
  assert.notEqual(first.ms, 60000);

  // Fire it 60 s after Stop (as the old fixed watchdog did): still open, must not quarantine.
  h.clock.now += 60000;
  await h.fire(first);
  assert.equal(h.state.reconciliationRequired, false);
  assert.equal(h.state.running, true);
  assert.deepEqual(h.phases, []);
  const rearmed = h.live().filter(t => t !== first);
  assert.equal(rearmed.length, 1, 'watchdog must re-arm for the rest');
  assert.equal(rearmed[0].ms, dueAt + GRACE - h.clock.now);
  assert.ok(h.state.stopWatchdog, 're-armed id is kept in state');
});

test('2. Firing after due + grace quarantines the trade', async () => {
  const h = harness();
  tradeOpen(h, 63000);
  h.ctx.stopBot();
  const t = h.live()[0];
  h.clock.now = h.state.tradeResultDueAt + GRACE + 1;
  await h.fire(t);
  assert.equal(h.state.reconciliationRequired, true);
  assert.ok(h.phases.includes('unresolved'));
  assert.equal(h.state.running, false);
  assert.equal(h.state.stopAfterTrade, false);
});

test('3. Unknown due time keeps the old 60 s watchdog and quarantines when it fires', async () => {
  const h = harness();
  h.ctx.setTradeLock('trade_open');
  h.state.tradeResultDueAt = 0;
  h.ctx.stopBot();
  const t = h.live()[0];
  assert.equal(t.ms, 60000);
  h.clock.now += 60000;
  await h.fire(t);
  assert.equal(h.state.reconciliationRequired, true);
  assert.ok(h.phases.includes('unresolved'));
  assert.equal(h.state.running, false);
});

test('4. A due time that moves later after arming (late open) re-arms at the first deadline', async () => {
  const h = harness();
  tradeOpen(h, 10000);
  h.ctx.stopBot();
  const first = h.live()[0];
  assert.equal(first.ms, 10000 + GRACE);
  // Late open confirmation: the cycle publishes a later due time.
  h.state.tradeResultDueAt = h.clock.now + 300000;
  const movedDue = h.state.tradeResultDueAt;
  h.clock.now += first.ms;
  await h.fire(first);
  assert.equal(h.state.reconciliationRequired, false);
  assert.deepEqual(h.phases, []);
  const rearmed = h.live().filter(t => t !== first);
  assert.equal(rearmed.length, 1);
  assert.equal(rearmed[0].ms, movedDue + GRACE - h.clock.now);
});

test('5. A trade that resolves normally clears the watchdog, and a later Stop arms a new one', async () => {
  const h = harness();
  tradeOpen(h, 63000);
  h.ctx.stopBot();
  const first = h.live()[0];
  assert.ok(first);
  // What the cycle does when the result arrives.
  h.ctx.clearTradeLock();
  assert.equal(h.state.tradeResultDueAt, 0);
  h.ctx.stopBot();
  assert.equal(first.cleared, true, 'watchdog timer must be cleared');
  assert.equal(h.state.stopWatchdog, null);
  assert.equal(h.state.running, false);

  // Later in the same page session: Start, trade, Stop again.
  h.state.running = true; h.state.stopRequested = false;
  tradeOpen(h, 63000);
  const before = h.timers.length;
  h.ctx.stopBot();
  assert.equal(h.timers.length, before + 1, 'a new watchdog must be armed');
  assert.equal(h.live().length, 1);
  assert.equal(h.live()[0].ms, 63000 + GRACE);
});

test('6. The cycle publishes the due time and clearTradeLock resets it', () => {
  const cycle = section('async function runTradeCycleUnsafe', '// v2.3.1: stronger guard');
  assert.match(cycle, /setTradeLock\('order_pending'\);\n\s*state\.tradeResultDueAt = Date\.now\(\) \+ ORDER_CONFIRM_BUDGET_MS \+ expiryMs \+ 3000;/);
  assert.match(cycle, /state\.tradeResultDueAt = Date\.now\(\) \+ expiryMs \+ 3000;\n\s*await sleep\(expiryMs \+ 3000\);/);
  const clear = section('function clearTradeLock()', '\n}\n');
  assert.match(clear, /state\.tradeResultDueAt = 0;/);
});

test('7. A watchdog that fires after the cycle generation moved on does nothing and frees the slot', async () => {
  const h = harness();
  tradeOpen(h, 63000);
  h.ctx.stopBot();
  const first = h.live()[0];
  assert.ok(first);
  // Something else ended that cycle (quarantine does this) but the timer still fires.
  h.state.cycleGeneration++;
  h.clock.now = h.state.tradeResultDueAt + GRACE + 1;
  await h.fire(first);
  assert.equal(h.state.reconciliationRequired, false, 'a stale watchdog must not quarantine');
  assert.deepEqual(h.phases, []);
  assert.equal(h.state.stopWatchdog, null, 'the fired timer must not block a later watchdog');

  // A later Stop during a trade can arm a fresh watchdog.
  h.ctx.stopBot();
  const armed = h.live().filter(t => t !== first);
  assert.equal(armed.length, 1);
  assert.equal(h.state.stopWatchdog, armed[0].id);
});
