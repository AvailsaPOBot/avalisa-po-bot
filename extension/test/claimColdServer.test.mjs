import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Load apiClient.js with a fake clock so the abort delay each call arms is visible.
async function loadApiClient() {
  const src = await readFile(new URL('../apiClient.js', import.meta.url), 'utf8');
  const delays = [];
  const ctx = {
    state: { jwt: null },
    API_BASE: 'https://api.test',
    AbortController,
    setTimeout: (fn, ms) => { delays.push(ms); return delays.length; },
    clearTimeout: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  };
  vm.runInNewContext(src, ctx);
  return { ctx, delays };
}

test('every existing apiPost/apiGet caller keeps the 15 s timeout', async () => {
  const { ctx, delays } = await loadApiClient();
  await ctx.apiPost('/api/license/check', {});
  await ctx.apiGet('/api/config/x');
  await ctx.fetchWithTimeout('https://api.test/y', {});
  assert.deepEqual(delays, [15000, 15000, 15000]);
});

test('apiPost accepts an optional per-call timeout', async () => {
  const { ctx, delays } = await loadApiClient();
  await ctx.apiPost('/api/license/claim', { poUid: '1' }, 75000);
  assert.deepEqual(delays, [75000]);
});

async function loadClaim(apiPost) {
  const src = await readFile(new URL('../claimFlow.js', import.meta.url), 'utf8');
  const status = { style: {}, innerHTML: '' };
  const timers = [];
  const cleared = [];
  const ctx = {
    document: { getElementById: id => (id === 'av-claim-status' ? status : { style: {} }), querySelector: () => null },
    state: { jwt: 't' },
    apiPost,
    URL,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { cleared.push(id); },
  };
  vm.runInNewContext(src, ctx);
  return { ctx, status, timers, cleared };
}

test('a claim waits about 75 s and says the server is waking after 8 s', async () => {
  let release;
  let timeoutArg;
  const { ctx, status, timers, cleared } = await loadClaim((path, body, timeoutMs) => {
    timeoutArg = timeoutMs;
    return new Promise(resolve => { release = resolve; });
  });
  const pending = ctx.submitClaim('123');
  assert.equal(timeoutArg, 75000);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 8000);
  timers[0].fn();
  assert.match(status.innerHTML, /Waking the server - this can take up to a minute/);
  release({ message: 'ok' });
  await pending;
  assert.deepEqual(cleared, [1]);
  assert.match(status.innerHTML, /Claim submitted/);
});

test('a claim that fails clears the waking notice timer too', async () => {
  const { ctx, status, cleared } = await loadClaim(async () => { throw new TypeError('Failed to fetch'); });
  await ctx.submitClaim('123');
  assert.deepEqual(cleared, [1]);
  assert.match(status.innerHTML, /Network error/);
});
