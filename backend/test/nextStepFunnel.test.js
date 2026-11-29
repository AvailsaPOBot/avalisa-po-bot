const test = require('node:test');
const assert = require('node:assert/strict');

function loadFunnelRouter({ recorder = () => {} } = {}) {
  const prismaPath = require.resolve('../src/lib/prisma');
  const funnelLibPath = require.resolve('../src/lib/funnel');
  const funnelRoutePath = require.resolve('../src/routes/funnel');
  const originalPrisma = require.cache[prismaPath];
  const originalFunnelLib = require.cache[funnelLibPath];

  delete require.cache[funnelRoutePath];
  require.cache[prismaPath] = {
    id: prismaPath,
    filename: prismaPath,
    loaded: true,
    exports: {},
  };
  require.cache[funnelLibPath] = {
    id: funnelLibPath,
    filename: funnelLibPath,
    loaded: true,
    exports: { recordFunnelEvent: recorder },
  };
  const router = require('../src/routes/funnel');

  return {
    router,
    restore() {
      delete require.cache[funnelRoutePath];
      if (originalPrisma) require.cache[prismaPath] = originalPrisma;
      else delete require.cache[prismaPath];
      if (originalFunnelLib) require.cache[funnelLibPath] = originalFunnelLib;
      else delete require.cache[funnelLibPath];
    },
  };
}

async function post(router, path, body) {
  const response = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      return this;
    },
  };
  const handler = router.stack.find((layer) => layer.route?.path === path).route.stack[0].handle;
  await handler({ body }, response);
  return response;
}

const CASES = [
  ['/next-step-view', 'next_step_card_view', undefined],
  ['/next-step-click', 'next_step_card_click', { meta: { cta: 'pro_monthly' } }],
];

for (const [path, type, opts] of CASES) {
  const expected = opts ? [[{}, type, opts]] : [[{}, type]];

  test(`${path} records exactly one fixed funnel event and returns 204`, async () => {
    const calls = [];
    const { router, restore } = loadFunnelRouter({ recorder: (...args) => calls.push(args) });
    try {
      const response = await post(router, path);
      assert.equal(response.statusCode, 204);
      assert.deepEqual(calls, expected);
    } finally {
      restore();
    }
  });

  test(`${path} ignores a posted body`, async () => {
    const calls = [];
    const { router, restore } = loadFunnelRouter({ recorder: (...args) => calls.push(args) });
    try {
      const response = await post(router, path, { type: 'checkout_click', meta: { cta: 'x' } });
      assert.equal(response.statusCode, 204);
      assert.deepEqual(calls, expected);
    } finally {
      restore();
    }
  });

  test(`a broken recorder on ${path} still returns 204`, async () => {
    const { router, restore } = loadFunnelRouter({ recorder: () => { throw new Error('analytics unavailable'); } });
    try {
      const response = await post(router, path);
      assert.equal(response.statusCode, 204);
    } finally {
      restore();
    }
  });
}
