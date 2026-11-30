import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Runs login.js against a minimal fake DOM so the sign-in network path can be checked
// without a browser: a stalled backend must end in a visible error, and a second Enter
// press must not send a second request.
async function loadLogin({ fetchImpl }) {
  const src = await readFile(new URL('../login.js', import.meta.url), 'utf8');
  const listeners = {};
  const el = id => ({
    id, value: '', disabled: false, textContent: '', className: '',
    addEventListener(type, fn) { listeners[`${id}:${type}`] = fn; },
    focus() {},
  });
  const els = { email: el('email'), password: el('password'), submit: el('submit'), msg: el('msg') };
  const timers = [];
  const ctx = {
    document: { getElementById: id => els[id] },
    fetch: fetchImpl,
    AbortController,
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; },
    clearTimeout: tid => { if (timers[tid]) timers[tid].cleared = true; },
    chrome: { storage: { local: { set: async () => {} } } },
    parent: { postMessage() {} },
    JSON,
  };
  vm.runInNewContext(src, ctx);
  const fire = (ms) => timers.filter(t => t.ms === ms && !t.cleared).forEach(t => { t.cleared = true; t.fn(); });
  return { els, listeners, timers, fire };
}

test('a login request that never answers is aborted and the user sees a retry message', async () => {
  let seenSignal;
  const fetchImpl = (_url, opts) => new Promise((_, reject) => {
    seenSignal = opts.signal;
    opts.signal.addEventListener('abort', () => {
      const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
    });
  });
  const { els, listeners, timers, fire } = await loadLogin({ fetchImpl });
  els.email.value = 'a@b.c';
  els.password.value = 'x';
  const done = listeners['submit:click']();
  assert.ok(seenSignal, 'login fetch must carry an abort signal');
  assert.equal(els.submit.disabled, true);

  const slow = timers.find(t => t.ms < 20000);
  fire(slow.ms);
  assert.match(els.msg.textContent, /up to a minute/);

  const abort = timers.find(t => t.ms >= 60000);
  assert.ok(abort, 'timeout must allow a cold backend at least a minute');
  fire(abort.ms);
  await done;
  assert.match(els.msg.textContent, /did not answer in time/);
  assert.equal(els.msg.className, 'msg error');
  assert.equal(els.submit.disabled, false);
});

test('pressing Enter while a sign-in is in flight does not send a second request', async () => {
  let calls = 0;
  let resolve;
  const fetchImpl = () => { calls++; return new Promise(r => { resolve = r; }); };
  const { els, listeners } = await loadLogin({ fetchImpl });
  els.email.value = 'a@b.c';
  els.password.value = 'x';
  const first = listeners['submit:click']();
  listeners['password:keydown']({ key: 'Enter' });
  assert.equal(calls, 1);
  resolve({ ok: false, status: 401, json: async () => ({ error: 'Invalid credentials' }) });
  await first;
  assert.equal(els.msg.textContent, 'Invalid credentials');
  assert.equal(els.submit.disabled, false);
  listeners['password:keydown']({ key: 'Enter' });
  assert.equal(calls, 2, 'a new attempt is allowed once the first has finished');
});
