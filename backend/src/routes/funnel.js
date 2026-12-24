const express = require('express');
const prisma = require('../lib/prisma');
const { recordFunnelEvent } = require('../lib/funnel');
const { optionalAuthMiddleware } = require('../middleware/auth');

const router = express.Router();
const CHECKOUT_PLANS = new Set(['basic', 'pro']);

// The site sends these beacons with navigator.sendBeacon (no-cors when there is no body),
// so helmet's default Cross-Origin-Resource-Policy: same-origin makes the browser log
// ERR_BLOCKED_BY_RESPONSE.NotSameOrigin. The event is already recorded; allow the response.
// Signed-in callers now use fetch with a Bearer header (CORS mode), which is governed by
// the CORS headers set in src/index.js, not by CORP.
router.use((req, res, next) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});

// POST /api/funnel/checkout-click — public, asynchronous purchase-intent signal.
router.post('/checkout-click', (req, res) => {
  const plan = req.body?.plan;
  if (!CHECKOUT_PLANS.has(plan)) {
    return res.status(400).json({ error: 'Unsupported checkout plan' });
  }

  // Analytics must never affect a buyer's checkout path. recordFunnelEvent
  // already swallows async failures; this also guards against a synchronous one.
  try {
    recordFunnelEvent(prisma, 'checkout_click', { meta: { plan } });
  } catch (err) {
    // Intentionally ignored.
  }

  return res.status(204).end();
});

// POST /api/funnel/pricing-view — public, asynchronous pricing-page arrival signal.
router.post('/pricing-view', (req, res) => {
  // Do not read req.body here. This fixed event cannot become an arbitrary event writer.
  // Analytics must never affect a visitor's ability to view the pricing page.
  try {
    recordFunnelEvent(prisma, 'pricing_view');
  } catch (err) {
    // Intentionally ignored.
  }

  return res.status(204).end();
});

// POST /api/funnel/next-step-view — asynchronous dashboard next-step card view signal.
// optionalAuthMiddleware (src/middleware/auth.js:38) attributes the event to the signed-in
// user when a valid Bearer token rides along; anonymous or invalid tokens fall through as
// userId null. Do not read req.body here. This fixed event cannot become an arbitrary
// event writer. Analytics must never affect a visitor's request: always 204, never throw.
router.post('/next-step-view', optionalAuthMiddleware, (req, res) => {
  try {
    recordFunnelEvent(prisma, 'next_step_card_view', { userId: req.userId || null });
  } catch (err) {
    // Intentionally ignored.
  }

  return res.status(204).end();
});

// POST /api/funnel/next-step-click — asynchronous next-step card Pro CTA click signal.
// Same attribution as next-step-view; the CTA itself stays fixed server-side.
// Do not read req.body here. Always 204, never throw.
router.post('/next-step-click', optionalAuthMiddleware, (req, res) => {
  try {
    recordFunnelEvent(prisma, 'next_step_card_click', {
      userId: req.userId || null,
      meta: { cta: 'pro_monthly' },
    });
  } catch (err) {
    // Intentionally ignored.
  }

  return res.status(204).end();
});

// POST /api/funnel/play-* — the playable home page: a run started, finished, sent to a friend,
// opened from a sent link, and the click through to the free Demo. Fixed names only; do not
// read req.body here. Always 204, never throw.
const PLAY_EVENTS = {
  start: 'play_start',
  finish: 'play_finish',
  send: 'play_send',
  open: 'play_open',
  demo: 'play_demo_click',
};
for (const [name, type] of Object.entries(PLAY_EVENTS)) {
  router.post(`/play-${name}`, optionalAuthMiddleware, (req, res) => {
    try {
      recordFunnelEvent(prisma, type, { userId: req.userId || null });
    } catch (err) {
      // Intentionally ignored.
    }

    return res.status(204).end();
  });
}

module.exports = router;
