(function () {
  if (window.AvalisaProof && window.AvalisaProof.version) return;

  const MAX_CANDLES = 50;
  // Candle period Avalisa Bot analyses on, same as the extension (AI_ANALYSIS_PERIOD_SEC).
  // PO answers with about 10 minutes of raw ticks whatever period is asked for: ~21 candles at 30s.
  const AI_PERIOD_SEC = 30;
  const AI_HISTORY_RETRY_MS = 10000;
  const AI_HISTORY_MAX_WAIT_MS = 7 * 60 * 1000;
  const BOT_STORAGE_KEY = 'avalisa.mobileProof.botState.v1';
  const AUTH_STORAGE_KEY = 'avalisa.webappBot.auth.v1';
  const DEVICE_STORAGE_KEY = 'avalisa.webappBot.deviceFingerprint.v1';
  const API_BASE = 'https://avalisa-backend.onrender.com';
  const API_TIMEOUT_MS = 15000;
  const REQUIRED_CANDLES_BY_INTENSITY = { low: 12, mid: 20, high: 30 };
  const TF_TO_SECONDS = { S30: 30, M1: 60, M3: 180, M5: 300 };
  const SECONDS_TO_TF = { 30: 'S30', 60: 'M1', 180: 'M3', 300: 'M5' };
  const TF_LABEL = { S30: '30s', M1: '1m', M3: '3m', M5: '5m' };
  // Expiry control: PO must be switched to the requested expiry before the amount is
  // set (setting the amount first can be wiped by PO's own expiry re-render).
  // Verified against the live m.po.trade mobile DOM (2026-08-15): the expiry field is
  // .block--expiration-inputs .value__val, and tapping it opens a modal holding the
  // .dops__timeframes-item grid (S3 S15 S30 M1 M3 M5) — the same markup desktop PO uses.
  const DURATION_VALUE_SELECTORS = [
    '.block--expiration-inputs .value__val',
    '.block--expiration-inputs .control__value',
    '[class*="expiration"] .value__val',
    '.value__val',
  ];
  const DURATION_CONTAINER_SELECTORS = [
    '.block--expiration-inputs',
    '[class*="expiration"]',
    '[class*="duration"]',
    '[class*="timeframe"]',
  ];
  const TIMEFRAME_ITEM_SELECTOR = '.dops__timeframes-item';
  // While the picker is open its own option list also parses as a duration. Reading the
  // current expiry from inside it would "confirm" whatever option is listed first.
  const PICKER_CONTAINER_SELECTOR = '[class*="drop-down"], [class*="modal"], [class*="dops"], [role="dialog"], [role="listbox"]';
  const DURATION_NODE_SELECTOR = 'li, a, button, span, div, p, input, [role="option"], [role="button"]';
  const EXPIRY_OPEN_POLL_MS = 120;
  const EXPIRY_OPEN_TRIES = 20;
  const EXPIRY_APPLY_TRIES = 12;
  // Result timing: never call a loss before the trade could physically have settled.
  const RESULT_POLL_MS = 1000;
  const RESULT_GRACE_SECONDS = 20;
  const MAX_UNKNOWN_RESULTS = 3;
  const AI_THRESHOLDS = {
    low: { minConfidence: 35, regimeSlopeThreshold: 0.4, volLowThreshold: 0.0004, volHighThreshold: 0.0030, rsiLow: 35, rsiHigh: 65, bbK: 1.5, rulesRequiredRanging: 1, pullbackRsiLow: 40, pullbackRsiHigh: 60, pullbackBbK: 0.7, rulesRequiredTrending: 2, skipOTC: false, requireCandleConfirm: false },
    mid: { minConfidence: 68, regimeSlopeThreshold: 0.3, volLowThreshold: 0.0005, volHighThreshold: 0.0025, rsiLow: 30, rsiHigh: 70, bbK: 2.0, rulesRequiredRanging: 2, pullbackRsiLow: 40, pullbackRsiHigh: 60, pullbackBbK: 0.6, rulesRequiredTrending: 3, skipOTC: false, requireCandleConfirm: true },
    high: { minConfidence: 95, regimeSlopeThreshold: 0.25, volLowThreshold: 0.0006, volHighThreshold: 0.0020, rsiLow: 25, rsiHigh: 75, bbK: 2.5, rulesRequiredRanging: 4, pullbackRsiLow: 42, pullbackRsiHigh: 58, pullbackBbK: 0.5, rulesRequiredTrending: 4, skipOTC: true, requireCandleConfirm: true },
  };
  const defaultSettings = {
    strategy: 'martingale',
    timeframe: 'S30',
    direction: 'alternating',
    startAmount: 1,
    martingaleMultiplier: 2,
    martingaleSteps: 'infinite',
    delaySeconds: 6,
    intensity: 'low',
    aiPairMode: 'current',
    payoutMinPercent: 90,
    payoutAction: 'switch',
    maxProofTrades: 0,
    maxProofAmount: 64,
    mobileAmountFallback: 'stop',
  };
  const state = {
    version: '1.6.4-real-button',
    jwt: null,
    userId: null,
    userEmail: null,
    authStatus: 'logged_out',
    licenseInfo: null,
    licenseAllowed: false,
    licensePlan: 'free',
    licenseReason: null,
    tradesRemaining: null,
    tradesLimit: null,
    aiTradesUsed: null,
    aiTradesAllowance: null,
    deviceFingerprint: null,
    pageState: 'loading',
    demoMode: 'unknown',
    activePair: '-',
    activePeriod: null,
    candleBuffer: {},
    duration: '-',
    confirmedExpirySeconds: null,
    lastExpiryStatus: null,
    aiSuggestedTimeframe: null,
    unknownResultStreak: 0,
    balance: '-',
    payout: '-',
    hasAmountInput: false,
    hasCallButton: false,
    hasPutButton: false,
    layoutHealth: 'waiting for PO mobile page',
    wsSeen: false,
    historySeen: false,
    tickSeen: false,
    pairScanEnabled: false,
    botRunning: false,
    botMode: 'stopped',
    martingaleStep: 0,
    nextAmount: 1,
    botTradesRemaining: 0,
    botBaselineBalance: null,
    botBalanceBeforeTrade: null,
    botPendingDirection: null,
    botPendingAmount: null,
    botTradeStartTs: null,
    botInTrade: false,
    tradeLock: false,
    tradesCount: 0,
    runTotals: null, // finished trades of this session, for the panel summary only
    settings: { ...defaultSettings },
    lastDirection: null,
    lastSignal: null,
    lastResult: '-',
    lastPlacedAmount: 1,
    lastAmountDebug: 'amount: idle',
    lastOrderDebug: 'order template: none',
    aiSkipStreak: 0,
    lastTradeStatus: 'Read-only until account mode is confirmed.',
    lastBotError: null,
    guidance: 'Log in to PO, confirm Demo or Real account mode, then tap Scan.',
  };
  let botTimer = null;
  let interimTimer = null;
  // Every Start, Stop and safe-stop opens a new generation. A trade cycle remembers the
  // generation it began in and gives up as soon as a newer one exists, so a cycle that was
  // part-way through when Stop was tapped can never place an order, even when Start follows
  // at once and botRunning is true again.
  let botGeneration = 0;
  let marketWs = null;              // PO socket that last delivered prices
  let historyAskedKey = null;
  let historyAskedAt = 0;
  let aiLoadingSince = null;
  const historySeededAt = {};       // buffer key -> when PO's history last filled it
  const candleSeenAt = {};          // buffer key -> when a price last reached it
  let latestTradeWs = null;
  let latestTradeSend = null;

  function persistBotState(phase = 'idle') {
    try {
      window.localStorage.setItem(BOT_STORAGE_KEY, JSON.stringify({
        savedAt: Date.now(),
        phase,
        botRunning: state.botRunning,
        botInTrade: state.botInTrade,
        botMode: state.botMode,
        martingaleStep: state.martingaleStep,
        nextAmount: state.nextAmount,
        botTradesRemaining: state.botTradesRemaining,
        tradesCount: state.tradesCount,
        runTotals: state.runTotals,
        lastDirection: state.lastDirection,
        settings: state.settings,
      }));
    } catch (_) {}
  }

  function clearBotState() {
    try { window.localStorage.removeItem(BOT_STORAGE_KEY); } catch (_) {}
  }

  function restoreBotState() {
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem(BOT_STORAGE_KEY) || 'null'); } catch (_) { return false; }
    if (!saved || Date.now() - Number(saved.savedAt || 0) > 10 * 60 * 1000) {
      clearBotState();
      return false;
    }
    state.settings = { ...state.settings, ...(saved.settings || {}) };
    state.martingaleStep = Math.max(0, Number(saved.martingaleStep) || 0);
    state.nextAmount = Math.max(1, Number(saved.nextAmount) || state.settings.startAmount || 1);
    state.botTradesRemaining = Math.max(0, Number(saved.botTradesRemaining) || 0);
    state.tradesCount = Math.max(0, Number(saved.tradesCount) || 0);
    state.runTotals = saved.runTotals || null;
    state.lastDirection = saved.lastDirection || null;
    state.botMode = saved.botMode || 'demo-martingale';
    if (saved.botRunning && !saved.botInTrade && state.botTradesRemaining >= 0) {
      state.botRunning = true;
      state.botInTrade = false;
      state.tradeLock = false;
      state.lastTradeStatus = `restored bot loop: next $${state.nextAmount}`;
      return true;
    }
    clearBotState();
    return false;
  }

  function getDeviceFingerprint() {
    if (state.deviceFingerprint) return state.deviceFingerprint;
    let saved = '';
    try { saved = window.localStorage.getItem(DEVICE_STORAGE_KEY) || ''; } catch (_) {}
    if (!saved) {
      const randomPart = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      saved = `webapp-${randomPart}`;
      try { window.localStorage.setItem(DEVICE_STORAGE_KEY, saved); } catch (_) {}
    }
    state.deviceFingerprint = saved;
    return saved;
  }

  function persistAuth() {
    try {
      window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
        jwt: state.jwt,
        userId: state.userId,
        userEmail: state.userEmail,
        savedAt: Date.now(),
      }));
    } catch (_) {}
  }

  function clearAuth() {
    state.jwt = null;
    state.userId = null;
    state.userEmail = null;
    state.authStatus = 'logged_out';
    state.licenseInfo = null;
    state.licenseAllowed = false;
    state.licensePlan = 'free';
    state.licenseReason = null;
    state.tradesRemaining = null;
    state.tradesLimit = null;
    state.aiTradesUsed = null;
    state.aiTradesAllowance = null;
    try { window.localStorage.removeItem(AUTH_STORAGE_KEY); } catch (_) {}
  }

  function restoreAuth() {
    let saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(AUTH_STORAGE_KEY) || 'null'); } catch (_) {}
    if (!saved?.jwt) return false;
    state.jwt = saved.jwt;
    state.userId = saved.userId || null;
    state.userEmail = saved.userEmail || null;
    state.authStatus = 'restoring';
    return true;
  }

  async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const tid = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      window.clearTimeout(tid);
    }
  }

  async function apiRequest(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (state.jwt) headers.Authorization = `Bearer ${state.jwt}`;
    const response = await fetchWithTimeout(`${API_BASE}${path}`, { ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function applyLicenseInfo(license) {
    state.licenseInfo = license || null;
    state.licenseAllowed = !!license?.allowed;
    state.licensePlan = license?.plan || 'free';
    state.licenseReason = license?.reason || null;
    state.tradesRemaining = license?.tradesRemaining ?? null;
    state.tradesLimit = license?.tradesLimit ?? null;
    state.aiTradesUsed = license?.aiTradesUsed ?? null;
    state.aiTradesAllowance = license?.aiTradesAllowance ?? null;
    if (state.jwt && state.authStatus !== 'error') state.authStatus = 'logged_in';
    if (!state.jwt && state.authStatus !== 'error') state.authStatus = 'free_tier';
    return license;
  }

  async function checkLicense() {
    state.authStatus = state.jwt ? 'checking_license' : 'checking_free_tier';
    post();
    try {
      const license = await apiRequest('/api/license/check', {
        method: 'POST',
        body: JSON.stringify({ deviceFingerprint: getDeviceFingerprint() }),
      });
      return applyLicenseInfo(license);
    } catch (error) {
      state.authStatus = 'error';
      state.licenseAllowed = false;
      state.licenseReason = error.message || 'License check failed';
      post();
      return { allowed: false, reason: state.licenseReason, _networkError: true };
    }
  }

  function aiAllowanceBlock(license) {
    if (state.settings.strategy !== 'ai') return null;
    if (license?.plan === 'free') return 'Avalisa Bot requires Basic or Pro.';
    if (state.demoMode === 'real' && Number.isFinite(license?.aiTradesAllowance)) {
      const used = Number(license.aiTradesUsed || 0);
      if (used >= Number(license.aiTradesAllowance)) return 'AI trade allowance exhausted.';
    }
    return null;
  }

  async function ensureTradeAccess() {
    const license = await checkLicense();
    if (!license.allowed) {
      state.lastTradeStatus = `blocked: ${license.reason || 'trade limit reached'}`;
      post();
      return false;
    }
    const aiBlock = aiAllowanceBlock(license);
    if (aiBlock) {
      state.lastTradeStatus = `blocked: ${aiBlock}`;
      post();
      return false;
    }
    return true;
  }

  async function incrementTradeUsage() {
    try {
      await apiRequest('/api/license/increment', {
        method: 'POST',
        body: JSON.stringify({ deviceFingerprint: getDeviceFingerprint() }),
      });
      await checkLicense();
    } catch (error) {
      state.lastTradeStatus = `trade counted locally; backend increment failed: ${error.message || error}`;
      post();
    }
  }

  async function logTradeResult({ direction, amount, result, balanceBefore, balanceAfter }) {
    if (!state.jwt) return;
    try {
      await apiRequest('/api/trades/log', {
        method: 'POST',
        body: JSON.stringify({
          pair: state.activePair || 'UNKNOWN',
          direction,
          amount,
          result,
          balanceBefore,
          balanceAfter,
          isDemo: state.demoMode !== 'real',
          strategy: state.settings.strategy || 'martingale',
          timeframe: state.duration || state.settings.timeframe || 'S30',
          signalSnapshot: state.settings.strategy === 'ai'
            ? { source: 'webapp-bot', lastSignal: state.lastSignal }
            : null,
        }),
      });
    } catch (error) {
      state.lastTradeStatus = `trade resolved; backend log failed: ${error.message || error}`;
      post();
    }
  }

  async function login(email, password) {
    if (!email || !password) {
      state.authStatus = 'error';
      state.lastTradeStatus = 'login failed: email and password are required';
      post();
      return statusPayload();
    }
    state.authStatus = 'logging_in';
    post();
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      state.jwt = data.token;
      state.userId = data.user?.id || null;
      state.userEmail = data.user?.email || email;
      state.authStatus = 'logged_in';
      persistAuth();
      await checkLicense();
      state.lastTradeStatus = `logged in as ${state.userEmail}`;
      post();
      return statusPayload();
    } catch (error) {
      clearAuth();
      state.authStatus = 'error';
      state.lastTradeStatus = `login failed: ${error.message || error}`;
      post();
      return statusPayload();
    }
  }

  // The website's phone panel never asks for a password on Pocket Option's page (iOS
  // offers the saved po.trade password there). The user signs in on the Avalisa site
  // instead, and that page hands back the same token /api/auth/login issues.
  async function adoptSession(token, user) {
    if (!token || typeof token !== 'string') return statusPayload();
    state.jwt = token;
    state.userId = user?.id || null;
    state.userEmail = user?.email || null;
    state.authStatus = 'logged_in';
    persistAuth();
    await checkLicense();
    if (state.authStatus !== 'error') state.lastTradeStatus = `logged in as ${state.userEmail || 'Avalisa account'}`;
    post();
    return statusPayload();
  }

  async function logout() {
    clearAuth();
    await checkLicense();
    state.lastTradeStatus = 'logged out; using free tier if available';
    post();
    return statusPayload();
  }

  function statusPayload() {
    return {
      pageState: state.pageState,
      authStatus: state.authStatus,
      userId: state.userId,
      userEmail: state.userEmail,
      licenseAllowed: state.licenseAllowed,
      licensePlan: state.licensePlan,
      licenseReason: state.licenseReason,
      tradesRemaining: state.tradesRemaining,
      tradesLimit: state.tradesLimit,
      aiTradesUsed: state.aiTradesUsed,
      aiTradesAllowance: state.aiTradesAllowance,
      demoMode: state.demoMode,
      activePair: state.activePair || '-',
      duration: state.duration || '-',
      balance: state.balance || '-',
      payout: state.payout || '-',
      candleCount: getBufferedCandles().length,
      hasAmountInput: state.hasAmountInput,
      hasCallButton: state.hasCallButton,
      hasPutButton: state.hasPutButton,
      layoutHealth: state.layoutHealth,
      pairScanEnabled: state.pairScanEnabled,
      botRunning: state.botRunning,
      botInTrade: state.botInTrade,
      tradeLock: state.tradeLock,
      botMode: state.botMode,
      martingaleStep: state.martingaleStep,
      nextAmount: state.nextAmount,
      botTradesRemaining: state.botTradesRemaining,
      tradesCount: state.tradesCount,
      runTotals: state.runTotals,
      settings: state.settings,
      lastSignal: state.lastSignal,
      lastResult: state.lastResult,
      lastTradeStatus: state.lastTradeStatus,
      lastBotError: state.lastBotError,
      lastAmountDebug: state.lastAmountDebug,
      lastOrderDebug: state.lastOrderDebug,
      webappReadiness: assessWebappReadiness(),
      guidance: state.guidance,
    };
  }

  function snapshot() {
    return JSON.stringify(statusPayload());
  }

  function post() {
    try {
      window.webkit?.messageHandlers?.avalisaProof?.postMessage(snapshot());
    } catch (_) {}
    try { updateHud(); } catch (_) {}
  }

  function text(el) {
    return (el && el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[char]);
  }

  function visible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }

  // PO shows "Bitcoin OTC" but its price feed calls it "BTCUSD_otc", so the label rule below only
  // works for currency pairs. Same answer as the extension (poDom.js): PO's favourites carry the
  // id. The phone page may show no favourites, so the feed is the second source: once the label
  // has been on screen a moment, the only asset still ticking is the one on the chart.
  const LABEL_SETTLE_MS = 3000;
  const assetIdByLabel = new Map();
  const assetTickAt = {};
  let assetIdsReadAt = 0;
  let shownLabel = '';
  let shownLabelSince = 0;

  function plainAssetName(name) {
    return String(name).replace(/\s+OTC$/i, '_otc').replace(/\//g, '').trim();
  }

  function isCurrencyId(id) {
    return /^[A-Z]{6}(_otc)?$/.test(id);
  }

  function assetIdFromFavorites(label) {
    const key = String(label).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!assetIdByLabel.has(key) && Date.now() - assetIdsReadAt > 2000) {
      assetIdsReadAt = Date.now();
      document.querySelectorAll('[class*="favorit"] [data-id], [class*="favorit"][data-id]').forEach(node => {
        const id = String(node.getAttribute('data-id') || '').trim();
        const shown = text(node.querySelector('[class*="label"], [class*="name"]')).replace(/\s+/g, ' ').trim().toLowerCase();
        if (/[a-z]/i.test(id) && shown) assetIdByLabel.set(shown, id);
      });
    }
    return assetIdByLabel.get(key) || null;
  }

  // For the chart's own label only.
  function chartAssetId(label) {
    const now = Date.now();
    if (label !== shownLabel) { shownLabel = label; shownLabelSince = now; }
    const name = normalizeAssetName(label);
    if (isCurrencyId(name)) return name;
    const settledAt = shownLabelSince + LABEL_SETTLE_MS;
    const ticking = Object.keys(assetTickAt).filter(id => assetTickAt[id] > settledAt && now - assetTickAt[id] < 10000);
    return ticking.length === 1 ? ticking[0] : name;
  }

  function normalizeAssetName(name) {
    if (!name) return name;
    const known = assetIdFromFavorites(name);
    if (known) return known;
    return plainAssetName(name);
  }

  function hasTradingMarkers() {
    const body = text(document.body);
    return /\b[A-Z]{3}\/[A-Z]{3}(?:\s+OTC)?\b/.test(body) ||
      /\bAmount\s+\d+(?:[.,]\d{1,2})?\b/i.test(body) ||
      /\bPayout\b/i.test(body) ||
      /\bTRADING\b/i.test(body);
  }

  function enforceMobileViewport() {
    try {
      let viewport = document.querySelector('meta[name="viewport"]');
      if (!viewport) {
        viewport = document.createElement('meta');
        viewport.name = 'viewport';
        document.head?.appendChild(viewport);
      }
      // maximum-scale stops iOS Safari's auto-zoom when the bot fills PO's amount box
      // (seen on a real iPhone: every trade zoomed the page and pushed Stop off-screen).
      // iOS still lets the user pinch-zoom; it ignores maximum-scale for that.
      viewport.content = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';
    } catch (_) {}
  }

  function inferPair() {
    const visiblePairSelectors = [
      '[class*="current-symbol"]',
      '[class*="symbol-current"]',
      '[class*="assets"] [class*="current"]',
      '.current-symbol',
      '.asset-name',
    ];
    const selectors = state.pairScanEnabled
      ? visiblePairSelectors.concat(['[class*="pair"]'])
      : visiblePairSelectors;
    for (const selector of selectors) {
      const value = text(document.querySelector(selector));
      if (/^[A-Z]{3}\/?[A-Z]{3}|OTC|USD|BTC|ETH|JPY|EUR/i.test(value)) return chartAssetId(value);
    }
    const bodyText = text(document.body).match(/\b[A-Z]{3}\/[A-Z]{3}(?:\s+OTC)?\b/);
    return bodyText ? normalizeAssetName(bodyText[0]) : state.activePair;
  }

  function sleep(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
  }

  // Reads any expiry string PO may render: 00:03:00, 3:00, "3 min", "30 sec", M3, 30s.
  // The old parser only understood HH:MM:SS, so a "1m" reading silently fell back to
  // the panel timeframe and the bot resolved trades that were still open.
  function parseDurationToSeconds(value) {
    const raw = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    if (!raw) return null;
    const hms = raw.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    if (hms) return (Number(hms[1]) * 3600) + (Number(hms[2]) * 60) + Number(hms[3]);
    const mmss = raw.match(/(?:^|\s)(\d{1,2}):(\d{2})(?:$|\s)/);
    if (mmss) return (Number(mmss[1]) * 60) + Number(mmss[2]);
    const tf = raw.toUpperCase().match(/\b(S30|M1|M3|M5)\b/);
    if (tf) return TF_TO_SECONDS[tf[1]] || null;
    const unit = raw.match(/(\d{1,3})\s*(seconds|second|secs|sec|s|minutes|minute|mins|min|m|hours|hour|hrs|hr|h)\b/i);
    if (unit) {
      const n = Number(unit[1]);
      const u = unit[2].toLowerCase();
      if (u.charAt(0) === 's') return n;
      if (u.charAt(0) === 'm') return n * 60;
      return n * 3600;
    }
    return null;
  }

  function formatDurationClock(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hh = String(Math.floor(total / 3600)).padStart(2, '0');
    const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function readDurationValue(el) {
    if (!el) return '';
    if (el.matches && el.matches('input')) return String(el.value || '');
    return text(el);
  }

  // The expiry control lives in the trade panel (lower part of the screen). The chart
  // period control also renders strings like "1m", so anything found above that line
  // is ignored on purpose — switching the chart period instead of the expiry would be
  // worse than not switching at all.
  function inTradePanel(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top > window.innerHeight * 0.35;
  }

  // Returns the element that actually HOLDS the expiry value, never its container:
  // PO ignores a click on the wrapper, and the wrapper is not what reads back either.
  function insidePicker(el) {
    return !!(el && el.closest && el.closest(PICKER_CONTAINER_SELECTOR));
  }

  function nodeDepth(el) {
    let depth = 0;
    for (let n = el; n; n = n.parentElement) depth += 1;
    return depth;
  }

  // Shortest label wins (a wrapper carries every option's text); on a tie the DEEPEST
  // node wins, because .value__val is what PO re-renders and what responds to a tap.
  function innermostDurationNode(scope, exclude) {
    return Array.from(scope.querySelectorAll('input, span, div, a, button, p'))
      .filter(el => el !== exclude && visible(el) && !insidePicker(el) && parseDurationToSeconds(readDurationValue(el)) != null)
      .sort((a, b) => {
        const byLabel = readDurationValue(a).length - readDurationValue(b).length;
        return byLabel !== 0 ? byLabel : nodeDepth(b) - nodeDepth(a);
      })[0] || null;
  }

  function findDurationElement() {
    for (const selector of DURATION_VALUE_SELECTORS) {
      const el = Array.from(document.querySelectorAll(selector))
        .find(node => visible(node) && !insidePicker(node) && parseDurationToSeconds(readDurationValue(node)) != null);
      if (el) return el;
    }
    for (const selector of DURATION_CONTAINER_SELECTORS) {
      for (const container of Array.from(document.querySelectorAll(selector))) {
        if (!visible(container) || insidePicker(container)) continue;
        const inner = innermostDurationNode(container, null);
        if (inner) return inner;
        if (parseDurationToSeconds(readDurationValue(container)) != null) return container;
      }
    }
    const labels = Array.from(document.querySelectorAll('span, div, label, p'))
      .filter(el => visible(el) && /^time$/i.test(text(el)) && inTradePanel(el));
    for (const label of labels) {
      const near = innermostDurationNode(label.parentElement || label, label);
      if (near) return near;
    }
    return Array.from(document.querySelectorAll('input, span, div, a, button'))
      .filter(el => visible(el) && !insidePicker(el) && inTradePanel(el) && el.children.length <= 1)
      .find(el => parseDurationToSeconds(readDurationValue(el)) != null) || null;
  }

  function inferDuration() {
    const el = findDurationElement();
    const parsed = parseDurationToSeconds(readDurationValue(el));
    if (parsed != null) return formatDurationClock(parsed);
    const bodyMatch = text(document.body).match(/\bTime\s+(\d{1,2}:\d{2}:\d{2})\b/i);
    if (bodyMatch) return bodyMatch[1];
    return state.duration;
  }

  function currentExpirySeconds() {
    const el = findDurationElement();
    const parsed = parseDurationToSeconds(readDurationValue(el));
    if (parsed != null) return parsed;
    return parseDurationToSeconds(state.duration);
  }

  // Maps expiry-seconds → the element to click. Prefers the element with the SHORTEST
  // label, so a list wrapper ("30 sec 1 min 3 min 5 min") never shadows the real option.
  function durationNodeCandidates(trigger) {
    return Array.from(document.querySelectorAll(DURATION_NODE_SELECTOR)).filter(el => {
      if (el === trigger || !visible(el)) return false;
      if (el.contains(trigger) || trigger.contains(el)) return false;
      const seconds = parseDurationToSeconds(readDurationValue(el));
      return seconds != null && seconds > 0;
    });
  }

  // EVERY duration-looking node on screen before the picker opens is furniture — the
  // chart period control renders "1m" in more than one node, and clicking any of them
  // changes the chart, not the expiry.
  function visibleDurationNodes(trigger) {
    return new Set(durationNodeCandidates(trigger));
  }

  function timeframeGridOptions() {
    const best = new Map();
    for (const el of Array.from(document.querySelectorAll(TIMEFRAME_ITEM_SELECTOR))) {
      if (!visible(el)) continue;
      const seconds = parseDurationToSeconds(text(el));
      if (seconds != null && seconds > 0 && !best.has(seconds)) best.set(seconds, el);
    }
    return best;
  }

  function durationOptionCandidates(trigger, exclude) {
    const best = new Map();
    for (const el of durationNodeCandidates(trigger)) {
      if (exclude && exclude.has(el)) continue;
      const label = readDurationValue(el);
      const seconds = parseDurationToSeconds(label);
      const current = best.get(seconds);
      if (!current || label.length < readDurationValue(current).length) best.set(seconds, el);
    }
    return best;
  }

  // Sets PO's expiry to `tf` and CONFIRMS it by reading the control back.
  // Returns { ok, seconds, reason } — callers must not trade when ok is false.
  async function applyTimeframe(tf) {
    const label = TF_LABEL[tf] || tf;
    const target = TF_TO_SECONDS[tf];
    if (!target) return { ok: false, seconds: null, label, reason: `unknown timeframe ${tf}` };

    if (currentExpirySeconds() === target) {
      return { ok: true, seconds: target, label, reason: 'already set' };
    }

    const trigger = findDurationElement();
    if (!trigger) {
      return { ok: false, seconds: null, label, reason: 'expiry control not found on page' };
    }

    // Anything already on screen before the picker opens is page furniture, not an
    // option — the chart's own period label ("1m") lives there and clicking it would
    // change the chart instead of the expiry.
    const preExisting = visibleDurationNodes(trigger);
    const buttonAncestor = trigger.closest('a, button, [role="button"]');
    const clickTargets = buttonAncestor && buttonAncestor !== trigger ? [trigger, buttonAncestor] : [trigger];

    let options = new Map();
    let clickable = trigger;
    for (const candidate of clickTargets) {
      clickable = candidate;
      try { candidate.click(); } catch (_) {}
      for (let i = 0; i < EXPIRY_OPEN_TRIES; i += 1) {
        await sleep(EXPIRY_OPEN_POLL_MS);
        const grid = timeframeGridOptions();
        const fresh = grid.size ? grid : durationOptionCandidates(trigger, preExisting);
        if (fresh.size > options.size) options = fresh;
        if (options.size >= 2) break;
      }
      if (options.size >= 2) break;
    }
    if (!options.size) {
      durationOptionCandidates(trigger).forEach((el, seconds) => {
        if (inTradePanel(el)) options.set(seconds, el);
      });
    }

    const option = options.get(target);
    if (!option) {
      const found = Array.from(options.keys()).sort((a, b) => a - b).join('/');
      await closeDurationPicker(trigger);
      return { ok: false, seconds: null, label, reason: found ? `${label} not offered (saw ${found}s)` : 'expiry list did not open' };
    }

    try { option.click(); } catch (_) {}
    for (let i = 0; i < EXPIRY_APPLY_TRIES; i += 1) {
      await sleep(EXPIRY_OPEN_POLL_MS);
      if (currentExpirySeconds() === target) {
        closePOPopovers();
        await closeDurationPicker(trigger);
        state.duration = formatDurationClock(target);
        // Re-read once the overlay is gone: this is the value the trade will use.
        const settled = currentExpirySeconds();
        if (settled !== target) {
          return { ok: false, seconds: null, label, reason: `expiry read back as ${formatDurationClock(settled || 0)} after closing the picker` };
        }
        return { ok: true, seconds: target, label, reason: 'applied' };
      }
    }

    const confirm = Array.from(document.querySelectorAll('button, [role="button"]'))
      .find(el => visible(el) && /^(ok|apply|confirm|done|save)$/i.test(text(el)));
    if (confirm) {
      try { confirm.click(); } catch (_) {}
      await sleep(500);
      if (currentExpirySeconds() === target) {
        state.duration = formatDurationClock(target);
        return { ok: true, seconds: target, label, reason: 'applied via confirm' };
      }
    }
    return { ok: false, seconds: null, label, reason: `expiry stayed at ${formatDurationClock(currentExpirySeconds() || 0)}` };
  }

  // PO leaves the expiry modal open after a selection; it overlays the panel, so close
  // it before the amount is typed and the trade buttons are clicked.
  async function closeDurationPicker(trigger) {
    for (let i = 0; i < 4; i += 1) {
      if (!timeframeGridOptions().size) return true;
      try { (i % 2 === 0 ? trigger : document.body).click(); } catch (_) {}
      try {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      } catch (_) {}
      await sleep(250);
    }
    return !timeframeGridOptions().size;
  }

  function requestedTradeTimeframe() {
    if (state.settings.strategy === 'ai') {
      const suggested = state.aiSuggestedTimeframe;
      if (suggested && TF_TO_SECONDS[suggested]) return suggested;
    }
    return TF_TO_SECONDS[state.settings.timeframe] ? state.settings.timeframe : 'S30';
  }

  function canTradeCurrentAccount() {
    return state.demoMode === 'confirmed' || state.demoMode === 'real';
  }

  function runtimeHostKind() {
    try {
      if (window.webkit?.messageHandlers?.avalisaProof) return 'wkwebview-proof-shell';
    } catch (_) {}
    return 'browser';
  }

  function assessWebappReadiness() {
    const blockers = [];
    const hostKind = runtimeHostKind();
    const currentLayoutHealth = state.layoutHealth || 'not scanned';
    const poSessionObserved = /(^|\.)po\.trade$/i.test(location.hostname) || /pocketoption/i.test(location.hostname);
    const websocketObserved = !!(state.wsSeen || state.historySeen || state.tickSeen);
    const layoutReady = currentLayoutHealth === 'mobile layout ready';
    const accountReady = canTradeCurrentAccount();

    if (hostKind === 'wkwebview-proof-shell') {
      blockers.push('running in old WKWebView proof shell; final target is responsive HTML5 webapp/wrapper');
    }
    if (!poSessionObserved) blockers.push('Pocket Option mobile host not observed');
    if (!accountReady) blockers.push(`account mode not confirmed (${state.demoMode})`);
    if (!layoutReady) blockers.push(currentLayoutHealth);
    if (!websocketObserved) blockers.push('PO WebSocket/tick stream not observed yet');
    if (state.authStatus === 'error') blockers.push(state.licenseReason || 'Avalisa backend/license check failed');

    return {
      target: 'responsive-html5-webapp-bot',
      hostKind,
      poSessionObserved,
      websocketObserved,
      accountReady,
      layoutReady,
      tradeControlsReady: !!(state.hasAmountInput && state.hasCallButton && state.hasPutButton),
      readyForLivePhoneTradeProof: blockers.length === 0,
      blockers,
    };
  }

  function accountModeLabel() {
    if (state.demoMode === 'real') return 'real';
    if (state.demoMode === 'confirmed') return 'demo';
    return state.demoMode || 'unknown';
  }

  function botModeName() {
    const account = accountModeLabel();
    const strategy = state.settings.strategy === 'ai' ? 'ai' : 'martingale';
    return `${account}-${strategy}`;
  }

  // A money amount as PO prints it: "10", "0.50", "1234.5", "49,999.92", "1,234,567.89".
  // The thousands form comes first so "49,999.92" is not cut off at the comma.
  const MONEY_NUMBER_SRC = '\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';

  function moneyFromText(value) {
    const match = String(value || '').match(new RegExp(`\\$?\\s?(?:${MONEY_NUMBER_SRC})`));
    return match ? match[0] : '';
  }

  // Reads the account label PO shows in the VISIBLE header ("QT Demo" / "QT Real").
  // PO also keeps a hidden account menu in the DOM that lists "QT Real" before "QT Demo",
  // so the label must come from something the user can actually see.
  // If visible signals disagree, Real wins: a real account read as demo is the dangerous direction.
  function visibleAccountLabel() {
    const found = [];
    const labelRe = /^\s*QT\s+(Real|Demo)\b/i;
    document.querySelectorAll('.balance-info-block__label').forEach(el => {
      const match = text(el).match(labelRe);
      if (match && visible(el)) found.push(match[1].toLowerCase());
    });
    // Any other visible element whose own text is exactly "QT Demo" / "QT Real".
    if (document.body && typeof document.createTreeWalker === 'function') {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const match = String(node.nodeValue || '').match(/^\s*QT\s+(Real|Demo)\s*$/i);
        if (match && node.parentElement && visible(node.parentElement)) found.push(match[1].toLowerCase());
      }
    }
    if (found.includes('real')) return 'QT Real';
    if (found.includes('demo')) return 'QT Demo';
    return '';
  }

  function inferBalanceAndMode() {
    const bodyText = text(document.body);
    const visibleLabel = visibleAccountLabel();
    const demoSelectors = [
      '.js-balance-demo',
      '[class*="balance-demo"]',
      '[data-testid*="demo-balance" i]',
      '[aria-label*="demo balance" i]',
    ];
    // The try-demo header block is only trusted as a demo balance when its label says Demo.
    const demoOnlySelectors = /\bQT\s+Demo\b/i.test(visibleLabel)
      ? ['.js-try-demo-balance', '[class*="balance-info-block"]']
      : [];
    const realSelectors = [
      '.js-balance-real',
      '.js-balance-real-USD',
      '[class*="balance-real"]',
      '[data-testid*="real-balance" i]',
      '[aria-label*="real balance" i]',
    ];
    const baseDemoEl = demoSelectors.map(s => document.querySelector(s)).find(visible);
    const headerDemoEl = baseDemoEl ? null : demoOnlySelectors
      .map(s => document.querySelector(s)).find(visible);
    const demoEl = baseDemoEl || headerDemoEl;
    const demoElText = baseDemoEl ? text(baseDemoEl) : moneyFromText(text(headerDemoEl));
    const realEl = realSelectors.map(s => document.querySelector(s)).find(visible);
    const accountModeText = visibleLabel || bodyText.match(/\bQT\s+(?:Real|Demo)\b/i)?.[0] || '';

    const pathSaysDemo = /\bdemo\b/i.test(location.pathname);
    const pathSaysReal = /\/cabinet\/quick-high-low\b/i.test(location.pathname) && !pathSaysDemo;
    const labelSaysReal = /\bQT\s+Real\b/i.test(accountModeText);
    const labelSaysDemo = /\bQT\s+Demo\b|\bPractice\b/i.test(accountModeText);
    const realDetected = pathSaysReal || labelSaysReal || (!pathSaysDemo && !labelSaysDemo && !!realEl);
    const demoConfirmed = !realDetected && (pathSaysDemo || labelSaysDemo || !!demoEl);

    // PO may keep demo-balance DOM populated while a real account is active.
    // Pick the balance from the active mode first so real sessions never read
    // stale demo balance and resolve every real trade as unchanged/tie.
    let balanceText = realDetected
      ? (text(realEl) || activeAccountBalanceText(bodyText, 'real') || demoElText)
      : (demoElText || activeAccountBalanceText(bodyText, demoConfirmed ? 'demo' : '') || text(realEl));
    if (!balanceText) {
      const match = bodyText.match(new RegExp(`\\$\\s?(?:${MONEY_NUMBER_SRC})`));
      balanceText = match ? match[0] : '-';
    }

    state.demoMode = realDetected ? 'real' : (demoConfirmed ? 'confirmed' : 'unknown');
    state.balance = balanceText || '-';

    // Mobile PO: account selector shows e.g. "QT Real USD 0" or "QT Demo USD 10000"
    // Fall back to reading that text when CSS-class approach leaves mode unknown.
    if (state.demoMode === 'unknown') {
      const acctSelectors = [
        '[class*="account-type"]', '[class*="account_type"]',
        '[class*="account-selector"]', '[class*="accountSelector"]',
        '[class*="balance-type"]', '[class*="balance_type"]',
        '[class*="header"] [class*="account"]',
      ];
      const acctText = acctSelectors.reduce((found, s) => found || text(document.querySelector(s)), '')
        || text(document.body).match(/QT\s+(?:Real|Demo)[^)]{0,30}/i)?.[0]
        || '';
      if (/\bReal\b/i.test(acctText)) state.demoMode = 'real';
      else if (/\bDemo\b|Practice/i.test(acctText)) state.demoMode = 'confirmed';
    }

    if (state.demoMode === 'real') {
      state.guidance = state.pairScanEnabled
        ? 'Real account confirmed. Auto pair scan is on; Start Bot can place real-money trades.'
        : 'Real account confirmed. Single visible pair mode is on; Start Bot can place real-money trades.';
    } else if (state.demoMode === 'confirmed') {
      state.guidance = state.pairScanEnabled
        ? 'Demo confirmed. Auto pair scan is on; Start Bot can place demo trades.'
        : 'Demo confirmed. Single visible pair mode is on; Start Bot can place demo trades.';
    } else {
      state.guidance = state.pageState === 'login'
        ? 'Log in to PO, confirm Demo or Real account mode, then tap Scan.'
        : 'Account mode is not confirmed yet. Open the PO account selector and choose Demo or Real.';
    }
  }

  function activeAccountBalanceText(bodyText, mode) {
    // PO's hidden account menu lists every account, so prefer the entry for the detected mode.
    const labels = mode === 'real' ? 'Real' : (mode === 'demo' ? 'Demo|Practice' : 'Real|Demo|Practice');
    const read = pattern => String(bodyText || '').match(
      new RegExp(`\\bQT\\s+(?:${pattern})\\s+[A-Z]{3}\\s+(${MONEY_NUMBER_SRC})`, 'i'));
    const match = read(labels) || read('Real|Demo|Practice');
    return match ? match[1] : '';
  }

  function inferPayout() {
    const candidates = Array.from(document.querySelectorAll('[class*="profit"], [class*="payout"], [class*="percent"], [class*="income"]'));
    for (const el of candidates) {
      const value = text(el);
      const match = value.match(/\+?\s*\d{1,3}\s*%/);
      if (match) return match[0];
    }
    const bodyMatch = text(document.body).match(/\+?\s*\d{1,3}\s*%/);
    return bodyMatch ? bodyMatch[0] : state.payout;
  }

  function parsePayoutPercent(value) {
    const match = String(value || '').match(/\+?\s*(\d{1,3})\s*%/);
    if (!match) return null;
    const percent = parseInt(match[1], 10);
    return percent >= 0 && percent <= 200 ? percent : null;
  }

  function getFavoritePairs() {
    const addFavorite = (node, favorites, seenNames) => {
      const rowText = text(node);
      const textPair = rowText.match(/\b[A-Z]{3}\/[A-Z]{3}(?:\s+OTC)?\b/)?.[0] ||
        rowText.match(/\b(?:Bitcoin|Ethereum|Litecoin|Cardano)\s+OTC\b/i)?.[0] ||
        '';
      const name = text(node.querySelector('.assets-favorites-list__label, .asset__name, .pair-name, [class*="label"], [class*="name"]')) ||
        String(node.getAttribute('data-asset') || '').trim() ||
        textPair;
      const payout = parsePayoutPercent(rowText);
      const key = normalizeAssetName(name);
      if (name && payout !== null && !seenNames.has(key)) {
        seenNames.add(key);
        favorites.push({ name, payout, el: node });
      }
    };
    const selectors = [
      '.assets-favorites-list__item',
      '.favorite-list__item',
      '.pair-favorites__item',
      '.assets-block .favorites-list__item',
      '[class*="favorit"] [class*="item"]',
    ];
    const seen = new Set();
    const seenNames = new Set();
    const favorites = [];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        addFavorite(node, favorites, seenNames);
      }
      if (favorites.length > 0) break;
    }
    if (favorites.length === 0) {
      Array.from(document.querySelectorAll('div, button, a, [role="button"], [role="listitem"]')).forEach(node => {
        if (seen.has(node) || !visible(node)) return;
        const rect = node.getBoundingClientRect();
        if (rect.height > 70 || rect.width < 90) return;
        const rowText = text(node);
        if (!/\+?\s*\d{1,3}\s*%/.test(rowText)) return;
        if (!(/\b[A-Z]{3}\/[A-Z]{3}(?:\s+OTC)?\b/.test(rowText) || /\b(?:Bitcoin|Ethereum|Litecoin|Cardano)\s+OTC\b/i.test(rowText))) return;
        seen.add(node);
        addFavorite(node, favorites, seenNames);
      });
    }
    return favorites;
  }

  function openPairSelectorForAutoSwitch() {
    const pair = normalizeAssetName(inferPair() || '');
    const hasPair = !!pair && pair !== '-' && pair !== 'UNKNOWN';
    const selectors = [
      '[class*="current-symbol"]',
      '[class*="symbol-current"]',
      '[class*="assets"] [class*="current"]',
      '.current-symbol',
      '.asset-name',
      'button',
      'a',
      '[role="button"]',
      '[onclick]',
      'div',
    ];
    const candidates = [];
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach(el => candidates.push(el));
    }
    const opener = candidates.find(el => {
      if (!visible(el)) return false;
      const label = text(el);
      if (!label || label.length > 80) return false;
      const normalized = normalizeAssetName(label);
      const looksLikePair = /\b[A-Z]{3}\/[A-Z]{3}(?:\s+OTC)?\b/.test(label) || /\b(?:Bitcoin|Ethereum|Litecoin|Cardano)\s+OTC\b/i.test(label);
      if (!looksLikePair) return false;
      if (hasPair && normalized && normalized !== pair && !normalized.includes(pair) && !pair.includes(normalized)) return false;
      const rect = el.getBoundingClientRect();
      return rect.top < window.innerHeight * 0.45;
    });
    try {
      opener?.click();
      return !!opener;
    } catch (_) {
      return false;
    }
  }

  function checkPayoutBeforeBotTrade() {
    const action = ['off', 'stop', 'switch'].includes(state.settings.payoutAction)
      ? state.settings.payoutAction
      : 'switch';
    if (action === 'off') return { proceed: true };

    const minPct = Math.max(0, Number(state.settings.payoutMinPercent) || 0);
    const current = parsePayoutPercent(state.payout || inferPayout());
    if (current === null || current >= minPct) return { proceed: true };

    if (action === 'stop') {
      return { proceed: false, reason: `payout ${current}% below minimum ${minPct}%` };
    }

    const favorites = getFavoritePairs().sort((a, b) => b.payout - a.payout);
    const best = favorites[0];
    if (!best) {
      return { proceed: false, reason: `payout ${current}% below minimum ${minPct}%; no visible favorite available to auto-switch` };
    }
    if (best.payout < minPct) {
      return { proceed: false, reason: `payout ${current}% below minimum ${minPct}%; highest favorite ${best.payout}%` };
    }

    try {
      best.el.click();
      state.botPayoutSwitchOpenAttempted = false;
      state.lastTradeStatus = `switching to ${best.name} (${best.payout}%) before trade`;
      post();
      botTimer = window.setTimeout(scheduleRunBotTrade, 1800);
      return { proceed: false, deferred: true };
    } catch (_) {
      return { proceed: false, reason: `could not switch to ${best.name}` };
    }
  }

  function findAmountInput() {
    // PO's own amount block decides: with a box inside (desktop layout) use that box; without one
    // (phone layout) it is a keypad, and any other box on the page is not the amount. Signed-in
    // pages also carry deposit and chat boxes, and "$1" typed there looked like success.
    const block = Array.from(document.querySelectorAll('.block--bet-amount')).find(visible);
    if (block) {
      const own = block.querySelector('input');
      return own && visible(own) ? own : null;
    }
    const visibleSelectors = [
      '.block--bet-amount .value__val input',
      '.value__val input',
      'input[data-testid*="amount" i]',
      'input[name*="amount" i]',
      '[class*="amount"] input',
      '[class*="bet"] input',
      '[class*="trade"] input',
      '[class*="invest"] input',
    ];
    for (const selector of visibleSelectors) {
      const input = document.querySelector(selector);
      if (input && visible(input)) return input;
    }
    // Mobile SPA may render the input inside a transform; accept any number input present in DOM.
    const numInput = document.querySelector('input[type="number"]');
    if (numInput) return numInput;
    const anyInput = document.querySelector('input');
    if (anyInput && visible(anyInput)) return anyInput;
    return null;
  }

  function findAmountDisplay() {
    const selectors = [
      '.block--bet-amount',
      '.amount-field',
      '[class*="amount"]',
      '[class*="bet"]',
      '[class*="invest"]',
      '[data-testid*="amount" i]',
      '[aria-label*="amount" i]',
    ];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const found = nodes.find(el => visible(el) && /\$?\s?\d+(?:[.,]\d{1,2})?/.test(text(el)));
      if (found) return found;
    }
    const clickables = Array.from(document.querySelectorAll('button, [role="button"], [onclick], div'));
    return clickables.find(el => {
      if (!visible(el)) return false;
      const rect = el.getBoundingClientRect();
      const label = `${text(el)} ${el.getAttribute('aria-label') || ''} ${String(el.className || '')}`;
      return rect.width >= 40 && rect.height >= 24 && /\bAmount\b|\$?\s?\d+(?:[.,]\d{1,2})?/i.test(label) && rect.top > window.innerHeight * 0.35;
    }) || null;
  }

  function inferAmountReady() {
    if (findAmountInput()) return true;
    const body = text(document.body);
    return /\bAmount\b.{0,30}\$?\s?\d+(?:[.,]\d{1,2})?\b/i.test(body) ||
      /\bPayout\b.{0,80}\+\s?\$\s?\d+(?:[.,]\d{1,2})?/i.test(body);
  }

  // PO mobile shows the trade amount in .amount-field ("$1", "$1.00", "$1,000"), not in an input.
  function readAmountFieldValue() {
    // Open keypad shows .amount-field ("$1"); the closed trade panel shows .block--bet-amount .value__val ("1").
    const field = Array.from(document.querySelectorAll('.amount-field')).find(visible)
      || Array.from(document.querySelectorAll('.block--bet-amount .value__val')).find(visible);
    if (!field) return null;
    const raw = moneyFromText(text(field)).replace(/[$\s]/g, '');
    if (!raw) return null;
    const value = /^\d{1,3}(,\d{3})+/.test(raw) ? raw.replace(/,/g, '') : raw.replace(',', '.');
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function visibleAmountIsOne() {
    const input = findAmountInput();
    if (input && Number(String(input.value).replace(/[^\d.]/g, '')) === 1) return true;
    const fieldValue = readAmountFieldValue();
    if (fieldValue !== null) return fieldValue === 1;
    if (input) return false;
    const body = text(document.body);
    return /\bAmount\b.{0,30}\$?\s?1(?:[.,]00)?\b/i.test(body) ||
      (/\bPayout\b/i.test(body) && /\+\s?\$\s?0\.\d{1,2}\b/i.test(body) && /\+\s?\$\s?1(?:[.,]00)?\b/i.test(body));
  }

  function visibleAmountMatches(amount) {
    const input = findAmountInput();
    if (input && Number(String(input.value).replace(/[^\d.]/g, '')) === Number(amount)) return true;
    const fieldValue = readAmountFieldValue();
    if (fieldValue !== null) return Math.abs(fieldValue - Number(amount)) < 0.005;
    if (input) return false;
    const normalized = String(Number(amount)).replace('.', '[.,]');
    return new RegExp(`\\bAmount\\b.{0,30}\\$?\\s?${normalized}(?:[.,]00)?\\b`, 'i').test(text(document.body));
  }

  // Custom keypad PO mobile opens when the amount block is tapped.
  function amountKeypadKeys() {
    const keys = Array.from(document.querySelectorAll('.virtual-keyboard__input')).filter(visible);
    const digits = {};
    let backspace = null;
    for (const key of keys) {
      const label = String(key.innerText ?? key.textContent ?? '').trim();
      if (/^[0-9.]$/.test(label)) digits[label] = key;
      else if (!label && key.querySelector('svg')) backspace = key;
    }
    return { count: keys.length, digits, backspace };
  }

  function pressKeypadKey(el) {
    const Pointer = typeof window.PointerEvent === 'function' ? window.PointerEvent : window.MouseEvent;
    for (const [Ctor, type] of [[Pointer, 'pointerdown'], [window.MouseEvent, 'mousedown'],
      [Pointer, 'pointerup'], [window.MouseEvent, 'mouseup'], [window.MouseEvent, 'click']]) {
      el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window }));
    }
  }

  function amountDisplayText() {
    const field = Array.from(document.querySelectorAll('.amount-field')).find(visible);
    return text(field || findAmountDisplay());
  }

  function typeAmountOnKeypad(safeAmount) {
    const typed = Number.isInteger(safeAmount)
      ? String(safeAmount)
      : safeAmount.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    // Clear whatever is there; stop once the display has no digits (or reads 0). Max 12 presses.
    for (let presses = 0; presses < 12; presses += 1) {
      const shown = amountDisplayText().replace(/[^\d.]/g, '');
      if (!/\d/.test(shown) || Number(shown) === 0) break;
      const { backspace } = amountKeypadKeys();
      if (!backspace) return false;
      pressKeypadKey(backspace);
    }
    for (const char of typed) {
      const key = amountKeypadKeys().digits[char];
      if (!key) return false;
      pressKeypadKey(key);
    }
    return true;
  }

  // PO applies each keypad press one tick later, so presses fired back-to-back overwrite each
  // other ("16" became "6", verified 7 Nov 2026). Wait between presses and re-read the display.
  // PO renders the digit keys first and injects the backspace icon (an SVG) ~170-300 ms later
  // (canary 28 Nov 2026: the first Start after the bookmark failed with "amount setter failed").
  // Wait up to ~1 s for a key before giving up.
  async function waitForKeypadKey(pick, timeoutMs = 1000) {
    for (let waited = 0; ; waited += 50) {
      const key = pick(amountKeypadKeys());
      if (key || waited >= timeoutMs) return key || null;
      await sleep(50);
    }
  }

  async function typeAmountOnKeypadAsync(safeAmount) {
    const typed = Number.isInteger(safeAmount)
      ? String(safeAmount)
      : safeAmount.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    for (let presses = 0; presses < 12; presses += 1) {
      const shown = amountDisplayText().replace(/[^\d.]/g, '');
      if (!/\d/.test(shown) || Number(shown) === 0) break;
      const backspace = await waitForKeypadKey(keys => keys.backspace);
      if (!backspace) return false;
      pressKeypadKey(backspace);
      await sleep(80);
    }
    for (const char of typed) {
      const key = await waitForKeypadKey(keys => keys.digits[char]);
      if (!key) return false;
      pressKeypadKey(key);
      await sleep(80);
    }
    return true;
  }

  function closeAmountKeypad() {
    if (!amountKeypadKeys().count) return;
    const toggle = amountValueElement() || findAmountDisplay();
    try { if (toggle) pressKeypadKey(toggle); } catch (_) {}
  }

  // The element a finger taps to open PO mobile's amount keypad. Verified 7 Nov 2026:
  // only a pointer/mouse sequence on .value__val opens it, and it opens one tick later (never synchronously).
  function amountValueElement() {
    // Order matters: querySelectorAll returns document order (block before its child), and only the child opens it.
    return Array.from(document.querySelectorAll('.block--bet-amount .value__val')).find(visible)
      || Array.from(document.querySelectorAll('.block--bet-amount')).find(visible) || null;
  }

  // Async pre-step for PO mobile: open the keypad, wait for it, type the amount, close it.
  // Desktop (a real amount input) is left to setAmountValue.
  async function prepareAmountAsync(amount) {
    const safeAmount = Number(amount);
    if (!Number.isFinite(safeAmount) || safeAmount < 1) return false;
    if (findAmountInput()) return settleAmountInput(safeAmount);
    if (visibleAmountMatches(safeAmount)) return true;
    const target = amountValueElement();
    if (!target) return false;
    if (!amountKeypadKeys().count) pressKeypadKey(target);
    for (let i = 0; i < 10 && !amountKeypadKeys().count; i += 1) await sleep(100);
    if (!amountKeypadKeys().count) return false;
    try { await typeAmountOnKeypadAsync(safeAmount); } finally { closeAmountKeypad(); }
    for (let i = 0; i < 10 && amountKeypadKeys().count; i += 1) await sleep(100);
    return visibleAmountMatches(safeAmount);
  }

  // Signed-in page: a real amount box. On a real iPhone (23 Dec 2026) PO put its old $2.20 back
  // just after the bot wrote $1, and the order went out at $2.20. So write, let PO settle, read.
  async function settleAmountInput(safeAmount) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const input = findAmountInput();
      if (!input) return false;
      if (!visibleAmountMatches(safeAmount)) {
        setNativeValue(input, String(safeAmount));
        input.blur?.();
      }
      await sleep(400);
      if (visibleAmountMatches(safeAmount)) return true;
    }
    return false;
  }

  function setAmountValue(amount) {
    const safeAmount = Number(amount);
    if (!Number.isFinite(safeAmount) || safeAmount < 1) return false;
    const value = safeAmount.toFixed(2);
    const input = findAmountInput();
    if (input) {
      setNativeValue(input, value);
      input.blur?.();
      if (visibleAmountMatches(safeAmount) || Number(String(input.value).replace(/[^\d.]/g, '')) === safeAmount) return true;
      // Not the real amount control (PO mobile has no amount input): try the display + keypad paths below.
    }

    const display = findAmountDisplay();
    // If the keypad is already open (e.g. it opened late on an earlier try), do not tap and toggle it shut.
    if (!amountKeypadKeys().count) {
      try { display?.click(); } catch (_) {}
    }

    const keypad = amountKeypadKeys();
    if (keypad.count) {
      try { typeAmountOnKeypad(safeAmount); } finally { closeAmountKeypad(); }
      return visibleAmountMatches(safeAmount);
    }

    // Guessing at another box is only for a page without PO's amount block (see findAmountInput).
    const hasAmountBlock = Array.from(document.querySelectorAll('.block--bet-amount')).some(visible);
    const openedInput = hasAmountBlock ? null : Array.from(document.querySelectorAll('input, [contenteditable="true"]'))
      .find(el => visible(el) && (el.matches('input') || el.isContentEditable));
    if (openedInput) {
      if (openedInput.matches('input')) {
        setNativeValue(openedInput, value);
        openedInput.blur?.();
      } else {
        openedInput.textContent = value;
        openedInput.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
        openedInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    const confirm = Array.from(document.querySelectorAll('button, [role="button"], [onclick]'))
      .find(el => visible(el) && /ok|apply|confirm|done|save/i.test(text(el)));
    try { confirm?.click(); } catch (_) {}

    return visibleAmountMatches(safeAmount);
  }

  function captureOutgoingSend(data, ws) {
    if (typeof data !== 'string') return;
    if (!/order|deal|buy|sell|call|put|quick-high-low/i.test(data)) return;
    latestTradeWs = ws;
    latestTradeSend = data;
    state.lastOrderDebug = `order template captured (${data.slice(0, 80)})`;
  }

  function mutateDirectionValue(value, direction) {
    if (typeof value !== 'string') return value;
    const lower = value.toLowerCase();
    if (/(call|put|buy|sell|up|down|higher|lower)/.test(lower)) {
      if (/(put|sell|down|lower)/.test(lower)) {
        return direction === 'call'
          ? value.replace(/put|sell|down|lower/ig, match => ({ put: 'call', sell: 'buy', down: 'up', lower: 'higher' }[match.toLowerCase()] || match))
          : value;
      }
      if (/(call|buy|up|higher)/.test(lower)) {
        return direction === 'put'
          ? value.replace(/call|buy|up|higher/ig, match => ({ call: 'put', buy: 'sell', up: 'down', higher: 'lower' }[match.toLowerCase()] || match))
          : value;
      }
    }
    return value;
  }

  function mutateOrderPayload(value, direction, amount) {
    if (Array.isArray(value)) return value.map(item => mutateOrderPayload(item, direction, amount));
    if (!value || typeof value !== 'object') return mutateDirectionValue(value, direction);
    const out = { ...value };
    Object.keys(out).forEach(key => {
      const lowerKey = key.toLowerCase();
      if (/^(amount|sum|stake|investment|invest|bet|betamount)$/.test(lowerKey) && typeof out[key] === 'number') {
        out[key] = amount;
      } else if (/^(direction|action|type|side|cmd|command|trend)$/.test(lowerKey)) {
        out[key] = mutateDirectionValue(out[key], direction);
      } else if (out[key] && typeof out[key] === 'object') {
        out[key] = mutateOrderPayload(out[key], direction, amount);
      } else if (typeof out[key] === 'string') {
        out[key] = mutateDirectionValue(out[key], direction);
      }
    });
    return out;
  }

  function buildDirectOrderMessage(direction, amount) {
    if (!latestTradeSend) return null;
    const match = latestTradeSend.match(/^(\d*)42([\s\S]+)$/);
    if (!match) return null;
    let packet;
    try { packet = JSON.parse(match[2]); } catch (_) { return null; }
    if (!Array.isArray(packet) || packet.length < 2) return null;
    packet[1] = mutateOrderPayload(packet[1], direction, amount);
    return `${match[1]}42${JSON.stringify(packet)}`;
  }

  function sendDirectDemoTrade(direction, amount) {
    const safeAmount = Number(amount);
    if (!latestTradeWs || latestTradeWs.readyState !== 1 || !latestTradeSend || safeAmount <= 1) return false;
    const message = buildDirectOrderMessage(direction, safeAmount);
    if (!message) return false;
    latestTradeWs.send(message);
    state.lastAmountDebug = `direct order sent $${safeAmount} ${direction}`;
    state.lastOrderDebug = `direct order ${message.slice(0, 100)}`;
    return true;
  }

  function findTradeButton(direction) {
    const words = direction === 'call' ? /call|buy|up|higher/i : /put|sell|down|lower/i;
    const classSelectors = direction === 'call'
      ? ['a.btn-call', '.btn-call', '[class*="call"]', '[class*="buy"]', '[class*="higher"]', '[class*="up-btn"]', '[data-testid*="call" i]', '[aria-label*="call" i]', '[aria-label*="buy" i]', '[aria-label*="higher" i]']
      : ['a.btn-put', '.btn-put', '[class*="put"]', '[class*="sell"]', '[class*="lower"]', '[class*="down-btn"]', '[data-testid*="put" i]', '[aria-label*="put" i]', '[aria-label*="sell" i]', '[aria-label*="lower" i]'];
    for (const selector of classSelectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const found = nodes.find(el => visible(el));
      if (found) return found;
    }
    // Last resort: any visible button whose text matches the direction words
    const buttons = Array.from(document.querySelectorAll('button, a[role="button"]'));
    const textButton = buttons.find(el => visible(el) && words.test(text(el)));
    if (textButton) return textButton;

    const colorPattern = direction === 'call'
      ? /green|rgb\((?:0|[1-9][0-9]),\s?(?:1[2-9][0-9]|2[0-5][0-9]),/i
      : /red|rgb\((?:1[5-9][0-9]|2[0-5][0-9]),\s?(?:0|[1-9][0-9]),/i;
    const clickables = Array.from(document.querySelectorAll('button, a, [role="button"], [onclick], div'));
    return clickables.find(el => {
      if (!visible(el)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 35 || rect.height < 35 || rect.top < window.innerHeight * 0.45) return false;
      const style = window.getComputedStyle(el);
      const label = `${text(el)} ${el.getAttribute('aria-label') || ''} ${String(el.className || '')}`;
      return words.test(label) || colorPattern.test(`${style.backgroundColor} ${style.backgroundImage} ${label}`);
    }) || null;
  }

  function inferTradeButtonReady(direction) {
    if (findTradeButton(direction)) return true;
    return state.pageState !== 'login' && /\bPayout\b/i.test(text(document.body));
  }

  function updateLayoutHealth() {
    if (state.pageState === 'login') {
      state.layoutHealth = 'PO login page; trade controls hidden';
      return;
    }
    if (!canTradeCurrentAccount()) {
      state.layoutHealth = `account mode not confirmed (${state.demoMode})`;
      return;
    }
    const missing = [];
    if (!state.hasAmountInput) missing.push('amount');
    if (!state.hasCallButton) missing.push('CALL');
    if (!state.hasPutButton) missing.push('PUT');
    // PO floats deposit/promo modals over the trade panel, and their own Amount field
    // can satisfy the checks above. The expiry field only exists on the real panel, so
    // require it before calling the layout ready.
    if (currentExpirySeconds() == null) missing.push('expiry');
    state.layoutHealth = missing.length
      ? `mobile layout drift: missing ${missing.join(', ')}`
      : 'mobile layout ready';
  }

  function closePOPopovers() {
    const body = text(document.body);
    if (!/Invest real money|Good job|Real profit/i.test(body)) return;
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], [class*="close"], svg, div'));
    const close = candidates.find(el => {
      if (!visible(el)) return false;
      const label = `${text(el)} ${el.getAttribute('aria-label') || ''} ${String(el.className || '')}`;
      const rect = el.getBoundingClientRect();
      return /close|×|✕|x/i.test(label) && rect.top < window.innerHeight * 0.45 && rect.left > window.innerWidth * 0.45;
    });
    try { close?.click(); } catch (_) {}
  }

  function injectVisibleBotBadge() {
    enforceMobileViewport();
    document.getElementById('avalisa-mobile-proof-badge')?.remove();
  }

  function updateVisibleBotBadge() {
    injectVisibleBotBadge();
  }

  function getBufferedCandles() {
    const period = analysisPeriod(state.activePeriod);
    if (!state.activePair || !period) return [];
    return state.candleBuffer[`${state.activePair}:${period}`] || [];
  }

  function analysisPeriod(fallback) {
    return state.settings.strategy === 'ai' ? AI_PERIOD_SEC : fallback;
  }

  // Opened from the bookmark, the bot starts after PO has already sent the chart's history,
  // so it has to ask for it. "changeSymbol" for the pair already on screen is the request PO
  // answers (the extension uses the same one); it does not change the pair.
  function requestAiHistory() {
    if (state.settings.strategy !== 'ai' || !state.activePair || state.activePair === '-') return;
    // Only ask with a real PO id. "Bitcoin_otc" is a label not resolved yet; PO ignores it.
    if (!assetTickAt[state.activePair] && !isCurrencyId(state.activePair)) return;
    const key = `${state.activePair}:${AI_PERIOD_SEC}`;
    const now = Date.now();
    if (historySeededAt[key] && now - (candleSeenAt[key] || 0) < 2 * AI_PERIOD_SEC * 1000) return;
    if (!marketWs || marketWs.readyState !== 1) return;
    if (historyAskedKey === key && now - historyAskedAt < AI_HISTORY_RETRY_MS) return;
    historyAskedKey = key;
    historyAskedAt = now;
    try {
      marketWs.send(`42${JSON.stringify(['changeSymbol', { asset: state.activePair, period: AI_PERIOD_SEC }])}`);
    } catch (_) {}
  }

  function ingestTick(asset, timestamp, price) {
    if (!asset || timestamp == null || price == null) return;
    const assetKey = normalizeAssetName(asset);
    if (/^\d+$/.test(String(assetKey))) return;
    assetTickAt[assetKey] = Date.now();
    const period = analysisPeriod(state.activePeriod || 60);
    const key = `${assetKey}:${period}`;
    const candleTime = Math.floor(Number(timestamp) / period) * period;
    if (!Number.isFinite(candleTime) || !Number.isFinite(Number(price))) return;
    if (!state.candleBuffer[key]) state.candleBuffer[key] = [];
    const buf = state.candleBuffer[key];
    const last = buf[buf.length - 1];
    if (last && last.time === candleTime) {
      last.high = Math.max(last.high, Number(price));
      last.low = Math.min(last.low, Number(price));
      last.close = Number(price);
    } else {
      buf.push({ time: candleTime, open: Number(price), high: Number(price), low: Number(price), close: Number(price) });
      if (buf.length > MAX_CANDLES) buf.shift();
    }
    candleSeenAt[key] = Date.now();
    state.activePair = assetKey;
    state.activePeriod = period;
  }

  function seedHistory(payload) {
    if (!payload || !Array.isArray(payload.history)) return;
    const asset = normalizeAssetName(payload.asset || inferPair());
    // The history is raw ticks, so it can be grouped at any period.
    const period = analysisPeriod(parseInt(payload.period, 10) || state.activePeriod || 60);
    const byTime = new Map();
    payload.history.forEach(item => {
      if (!Array.isArray(item) || item.length < 2) return;
      const tsRaw = Number(item[0]);
      const price = Number(item[1]);
      if (!Number.isFinite(tsRaw) || !Number.isFinite(price)) return;
      const ts = tsRaw > 1e10 ? tsRaw / 1000 : tsRaw;
      const candleTime = Math.floor(ts / period) * period;
      const cur = byTime.get(candleTime);
      if (cur) {
        cur.high = Math.max(cur.high, price);
        cur.low = Math.min(cur.low, price);
        cur.close = price;
      } else {
        byTime.set(candleTime, { time: candleTime, open: price, high: price, low: price, close: price });
      }
    });
    const key = `${asset}:${period}`;
    state.activePair = asset;
    state.activePeriod = period;
    const fresh = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    // Keep older candles that join up with this history, so a repeat never shortens the buffer.
    const old = state.candleBuffer[key] || [];
    const joins = fresh.length && old.some(c => c.time >= fresh[0].time - period);
    const older = joins ? old.filter(c => c.time < fresh[0].time) : [];
    state.candleBuffer[key] = older.concat(fresh).slice(-MAX_CANDLES);
    if (fresh.length) historySeededAt[key] = candleSeenAt[key] = Date.now();
    state.historySeen = true;
  }

  function parseSocketMessage(raw) {
    if (typeof raw !== 'string') return;
    state.wsSeen = true;
    const match = raw.match(/^42\["([^"]+)",([\s\S]+)\]$/);
    if (!match) return;
    let payload;
    try { payload = JSON.parse(match[2]); } catch (_) { return; }
    if (match[1] === 'updateHistoryNewFast' || match[1] === 'successloadHistory') seedHistory(payload);
  }

  function scan() {
    const loginFormVisible = visible(document.querySelector('input[type="email"]')) && visible(document.querySelector('input[type="password"]'));
    const isCabinetUrl = /\/cabinet/i.test(location.pathname);
    const isLoginUrl = /\/(login|sign-?in)\b/i.test(location.pathname);
    state.pageState = hasTradingMarkers() ? 'cabinet' : (isLoginUrl || (!isCabinetUrl && loginFormVisible)
      ? 'login'
      : 'cabinet');
    if (state.pageState === 'login') {
      state.activePair = '-';
      state.duration = '-';
      state.payout = '-';
      state.hasAmountInput = false;
      state.hasCallButton = false;
      state.hasPutButton = false;
      inferBalanceAndMode();
      updateLayoutHealth();
      updateVisibleBotBadge();
      post();
      return statusPayload();
    }
    state.activePair = inferPair() || state.activePair || '-';
    state.duration = inferDuration() || '-';
    inferBalanceAndMode();
    state.payout = inferPayout() || '-';
    state.hasAmountInput = inferAmountReady();
    state.hasCallButton = inferTradeButtonReady('call');
    state.hasPutButton = inferTradeButtonReady('put');
    updateLayoutHealth();
    updateVisibleBotBadge();
    requestAiHistory();
    post();
    return statusPayload();
  }

  function setNativeValue(input, value) {
    input.focus?.();
    input.select?.();
    const typed = document.execCommand?.('insertText', false, value);
    if (!typed) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
  }

  function parseBalanceValue(value) {
    const parsed = Number(String(value || '').replace(/[^\d.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function durationSeconds() {
    const live = currentExpirySeconds();
    if (live != null && live > 0) return live;
    return TF_TO_SECONDS[state.settings.timeframe] || 30;
  }

  function calcSMA(vals, period) {
    if (vals.length < period) return null;
    return vals.slice(-period).reduce((a, b) => a + b, 0) / period;
  }

  function calcRSI(closes, period = 14) {
    if (closes.length < period + 1) return null;
    let gains = 0, losses = 0;
    for (let i = closes.length - period; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff > 0) gains += diff;
      else losses -= diff;
    }
    if (losses === 0) return 100;
    const rs = (gains / period) / (losses / period);
    return +(100 - 100 / (1 + rs)).toFixed(1);
  }

  function calcStdev(vals) {
    if (vals.length < 2) return null;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    return Math.sqrt(vals.reduce((a, b) => a + ((b - mean) ** 2), 0) / vals.length);
  }

  function requiredCandles() {
    return REQUIRED_CANDLES_BY_INTENSITY[state.settings.intensity] || 20;
  }

  function buildIndicators() {
    const candles = getBufferedCandles();
    if (candles.length < requiredCandles()) return null;
    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const price = closes[closes.length - 1];
    const indicatorWindow = Math.min(20, closes.length);
    const sma20 = calcSMA(closes, indicatorWindow);
    const rsi14 = calcRSI(closes, Math.min(14, closes.length - 1));
    const volatility = calcStdev(closes.slice(-indicatorWindow));
    const momentum5 = closes.length >= 6 ? +(((price - closes[closes.length - 6]) / closes[closes.length - 6]) * 100).toFixed(3) : null;
    let slope10 = null;
    if (candles.length >= 30 && sma20 != null) {
      const past = candles.slice(candles.length - 30, candles.length - 10);
      if (past.length === 20) slope10 = (sma20 - (past.reduce((s, c) => s + c.close, 0) / 20)) / 10;
    }
    const last = candles[candles.length - 1];
    const lastCandle = last.close > last.open ? 'green' : last.close < last.open ? 'red' : 'doji';
    return {
      pair: state.activePair,
      tf: SECONDS_TO_TF[state.activePeriod] || `${state.activePeriod || durationSeconds()}s`,
      price,
      rsi14,
      sma20,
      volatility,
      momentum5,
      slope10,
      lastCandle,
      candleCount: candles.length,
      recentHigh: Math.max(...highs.slice(-indicatorWindow)),
      recentLow: Math.min(...lows.slice(-indicatorWindow)),
    };
  }

  function round4(x) {
    return x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000;
  }

  function evaluateAiSignal(indicators) {
    const th = AI_THRESHOLDS[state.settings.intensity] || AI_THRESHOLDS.mid;
    const pair = indicators?.pair || '';
    const price = indicators?.price;
    const stdev20 = indicators?.volatility;
    const sma20 = indicators?.sma20;
    const rsi = indicators?.rsi14;
    const momentum = indicators?.momentum5;
    const slope10 = indicators?.slope10;
    const isOTC = /_otc|\botc\b/i.test(pair);
    const volRatio = Number.isFinite(stdev20) && Number.isFinite(price) && price > 0 ? stdev20 / price : null;
    const slopeScore = Number.isFinite(slope10) && Number.isFinite(stdev20) && stdev20 > 0 ? slope10 / stdev20 : null;
    const regime = Number.isFinite(slopeScore) && Math.abs(slopeScore) >= th.regimeSlopeThreshold ? 'trending' : 'ranging';
    if (!Number.isFinite(rsi) || !Number.isFinite(sma20) || !Number.isFinite(stdev20) || !Number.isFinite(price)) {
      return { action: 'SKIP', reason: 'missing_indicators', confidence: 0 };
    }
    if (th.skipOTC && isOTC) return { action: 'SKIP', reason: 'otc_filter', confidence: 0 };
    if (Number.isFinite(volRatio) && volRatio > th.volHighThreshold) return { action: 'SKIP', reason: 'vol_too_high', confidence: 0 };
    const upperBB = sma20 + th.bbK * stdev20;
    const lowerBB = sma20 - th.bbK * stdev20;
    const pullbackUpper = sma20 + th.pullbackBbK * stdev20;
    const pullbackLower = sma20 - th.pullbackBbK * stdev20;
    let callCount = 0, putCount = 0;
    if (regime === 'trending' && Number.isFinite(slope10)) {
      if (slope10 > 0) {
        callCount++;
        if (price >= pullbackLower && price <= sma20) callCount++;
        if (rsi >= th.pullbackRsiLow && rsi <= th.pullbackRsiHigh) callCount++;
        if (th.requireCandleConfirm ? indicators.lastCandle === 'green' : momentum > 0) callCount++;
      } else if (slope10 < 0) {
        putCount++;
        if (price <= pullbackUpper && price >= sma20) putCount++;
        if (rsi >= th.pullbackRsiLow && rsi <= th.pullbackRsiHigh) putCount++;
        if (th.requireCandleConfirm ? indicators.lastCandle === 'red' : momentum < 0) putCount++;
      }
    } else {
      if (rsi < th.rsiLow) callCount++;
      if (price < lowerBB) callCount++;
      if (Number.isFinite(momentum) && momentum > 0) callCount++;
      if (th.requireCandleConfirm && indicators.lastCandle === 'green') callCount++;
      if (rsi > th.rsiHigh) putCount++;
      if (price > upperBB) putCount++;
      if (Number.isFinite(momentum) && momentum < 0) putCount++;
      if (th.requireCandleConfirm && indicators.lastCandle === 'red') putCount++;
    }
    const required = regime === 'trending' ? th.rulesRequiredTrending : th.rulesRequiredRanging;
    const rulesMatched = Math.max(callCount, putCount);
    let action = 'SKIP';
    let reason = 'no_signal';
    if (callCount >= required && callCount > putCount) {
      action = 'CALL';
      reason = 'ok';
    } else if (putCount >= required && putCount > callCount) {
      action = 'PUT';
      reason = 'ok';
    } else if (callCount >= required && putCount >= required && callCount === putCount) {
      reason = 'conflicting_signals';
    }
    const confidence = action === 'SKIP' ? 0 : Math.min(100, Math.round((rulesMatched / Math.max(required, 1)) * th.minConfidence));
    return {
      action,
      reason,
      confidence,
      timeframe: Number.isFinite(volRatio) && volRatio < th.volLowThreshold ? 'M1' : 'S30',
      snapshot: { rsi: round4(rsi), price: round4(price), sma20: round4(sma20), volRatio: round4(volRatio), regime, rulesMatched, callCount, putCount },
    };
  }

  function chooseBotDirection() {
    if (state.settings.strategy === 'ai') {
      const indicators = buildIndicators();
      const sig = evaluateAiSignal(indicators);
      state.lastSignal = sig.action === 'SKIP'
        ? `AI SKIP ${sig.reason || 'no_signal'}`
        : `AI ${sig.action} ${sig.confidence}%`;
      state.aiSuggestedTimeframe = sig.action === 'SKIP' ? null : (sig.timeframe || null);
      if (sig.action === 'CALL') return 'call';
      if (sig.action === 'PUT') return 'put';
      return null;
    }
    if (state.settings.direction === 'call') return 'call';
    if (state.settings.direction === 'put') return 'put';
    const candles = getBufferedCandles();
    const last = candles[candles.length - 1];
    if (state.settings.direction === 'alternating') {
      const next = state.lastDirection === 'call' ? 'put' : 'call';
      state.lastDirection = next;
      return next;
    }
    if (!last) return 'call';
    return Number(last.close) >= Number(last.open) ? 'call' : 'put';
  }

  function maxAllowedProofAmount() {
    return Math.max(1, Number(state.settings.maxProofAmount) || 64);
  }

  // Null while Pocket Option shows the expiry the bot confirmed for this trade, otherwise the
  // reason to stop for. The bot reads the result by the confirmed expiry, so an order on any
  // other expiry is read at the wrong moment: an open trade then looks like a loss and the
  // ladder doubles.
  function expiryChangedReason() {
    const shown = currentExpirySeconds();
    if (shown === state.confirmedExpirySeconds) return null;
    const expected = formatDurationClock(state.confirmedExpirySeconds || 0);
    return shown == null
      ? `stopped: Pocket Option expiry could not be read before the order (expected ${expected})`
      : `stopped: Pocket Option expiry changed before the order (${formatDurationClock(shown)} instead of ${expected})`;
  }

  function placeDemoTrade(direction, amount, options = {}) {
    scan();
    if ((state.botInTrade || state.tradeLock) && !options.botInternal) {
      state.lastTradeStatus = 'blocked: trade lock active';
      post();
      return false;
    }
    if (!['call', 'put'].includes(direction)) {
      state.lastTradeStatus = `blocked: invalid direction ${String(direction)}`;
      post();
      return false;
    }
    if (!canTradeCurrentAccount()) {
      state.lastTradeStatus = `blocked: account mode not confirmed (${state.demoMode})`;
      post();
      return false;
    }
    const safeAmount = Number(amount);
    const maxAmount = options.allowProofMartingale ? maxAllowedProofAmount() : 1;
    if (!Number.isFinite(safeAmount) || safeAmount < 1 || safeAmount > maxAmount) {
      state.lastTradeStatus = options.allowProofMartingale
        ? `blocked: martingale amount must be $1-$${maxAmount}`
        : 'blocked: manual proof buttons only allow $1 trades';
      post();
      return false;
    }

    // Press PO's own button whenever PO shows the amount. The replayed socket order is only for a
    // page with no amount box that also refused the keypad: on a signed-in iPhone (23 Dec 2026) PO
    // ignored it, so every step above $1 hung for 45 s and the ladder stopped after one loss.
    if (options.allowProofMartingale && options.botInternal && safeAmount > 1
        && !findAmountInput() && !visibleAmountMatches(safeAmount) && sendDirectDemoTrade(direction, safeAmount)) {
      state.lastTradeStatus = `${accountModeLabel()} direct ${String(direction).toUpperCase()} sent for $${safeAmount.toFixed(2)}`;
      state.lastPlacedAmount = safeAmount;
      post();
      window.setTimeout(scan, 1500);
      window.setTimeout(scan, 5000);
      return true;
    }

    let button = findTradeButton(direction);
    let executedAmount = safeAmount;
    if (!button) {
      state.lastTradeStatus = 'blocked: trade button missing';
      post();
      return false;
    }
    // The bot's own orders already wrote and settled PO's amount box (settleAmountInput). Writing
    // it again here, in the same moment as the click, is what let a stale amount through.
    const amountReady = options.botInternal && findAmountInput()
      ? visibleAmountMatches(safeAmount)
      : (setAmountValue(safeAmount) || visibleAmountMatches(safeAmount));
    if (!amountReady) {
      state.lastAmountDebug = `amount setter failed for $${safeAmount}; visible ${text(document.body).match(/Amount\\s+\\d+(?:[.,]\\d+)?/)?.[0] || 'unknown'}`;
      if (options.allowProofMartingale && state.settings.mobileAmountFallback === 'hold-start' && visibleAmountIsOne()) {
        state.lastTradeStatus = `mobile amount fallback: could not set $${safeAmount}; using visible $1`;
        executedAmount = 1;
      } else {
        state.lastTradeStatus = `blocked: could not set $${safeAmount} on Pocket Option, which shows $${findAmountInput()?.value ?? readAmountFieldValue() ?? '?'}; no trade placed`;
        post();
        return false;
      }
    }
    scan();
    if (!canTradeCurrentAccount()) {
      state.lastTradeStatus = `blocked: account mode changed before click (${state.demoMode})`;
      post();
      return false;
    }
    button = findTradeButton(direction);
    if (!button) {
      state.lastTradeStatus = 'blocked: trade button gone after rescan';
      post();
      return false;
    }
    closePOPopovers();
    // Last look, for the bot's own orders. setAmountValue above taps Pocket Option controls
    // (the amount display, then the first button whose label looks like OK or Apply) and
    // closePOPopovers taps a close button: any of those can commit an expiry that was still
    // pending in PO's picker. From here to the click nothing touches Pocket Option's page.
    if (options.botInternal && expiryChangedReason()) {
      state.lastTradeStatus = 'blocked: Pocket Option expiry changed before the click';
      post();
      return false;
    }
    state.lastTradeStatus = `${accountModeLabel()} ${String(direction).toUpperCase()} click sent for $${safeAmount.toFixed(2)}`;
    state.lastPlacedAmount = executedAmount;
    post();
    button.click();
    window.setTimeout(scan, 1500);
    window.setTimeout(scan, 5000);
    return true;
  }

  function stopBot(reason = 'stopped') {
    botGeneration += 1;
    state.botRunning = false;
    state.botMode = 'stopped';
    state.botInTrade = false;
    state.tradeLock = false;
    state.botTradesRemaining = 0;
    state.botBalanceBeforeTrade = null;
    state.botPendingDirection = null;
    state.botPendingAmount = null;
    state.botTradeStartTs = null;
    state.botPayoutSwitchOpenAttempted = false;
    clearBotState();
    if (botTimer) {
      window.clearTimeout(botTimer);
      botTimer = null;
    }
    if (interimTimer) {
      window.clearTimeout(interimTimer);
      interimTimer = null;
    }
    state.lastTradeStatus = `bot ${reason}`;
    post();
    return statusPayload();
  }

  function handleBotError(error, phase = 'bot-cycle') {
    const message = error?.message || String(error || 'unknown error');
    console.error('[Avalisa Webapp] Bot stopped safely after unexpected error:', error);
    state.lastBotError = {
      at: new Date().toISOString(),
      phase,
      name: error?.name || 'Error',
      message,
      botMode: state.botMode,
      botInTrade: state.botInTrade,
      tradeLock: state.tradeLock,
    };
    botGeneration += 1;
    state.botRunning = false;
    state.botMode = 'stopped';
    state.botInTrade = false;
    state.tradeLock = false;
    state.botTradesRemaining = 0;
    state.botBalanceBeforeTrade = null;
    state.botPendingDirection = null;
    state.botPendingAmount = null;
    state.botTradeStartTs = null;
    state.botPayoutSwitchOpenAttempted = false;
    if (botTimer) {
      window.clearTimeout(botTimer);
      botTimer = null;
    }
    if (interimTimer) {
      window.clearTimeout(interimTimer);
      interimTimer = null;
    }
    clearBotState();
    state.lastTradeStatus = 'bot stopped safely — Pocket Option changed or page error. Reload and try again.';
    post();
    return statusPayload();
  }

  function classifyResult(balanceBefore, balanceDuringTrade, balanceNow, amount, elapsedMs = 0, expirySeconds = null) {
    if (balanceNow == null) return 'unknown';
    const settleTolerance = Math.max(0.15, amount * 0.15);
    const tieTolerance = Math.max(0.05, amount * 0.05);
    const tieToleranceDuring = Math.max(0.10, amount * 0.10);
    // A trade that is still open looks exactly like a loss: the stake is gone and no
    // payout has landed. Never call a loss before the expiry has actually elapsed.
    const settledMs = Number(expirySeconds) > 0 ? Number(expirySeconds) * 1000 : 10000;
    const enoughTieTime = elapsedMs >= 4000;
    const enoughLossTime = elapsedMs >= Math.max(10000, settledMs);
    if (balanceBefore != null) {
      const deltaFromBefore = balanceNow - balanceBefore;
      if (enoughTieTime && Math.abs(deltaFromBefore) <= tieTolerance) return 'tie';
      if (deltaFromBefore > amount * 0.5) return 'win';
      if (enoughLossTime && deltaFromBefore < -(amount * 0.5)) return 'loss';
    }
    if (balanceDuringTrade != null) {
      const deltaFromDuring = balanceNow - balanceDuringTrade;
      if (enoughTieTime && Math.abs(deltaFromDuring - amount) <= tieToleranceDuring) return 'tie';
      if (deltaFromDuring > amount * 1.1) return 'win';
      if (enoughLossTime && Math.abs(deltaFromDuring) <= settleTolerance) return 'loss';
    }
    return 'unknown';
  }

  function applyMartingale(result) {
    const startAmount = Math.max(1, Number(state.settings.startAmount) || 1);
    const multiplier = Math.max(1, Number(state.settings.martingaleMultiplier) || 2);
    const maxSteps = state.settings.martingaleSteps === 'infinite' ? Infinity : Math.max(0, Number(state.settings.martingaleSteps) || 0);
    state.lastResult = result;
    if (result === 'loss') {
      if (state.martingaleStep < maxSteps) {
        const wanted = Number((state.nextAmount * multiplier).toFixed(2));
        const ceiling = maxAllowedProofAmount();
        if (wanted > ceiling) {
          // The ladder can no longer recover. Clamping here (the old behaviour) meant
          // the bot silently re-bet the ceiling forever: from $1 at 2x, step 7 wants
          // $128, gets $64, and every later loss also gets $64 while accumulated
          // losses keep growing. Recovery maths is broken from that point and the
          // user was never told. The Chrome extension has no such cap
          // (content.js: currentAmount * multiplier, uncapped), so the same settings
          // behaved differently on desktop and phone. Stop and say why instead.
          stopBot(
            `Martingale stopped: the next step needs $${wanted.toFixed(2)} but this ` +
            `device is limited to $${ceiling.toFixed(2)}. Continuing would re-bet ` +
            `$${ceiling.toFixed(2)} without recovering earlier losses.`
          );
          return;
        }
        state.martingaleStep += 1;
        state.nextAmount = wanted;
      } else {
        state.martingaleStep = 0;
        state.nextAmount = startAmount;
      }
    } else if (result === 'win') {
      state.martingaleStep = 0;
      state.nextAmount = startAmount;
    }
    // tie/unknown intentionally hold step and amount, matching the extension.
  }

  function waitForTradeOpen(balanceBeforeTrade, amount, startedAt = Date.now(), timeoutMs = 45000) {
    if (!state.botRunning || !state.botInTrade) return;
    scan();
    const balanceNow = parseBalanceValue(state.balance);
    const elapsed = Date.now() - startedAt;
    const openThreshold = balanceBeforeTrade == null ? null : balanceBeforeTrade - (amount * 0.3);
    const opened = balanceBeforeTrade == null || (balanceNow != null && balanceNow <= openThreshold);
    if (opened) {
      state.botBaselineBalance = balanceNow;
      state.botTradeStartTs = Date.now();
      state.tradesCount += 1;
      state.botPendingDirection = state.lastDirection;
      state.lastTradeStatus = `trade open confirmed for $${amount}; waiting result`;
      incrementTradeUsage();
      persistBotState('open');
      post();
      scheduleBotResultCheck(balanceBeforeTrade, amount);
      return;
    }
    if (elapsed >= timeoutMs) {
      state.botInTrade = false;
      state.tradeLock = false;
      stopBot('stopped: trade open not confirmed by balance drop');
      return;
    }
    state.lastTradeStatus = `waiting trade-open confirmation $${amount}`;
    post();
    interimTimer = window.setTimeout(() => {
      try {
        waitForTradeOpen(balanceBeforeTrade, amount, startedAt, timeoutMs);
      } catch (error) {
        handleBotError(error, 'confirm-open');
      }
    }, 750);
  }

  function scheduleBotResultCheck(amountBeforeTrade, amount) {
    // Wait for the CONFIRMED expiry of the trade we actually placed, then poll until
    // the balance settles. Resolving on a fixed guess is what made an open trade look
    // like a loss and stepped the martingale ladder on invented results.
    const expirySeconds = Number(state.confirmedExpirySeconds) > 0
      ? Number(state.confirmedExpirySeconds)
      : durationSeconds();
    const settleAtMs = expirySeconds * 1000;
    const deadlineMs = settleAtMs + (RESULT_GRACE_SECONDS * 1000);
    const resolveStartTs = Date.now();

    const finalize = (result, balanceAfter) => {
      state.botInTrade = false;
      state.tradeLock = false;
      const hasTradeLimit = state.botTradesRemaining > 0;
      if (hasTradeLimit) {
        state.botTradesRemaining = Math.max(0, state.botTradesRemaining - 1);
      }
      if (!state.botRunning) return;
      logTradeResult({
        direction: state.botPendingDirection || state.lastDirection || 'unknown',
        amount,
        result,
        balanceBefore: amountBeforeTrade,
        balanceAfter,
      });
      // Display only: the panel's end-of-session summary. It must never affect the trade loop.
      try {
        const summary = window.AvalisaRunSummary;
        if (summary) state.runTotals = summary.add(state.runTotals, { result, amount, before: amountBeforeTrade, after: balanceAfter, payout: parseFloat(state.payout) });
      } catch (_) {}
      applyMartingale(result);
      // applyMartingale stops the bot when the next step would exceed the amount ceiling.
      // Carrying on used to replace that stop reason with "bot result LOSS; next $X" and to
      // arm the timer for the next trade after the stop: a Start within the trade delay then
      // ran two cycles and placed two orders.
      if (!state.botRunning) return;
      if (result === 'unknown') {
        state.unknownResultStreak += 1;
        if (state.unknownResultStreak >= MAX_UNKNOWN_RESULTS) {
          persistBotState('resolved');
          stopBot(`stopped: could not read the result of ${MAX_UNKNOWN_RESULTS} trades in a row`);
          return;
        }
      } else {
        state.unknownResultStreak = 0;
      }
      state.lastTradeStatus = `bot result ${result.toUpperCase()}; next $${state.nextAmount}`;
      persistBotState('resolved');
      post();
      if (hasTradeLimit && state.botTradesRemaining <= 0) {
        stopBot('stopped: proof trade limit reached');
        return;
      }
      botTimer = window.setTimeout(scheduleRunBotTrade, Math.max(0, Number(state.settings.delaySeconds) || 0) * 1000);
    };

    const poll = () => {
      try {
        if (!state.botRunning) {
          state.botInTrade = false;
          state.tradeLock = false;
          return;
        }
        scan();
        const elapsed = Date.now() - resolveStartTs;
        const balanceAfter = parseBalanceValue(state.balance);
        const result = classifyResult(amountBeforeTrade, state.botBaselineBalance, balanceAfter, amount, elapsed, expirySeconds);
        if (result === 'unknown' && elapsed < deadlineMs) {
          state.lastTradeStatus = `trade open $${amount}; settling (${Math.max(0, Math.round((deadlineMs - elapsed) / 1000))}s left)`;
          post();
          botTimer = window.setTimeout(poll, RESULT_POLL_MS);
          return;
        }
        finalize(result, balanceAfter);
      } catch (error) {
        handleBotError(error, 'resolve-result');
      }
    };

    state.lastTradeStatus = `trade open $${amount}; expiry ${formatDurationClock(expirySeconds)}`;
    post();
    botTimer = window.setTimeout(poll, settleAtMs + 2000);
  }

  async function runBotTrade(generation = botGeneration) {
    scan();
    if (generation !== botGeneration || !state.botRunning || state.botInTrade) return;
    if (!canTradeCurrentAccount()) {
      stopBot(`blocked: account mode not confirmed (${state.demoMode})`);
      return;
    }
    const needsHistory = state.settings.strategy === 'ai' && getBufferedCandles().length < requiredCandles();
    // Plan first, so a blocked user hears that and not "loading". Once per wait, not every 2 s.
    if (!needsHistory || !aiLoadingSince) {
      const tradeAccess = await ensureTradeAccess();
      if (generation !== botGeneration) return;
      if (!tradeAccess) {
        stopBot(`blocked: ${state.licenseReason || 'license check failed'}`);
        return;
      }
    }
    // Waiting for price history is not "no signal": it must not use up the skip streak, or the
    // bot stops itself before it has ever looked at the chart.
    if (needsHistory) {
      aiLoadingSince = aiLoadingSince || Date.now();
      if (Date.now() - aiLoadingSince > AI_HISTORY_MAX_WAIT_MS) {
        stopBot('stopped: Pocket Option sent no price history for this pair; pick another pair and press Start');
        return;
      }
      state.lastTradeStatus = `loading price history (${getBufferedCandles().length}/${requiredCandles()})`;
      post();
      botTimer = window.setTimeout(scheduleRunBotTrade, 2000);
      return;
    }
    aiLoadingSince = null;
    const payoutCheck = checkPayoutBeforeBotTrade();
    if (!payoutCheck.proceed) {
      if (payoutCheck.deferred) return;
      stopBot(`stopped: ${payoutCheck.reason || 'payout check failed'}`);
      return;
    }
    const amount = Number(state.nextAmount) || Math.max(1, Number(state.settings.startAmount) || 1);
    const direction = chooseBotDirection();
    if (!direction) {
      state.aiSkipStreak += 1;
      if (state.aiSkipStreak > 20) {
        stopBot('stopped: AI skip streak limit');
        return;
      }
      state.lastTradeStatus = `${state.lastSignal || 'AI SKIP'}; retrying (${state.aiSkipStreak})`;
      post();
      botTimer = window.setTimeout(scheduleRunBotTrade, 5000);
      return;
    }
    state.aiSkipStreak = 0;

    // Expiry first, amount second: PO re-renders the trade panel when the expiry
    // changes and can wipe an amount that was set before it. Fail closed — trading on
    // an unknown expiry is how the ladder ended up doubling on unresolved trades.
    const requestedTf = requestedTradeTimeframe();
    const expiry = await applyTimeframe(requestedTf);
    if (generation !== botGeneration) return;
    state.lastExpiryStatus = `${expiry.label}: ${expiry.reason}`;
    if (!expiry.ok) {
      stopBot(`stopped: could not set ${expiry.label} expiry on Pocket Option (${expiry.reason})`);
      return;
    }
    if (!state.botRunning) return;
    state.confirmedExpirySeconds = expiry.seconds;
    scan();
    const balanceBefore = parseBalanceValue(state.balance);
    state.botInTrade = true;
    state.tradeLock = true;
    state.botBaselineBalance = null;
    state.botPendingDirection = direction;
    persistBotState('placing');
    await prepareAmountAsync(amount);
    if (generation !== botGeneration) return;
    // The amount step takes time and PO's expiry can change during it: a cycle cancelled by
    // Stop may still be closing PO's expiry picker, and the user can touch the picker too.
    // Stop here with the reason; placeDemoTrade looks once more directly before its click.
    const expiryReason = expiryChangedReason();
    if (expiryReason) {
      stopBot(expiryReason);
      return;
    }
    const clicked = placeDemoTrade(direction, amount, { allowProofMartingale: true, botInternal: true });
    if (!clicked) {
      state.botInTrade = false;
      const why = String(state.lastTradeStatus || '');
      stopBot(expiryChangedReason() || (/^blocked: /.test(why) ? why.replace('blocked', 'stopped') : 'stopped: trade click blocked'));
      return;
    }
    const executedAmount = Number(state.lastPlacedAmount) || amount;
    state.lastDirection = direction;
    state.botMode = botModeName();
    state.botBalanceBeforeTrade = balanceBefore;
    state.botPendingAmount = executedAmount;
    state.lastTradeStatus = `bot placed ${direction.toUpperCase()} for $${executedAmount}; confirming open`;
    persistBotState('confirming');
    post();
    waitForTradeOpen(balanceBefore, executedAmount);
  }

  async function startDemoMartingale() {
    scan();
    if (!canTradeCurrentAccount()) {
      state.lastTradeStatus = `blocked: account mode not confirmed (${state.demoMode})`;
      post();
      return false;
    }
    if (state.botRunning) {
      state.lastTradeStatus = 'bot already running';
      post();
      return true;
    }
    botGeneration += 1;
    const generation = botGeneration;
    if (!(await ensureTradeAccess())) {
      return false;
    }
    if (generation !== botGeneration) return false;
    state.botRunning = true;
    state.botMode = botModeName();
    state.martingaleStep = 0;
    state.nextAmount = Math.max(1, Number(state.settings.startAmount) || 1);
    state.tradesCount = 0;
    state.runTotals = { account: state.demoMode === 'real' ? 'Real' : 'Demo' };
    aiLoadingSince = null;
    state.aiSkipStreak = 0;
    state.unknownResultStreak = 0;
    state.confirmedExpirySeconds = null;
    state.lastBotError = null;
    state.botPayoutSwitchOpenAttempted = false;
    state.botTradesRemaining = Math.max(0, Math.min(100, Number(state.settings.maxProofTrades) || 0));
    state.lastTradeStatus = state.botTradesRemaining > 0
      ? `bot started: ${state.settings.strategy}, ${accountModeLabel()}, max ${state.botTradesRemaining} trades`
      : `bot started: ${state.settings.strategy}, running until stopped`;
    persistBotState('started');
    post();
    return await runBotTradeSafe('start', generation);
  }

  async function runBotTradeSafe(phase = 'scheduled-trade', generation = botGeneration) {
    try {
      await runBotTrade(generation);
      return true;
    } catch (error) {
      if (generation !== botGeneration) {
        console.warn('[Avalisa Webapp] Ignored an error from a cancelled bot cycle:', error);
        return false;
      }
      handleBotError(error, phase);
      return false;
    }
  }

  function scheduleRunBotTrade() {
    runBotTradeSafe('scheduled-trade');
  }

  async function placeTrade(direction, amount) {
    if (!(await ensureTradeAccess())) return false;
    await prepareAmountAsync(amount);
    const placed = placeDemoTrade(direction, amount);
    if (placed) incrementTradeUsage();
    return placed;
  }

  function setSettings(options) {
    if (options && typeof options.settings === 'object') {
      const next = { ...state.settings, ...options.settings };
      next.strategy = ['martingale', 'ai'].includes(next.strategy) ? next.strategy : 'martingale';
      next.direction = ['alternating', 'call', 'put', 'candle'].includes(next.direction) ? next.direction : 'alternating';
      next.timeframe = TF_TO_SECONDS[next.timeframe] ? next.timeframe : 'S30';
      next.intensity = ['low', 'mid', 'high'].includes(next.intensity) ? next.intensity : 'low';
      next.aiPairMode = ['auto', 'current'].includes(next.aiPairMode) ? next.aiPairMode : 'current';
      next.payoutAction = ['off', 'stop', 'switch'].includes(next.payoutAction) ? next.payoutAction : 'switch';
      next.startAmount = Math.max(1, Number(next.startAmount) || 1);
      next.martingaleMultiplier = Math.max(1, Number(next.martingaleMultiplier) || 2);
      next.delaySeconds = Math.max(0, Number(next.delaySeconds) || 0);
      next.maxProofTrades = Math.max(0, Math.min(100, Number(next.maxProofTrades) || 0));
      next.maxProofAmount = Math.max(1, Number(next.maxProofAmount) || 64);
      next.mobileAmountFallback = ['hold-start', 'stop'].includes(next.mobileAmountFallback) ? next.mobileAmountFallback : 'hold-start';
      state.settings = next;
      state.nextAmount = state.botRunning ? state.nextAmount : next.startAmount;
      state.pairScanEnabled = next.aiPairMode === 'auto';
      state.lastTradeStatus = 'settings updated';
    }
    if (options && Object.prototype.hasOwnProperty.call(options, 'pairScanEnabled')) {
      state.pairScanEnabled = options.pairScanEnabled === true;
      state.settings.aiPairMode = state.pairScanEnabled ? 'auto' : 'current';
      state.lastTradeStatus = state.pairScanEnabled
        ? 'setting: auto pair scan enabled'
        : 'setting: single visible pair mode enabled';
    }
    scan();
    return statusPayload();
  }

  // Two ways in. The app shells inject this file at document start, so wrapping the
  // WebSocket constructor catches PO's socket as it is created. The website's phone
  // loader runs it after PO has loaded — the socket already exists, and PO's socket
  // library holds its own reference to the native constructor — so a late start adopts
  // the live socket the next time PO sends on it (its heartbeat does within seconds).
  const lateStart = document.readyState !== 'loading';

  function attachSocket(ws) {
    if (!ws || ws.__avalisaAttached) return ws;
    ws.__avalisaAttached = true;
    ws.addEventListener('message', event => {
      if (typeof event.data === 'string') {
        parseSocketMessage(event.data);
        post();
      } else if (event.data instanceof Blob) {
        event.data.text().then(text => {
          try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) {
              marketWs = ws;
              parsed.forEach(tick => Array.isArray(tick) && tick.length >= 3 && ingestTick(tick[0], tick[1], tick[2]));
              state.tickSeen = true;
            } else {
              seedHistory(parsed);
            }
            post();
          } catch (_) {}
        });
      } else if (event.data instanceof ArrayBuffer) {
        try {
          const textData = new TextDecoder().decode(event.data);
          const parsed = JSON.parse(textData);
          if (Array.isArray(parsed)) {
            marketWs = ws;
            parsed.forEach(tick => Array.isArray(tick) && tick.length >= 3 && ingestTick(tick[0], tick[1], tick[2]));
            state.tickSeen = true;
          } else {
            seedHistory(parsed);
          }
          post();
        } catch (_) {}
      }
    });
    return ws;
  }

  try {
    const NativeWS = window.WebSocket;
    if (lateStart) {
      const nativeProtoSend = NativeWS.prototype.send;
      NativeWS.prototype.send = function (data) {
        attachSocket(this);
        captureOutgoingSend(data, this);
        return nativeProtoSend.call(this, data);
      };
    }
    function AvalisaProofWebSocket(url, protocols) {
      const ws = protocols ? new NativeWS(url, protocols) : new NativeWS(url);
      attachSocket(ws);
      if (!lateStart) {
        const nativeSend = ws.send.bind(ws);
        ws.send = function (data) {
          captureOutgoingSend(data, ws);
          return nativeSend(data);
        };
      }
      return ws;
    }
    AvalisaProofWebSocket.prototype = NativeWS.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(key => {
      Object.defineProperty(AvalisaProofWebSocket, key, { value: NativeWS[key] });
    });
    Object.defineProperty(window, 'WebSocket', {
      value: AvalisaProofWebSocket,
      writable: false,
      configurable: false,
    });
  } catch (error) {
    state.lastTradeStatus = `WebSocket hook failed: ${error && error.message ? error.message : error}`;
  }

  function updateHud() {
    const hudEl = document.getElementById('avalisa-proof-hud');
    if (hudEl) hudEl.remove();
  }

  window.AvalisaProof = {
    version: state.version,
    scan,
    snapshot,
    assessWebappReadiness,
    setSettings,
    placeDemoTrade: placeTrade,
    placeTrade,
    startDemoMartingale,
    startBot: startDemoMartingale,
    login,
    adoptSession,
    logout,
    checkLicense,
    stopBot,
    debugStopSafely: message => handleBotError(new Error(message || 'debug safe stop'), 'debug'),
    lastBotError: () => state.lastBotError,
    // QC surface: lets the expiry logic be exercised without placing a trade.
    debug: {
      state,
      applyTimeframe,
      parseDurationToSeconds,
      currentExpirySeconds,
      findDurationElement,
      classifyResult,
      requestedTradeTimeframe,
      inferBalanceAndMode,
      setAmountValue,
      prepareAmountAsync,
      placeDemoTrade,
      visibleAmountMatches,
    },
  };

  document.addEventListener('DOMContentLoaded', scan);
  window.addEventListener('load', scan);
  enforceMobileViewport();
  restoreAuth();
  checkLicense();
  const restoredBot = restoreBotState();
  window.setInterval(scan, 3000);
  if (restoredBot) {
    const restoredGeneration = botGeneration;
    window.setTimeout(() => {
      scan();
      if (restoredGeneration === botGeneration && state.botRunning && canTradeCurrentAccount()) scheduleRunBotTrade();
    }, 2500);
  }
  post();
})();
