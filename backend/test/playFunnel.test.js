const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'test-secret';

function loadFunnelRouter(recorder) {
  const paths = ['../src/lib/prisma', '../src/lib/funnel', '../src/routes/funnel'].map((p) => require.resolve(p));
  const saved = paths.map((p) => require.cache[p]);
  const stub = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
  delete require.cache[paths[2]];
  stub(paths[0], {});
  stub(paths[1], { recordFunnelEvent: recorder });
  const router = require('../src/routes/funnel');
  return { router, restore: () => paths.forEach((p, i) => { if (saved[i]) require.cache[p] = saved[i]; else delete require.cache[p]; }) };
}

async function post(router, path, body) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, end() { return this; } };
  const req = { body, headers: {} };
  const layer = router.stack.find((l) => l.route?.path === path);
  if (!layer) return null;
  for (const step of layer.route.stack) await step.handle(req, res, () => {});
  return res;
}

const EVENTS = { start: 'play_start', finish: 'play_finish', send: 'play_send', open: 'play_open', demo: 'play_demo_click' };

test('each play signal records its own fixed event and ignores the body', async () => {
  const seen = [];
  const { router, restore } = loadFunnelRouter((_prisma, type, data) => seen.push([type, data]));
  try {
    for (const name of Object.keys(EVENTS)) {
      const res = await post(router, `/play-${name}`, { type: 'unmapped_purchase', userId: 'someone' });
      assert.equal(res.statusCode, 204);
    }
    assert.deepEqual(seen, Object.values(EVENTS).map((type) => [type, { userId: null }]));
    assert.equal(await post(router, '/play-anything'), null);
  } finally { restore(); }
});

test('a recorder that throws never reaches the visitor', async () => {
  const { router, restore } = loadFunnelRouter(() => { throw new Error('down'); });
  try { assert.equal((await post(router, '/play-start')).statusCode, 204); } finally { restore(); }
});
