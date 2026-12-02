const test = require('node:test');
const assert = require('node:assert/strict');

// Updated for the userId-attributed next-step routes. The routes now run
// optionalAuthMiddleware (src/middleware/auth.js:38) before the fixed-event handler,
// so each test case supplies headers and a prisma stub (user.findUnique) alongside the
// recorder. jsonwebtoken must be resolvable from src/middleware; in a temp run tree it
// is stubbed under node_modules/jsonwebtoken.

const JWT_SECRET = 'test-secret';
process.env.JWT_SECRET = JWT_SECRET;

function loadFunnelRouter({ recorder = () => {}, prisma = {} } = {}) {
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
    exports: prisma,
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

// Executes the full per-route middleware chain (optionalAuthMiddleware then the
// fixed-event handler) against a synthetic req/res.
async function post(router, path, { body, headers } = {}) {
  const req = { body, headers: headers || {} };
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
  const route = router.stack.find((layer) => layer.route?.path === path).route;
  for (const layer of route.stack) {
    await layer.handle(req, response, () => {});
  }
  return { response, req };
}

function userPrisma() {
  return {
    user: {
      findUnique: async ({ where }) => ({
        id: where.id,
        email: 'u@example.com',
        isAdmin: false,
        poUserId: null,
      }),
    },
  };
}

function bearer(userId) {
  const jwt = require('jsonwebtoken');
  return `Bearer ${jwt.sign({ userId }, JWT_SECRET)}`;
}

// Asserts exactly one recorder call: (prismaStub, type, expectedOpts).
function assertOneCall(calls, prismaStub, type, expectedOpts) {
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], prismaStub);
  assert.equal(calls[0][1], type);
  assert.deepEqual(calls[0][2], expectedOpts);
}

for (const [path, type, anonymousOpts] of [
  ['/next-step-view', 'next_step_card_view', { userId: null }],
  ['/next-step-click', 'next_step_card_click', { userId: null, meta: { cta: 'pro_monthly' } }],
]) {
  const attributedOpts = { ...anonymousOpts, userId: 'user-123' };

  test(`${path} without a token records the fixed event anonymously (userId null) and returns 204`, async () => {
    const calls = [];
    const prismaStub = userPrisma();
    const { router, restore } = loadFunnelRouter({
      recorder: (...args) => calls.push(args),
      prisma: prismaStub,
    });
    try {
      const { response } = await post(router, path);
      assert.equal(response.statusCode, 204);
      assertOneCall(calls, prismaStub, type, anonymousOpts);
    } finally {
      restore();
    }
  });

  test(`${path} with a valid token attributes the event to the token's user and returns 204`, async () => {
    const calls = [];
    const prismaStub = userPrisma();
    const { router, restore } = loadFunnelRouter({
      recorder: (...args) => calls.push(args),
      prisma: prismaStub,
    });
    try {
      const { response, req } = await post(router, path, {
        headers: { authorization: bearer('user-123') },
      });
      assert.equal(response.statusCode, 204);
      assert.equal(req.userId, 'user-123');
      assertOneCall(calls, prismaStub, type, attributedOpts);
    } finally {
      restore();
    }
  });

  test(`${path} with an invalid token stays anonymous (userId null), still 204`, async () => {
    const calls = [];
    const prismaStub = userPrisma();
    const { router, restore } = loadFunnelRouter({
      recorder: (...args) => calls.push(args),
      prisma: prismaStub,
    });
    try {
      const { response } = await post(router, path, {
        headers: { authorization: 'Bearer not.a.jwt' },
      });
      assert.equal(response.statusCode, 204);
      assertOneCall(calls, prismaStub, type, anonymousOpts);
    } finally {
      restore();
    }
  });

  test(`${path} ignores a posted body (fixed event, body never read into the record)`, async () => {
    const calls = [];
    const prismaStub = userPrisma();
    const { router, restore } = loadFunnelRouter({
      recorder: (...args) => calls.push(args),
      prisma: prismaStub,
    });
    try {
      const { response } = await post(router, path, {
        body: { type: 'checkout_click', meta: { cta: 'x' } },
        headers: { authorization: bearer('user-123') },
      });
      assert.equal(response.statusCode, 204);
      assertOneCall(calls, prismaStub, type, attributedOpts);
    } finally {
      restore();
    }
  });

  test(`a broken recorder on ${path} still returns 204`, async () => {
    const prismaStub = userPrisma();
    const { router, restore } = loadFunnelRouter({
      recorder: () => {
        throw new Error('analytics unavailable');
      },
      prisma: prismaStub,
    });
    try {
      const { response } = await post(router, path, {
        headers: { authorization: bearer('user-123') },
      });
      assert.equal(response.statusCode, 204);
    } finally {
      restore();
    }
  });
}
