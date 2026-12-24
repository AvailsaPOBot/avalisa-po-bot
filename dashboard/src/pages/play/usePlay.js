// State and animation loop for the playable home page. The game lives in a ref because the
// canvases read it every frame; `render` repaints React only when something visible changes.
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { trackPlay } from '../../lib/funnel';
import { DATASET, LIMITS, cutRun, halfLost, parseRunPath, randomStart, simulate } from './sim';
import { drawChart, drawLimits, flashText } from './draw';
import { createFilm, createSatin } from './scene';

const TRADE_MS = 520;
const REVEAL = 0.86; // share of a trade after which its result shows

const media = (query) => { try { return Boolean(window.matchMedia?.(query)?.matches); } catch { return false; } };
const nowMs = () => performance.now();

export function usePlay({ onReceived } = {}) {
  const game = useRef(null);
  if (!game.current) game.current = { p: 0, at: 0, stake: 1, limit: 2, mode: 'set', run: null, done: 0, progress: 0, flash: null, linesAt: 0, prices: 'loading' };
  const g = game.current;
  const pairs = useRef([]);
  const refs = { hero: useRef(null), satin: useRef(null), her: useRef(null), film: useRef(null), chart: useRef(null), limits: useRef(null), phone: useRef(null), buy: useRef(null), sell: useRef(null) };
  const scene = useRef({});
  const [version, render] = useReducer((n) => n + 1, 0);
  const received = useRef(onReceived);
  received.current = onReceived;

  // Everything derived from the recorded prices, recomputed only when the settings change.
  const ready = g.prices === 'ready';
  const compared = useMemo(
    () => (ready ? LIMITS.map((limit) => simulate(pairs.current[g.p], g.at, g.stake, limit)) : []),
    [ready, g.p, g.at, g.stake],
  );
  const odds = useMemo(() => (ready ? halfLost(pairs.current, g.stake) : []), [ready, g.stake]);
  const lines = useRef([]);
  lines.current = compared;

  const press = () => {
    const trade = g.run?.trades[g.done];
    const button = trade && refs[trade.up ? 'buy' : 'sell'].current;
    button?.animate?.([{ opacity: 1, transform: 'scale(.94)' }, { opacity: 0, transform: 'scale(1.12)' }], { duration: 420, easing: 'ease-out' });
  };

  const finish = useCallback((stopped) => {
    if (g.mode !== 'run') return;
    if (stopped) g.run = cutRun(g.run, g.done);
    g.done = g.run.trades.length;
    g.progress = 0;
    g.flash = null;
    g.mode = 'end';
    scene.current.film?.back();
    if (!stopped) trackPlay('finish');
    render();
  }, [g]);

  // A finished run starts again on new random prices, unless the visitor asked for the same ones.
  const start = useCallback(({ same = false } = {}) => {
    if (!pairs.current.length || g.mode === 'run') return;
    if (g.mode === 'end' && !same) Object.assign(g, randomStart(pairs.current));
    g.run = simulate(pairs.current[g.p], g.at, g.stake, g.limit);
    g.done = 0;
    g.progress = 0;
    g.mode = 'run';
    g.linesAt = nowMs();
    scene.current.film?.away();
    trackPlay('start');
    render();
    press();
    if (media('(prefers-reduced-motion: reduce)')) finish();
  }, [g, finish]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = useCallback((fresh) => {
    if (g.mode === 'run') finish(true);
    if (fresh && pairs.current.length) Object.assign(g, randomStart(pairs.current));
    Object.assign(g, { run: null, done: 0, progress: 0, mode: 'set', linesAt: nowMs() });
    render();
  }, [g, finish]);

  const choose = useCallback((next) => {
    if (g.mode === 'run') return false;
    Object.assign(g, next, { run: null, done: 0, progress: 0, mode: 'set', linesAt: nowMs() });
    render();
    return true;
  }, [g]);

  // Recorded prices.
  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const response = await fetch(`/play/candles-${DATASET}.json`);
        const list = await response.json();
        if (!Array.isArray(list) || !list.length) throw new Error('no prices');
        if (gone) return;
        pairs.current = list;
        const sent = parseRunPath(window.location.pathname, list);
        Object.assign(g, sent || randomStart(list), { prices: 'ready', linesAt: nowMs() });
        if (sent) { trackPlay('open'); received.current?.(); }
      } catch {
        if (gone) return;
        g.prices = 'failed';
      }
      render();
    })();
    return () => { gone = true; };
  }, [g]);

  // Canvases. Skipped where there is no canvas (tests, very old browsers): the panel still works.
  useEffect(() => {
    const chart = refs.chart.current;
    if (!chart?.getContext?.('2d')) return undefined;
    const still = media('(prefers-reduced-motion: reduce)');
    const saver = Boolean(navigator.connection?.saveData);
    const s = scene.current;
    s.satin = createSatin(refs.satin.current, refs.hero.current);
    let timer = null;
    const loadFilm = () => {
      const small = media('(max-width: 1060px)');
      const canvas = refs.film.current;
      if (!canvas) return;
      canvas.width = small ? 400 : 738;
      canvas.height = small ? 738 : 1362;
      s.film = createFilm(canvas, small ? '/play/avalisa-turn-s.mp4' : '/play/avalisa-turn.mp4', (live) => refs.her.current?.classList.toggle('is-live', live));
      if (g.mode === 'run') s.film.away();
    };
    // The film is decoration: let the page and the prices load first.
    if (!still && !saver) timer = window.setTimeout(loadFilm, 900);

    const seen = new Set();
    const watched = [['hero', refs.hero.current], ['limits', refs.limits.current], ['phone', refs.phone.current]];
    const names = new Map(watched.map(([name, node]) => [node, name]));
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? seen.add(names.get(e.target)) : seen.delete(names.get(e.target))));
    });
    watched.forEach(([name, node]) => (observer ? node && observer.observe(node) : seen.add(name)));

    const mainScale = {};
    const phoneScale = {};
    let before = nowMs();
    let frame = 0;
    let satinDrawn = false;
    const tick = (now) => {
      const passed = Math.min(100, Math.max(0, now - before));
      before = now;
      if (g.mode === 'run') {
        const was = g.progress;
        g.progress += passed / TRADE_MS;
        const trade = g.run.trades[g.done];
        if (trade && was <= REVEAL && g.progress > REVEAL) {
          g.flash = { at: now, result: trade.result, text: flashText(trade) };
          s.satin.pulse(trade.result === 'win' ? 1 : trade.result === 'loss' ? -1 : 0, now);
          render();
        }
        if (g.progress >= 1.12) {
          g.done += 1;
          g.progress = 0;
          if (g.done >= g.run.trades.length) finish();
          else { render(); press(); }
        }
      }
      if (seen.has('hero')) {
        if (!still || !satinDrawn) { s.satin.draw(still ? 0 : now); satinDrawn = true; }
        s.film?.paint();
        drawChart(chart, g, pairs.current, mainScale, false);
      }
      if (seen.has('limits')) drawLimits(refs.limits.current, lines.current, g.limit, still ? 1 : Math.min(1, (now - g.linesAt) / 900));
      if (seen.has('phone')) drawChart(refs.phone.current, g, pairs.current, phoneScale, true);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      observer?.disconnect();
      s.satin?.stop();
      s.film?.stop();
      scene.current = {};
    };
  }, [g]); // eslint-disable-line react-hooks/exhaustive-deps

  return { g, version, refs, pair: pairs.current[g.p], pairs: pairs.current, compared, odds, start, finish, reset, choose, revealed: g.progress > REVEAL };
}
