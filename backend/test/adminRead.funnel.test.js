const test = require('node:test');
const assert = require('node:assert/strict');

const { buildAdminReadSummary } = require('../src/lib/adminRead');

const FUNNEL_TYPES = [
  'next_step_card_view', 'next_step_card_click', 'pricing_view', 'checkout_click',
  'play_start', 'play_finish', 'play_send', 'play_open', 'play_demo_click',
];

function mockPrisma() {
  const calls = [];
  const day = d => new Date(`2026-11-${d}T00:00:00Z`);
  const funnelRows = [
    { type: 'next_step_card_view', createdAt: day(10) },
    { type: 'next_step_card_view', createdAt: day(17) },
    { type: 'next_step_card_view', createdAt: day(17) },
    { type: 'next_step_card_click', createdAt: day(17) },
    { type: 'pricing_view', createdAt: day(17) },
    { type: 'checkout_click', createdAt: day(17) },
  ];
  return {
    calls,
    license: {
      findMany: async args => {
        calls.push(args);
        if (args.where.claimStatus) return [];
        return [{ user: { email: 'buyer@x.com' }, plan: 'lifetime', expiresAt: null, lemonsqueezyOrderId: 'whop_mem_abc', updatedAt: day(17), createdAt: day(16) }];
      },
    },
    funnelEvent: {
      findMany: async args => {
        calls.push(args);
        if (args.where.type && args.where.type.in) return funnelRows;
        return [];
      },
    },
    affiliateReferral: { findMany: async () => [] },
    user: { count: async () => 0 },
  };
}

test('funnel counts: rows bucketed by UTC day and totalled per type', async () => {
  const prisma = mockPrisma();
  const s = await buildAdminReadSummary(prisma, { now: new Date('2026-11-17T12:00:00Z'), days: 30 });
  assert.deepEqual(s.funnelByDay, {
    '2026-11-10': { next_step_card_view: 1 },
    '2026-11-17': { next_step_card_view: 2, next_step_card_click: 1, pricing_view: 1, checkout_click: 1 },
  });
  assert.deepEqual(s.funnelTotals, {
    next_step_card_view: 3,
    next_step_card_click: 1,
    pricing_view: 1,
    checkout_click: 1,
  });
});

test('funnel counts: asks only for the known funnel types since the window start', async () => {
  const prisma = mockPrisma();
  await buildAdminReadSummary(prisma, { now: new Date('2026-11-17T12:00:00Z'), days: 30 });
  const funnelCalls = prisma.calls.filter(a => a.where && a.where.type && a.where.type.in);
  assert.equal(funnelCalls.length, 1);
  assert.deepEqual(funnelCalls[0].where.type.in, FUNNEL_TYPES);
  assert.equal(funnelCalls[0].where.createdAt.gte.toISOString(), '2026-10-18T12:00:00.000Z');
});

test('summary: paid licences changed items carry createdAt', async () => {
  const prisma = mockPrisma();
  const s = await buildAdminReadSummary(prisma, { now: new Date('2026-11-17T12:00:00Z'), days: 30 });
  assert.equal(s.paidLicensesChanged.length, 1);
  assert.equal(s.paidLicensesChanged[0].createdAt.toISOString(), '2026-11-16T00:00:00.000Z');
  assert.equal(s.paidLicensesChanged[0].updatedAt.toISOString(), '2026-11-17T00:00:00.000Z');
});

test('funnel counts: read-only, never asks the database to write', async () => {
  const prisma = mockPrisma();
  await buildAdminReadSummary(prisma, {});
  for (const model of Object.values(prisma)) {
    if (model && typeof model === 'object' && !Array.isArray(model)) {
      for (const fn of ['create', 'update', 'upsert', 'delete', 'deleteMany', 'updateMany']) {
        assert.equal(model[fn], undefined);
      }
    }
  }
});
