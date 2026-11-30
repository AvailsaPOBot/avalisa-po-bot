import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// The backend refuses claims with HTTP 400 + { error }, which apiPost throws. Those
// must reach the user as the real reason, not as "Network error".
async function runClaim(apiPost) {
  const src = await readFile(new URL('../claimFlow.js', import.meta.url), 'utf8');
  const status = { style: {}, innerHTML: '' };
  const ctx = {
    document: { getElementById: id => (id === 'av-claim-status' ? status : { style: {} }), querySelector: () => null },
    state: { jwt: 't' },
    apiPost,
    URL,
  };
  vm.runInNewContext(src, ctx);
  await ctx.submitClaim('123');
  return status.innerHTML;
}

const httpError = msg => async () => { throw new Error(msg); };

test('an already-linked UID refused with HTTP 400 is shown as such, not as a network error', async () => {
  const html = await runClaim(httpError('This PO UID is already linked to another account.'));
  assert.match(html, /already linked to another account/);
  assert.doesNotMatch(html, /Network error/);
});

test('a claim already under review says so', async () => {
  assert.match(await runClaim(httpError('Your claim is already under review. Please wait.')), /under review/);
});

test('other server reasons are shown escaped', async () => {
  const html = await runClaim(httpError('Your account is already linked to PO UID <b>1</b>. Email support to change it.'));
  assert.match(html, /Email support/);
  assert.doesNotMatch(html, /<b>/);
});

test('a real network failure or timeout still says network error', async () => {
  assert.match(await runClaim(async () => { throw new TypeError('Failed to fetch'); }), /Network error/);
  assert.match(await runClaim(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }), /Network error/);
  assert.match(await runClaim(httpError('HTTP 502')), /Network error/);
});
