// Canvas painting for the playable home page: the price chart and the limit comparison.
import { BANK, TRADES, candle, usd } from './sim';

export const LIMIT_COLORS = ['#8fa3d9', '#6fc7c2', '#e6bd9d', '#e9a13b', '#ec6a3c', '#f4402f'];
const UP = '#35b24a';
const DOWN = '#f4402f';
const TIE = '#8d95ad';
const resultColor = (result) => (result === 'win' ? UP : result === 'loss' ? DOWN : TIE);

function fit(canvas) {
  const box = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(box.width * dpr);
  const h = Math.round(box.height * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return [canvas.getContext('2d'), w, h, dpr];
}

function pill(c, x, y, w, h, r, color) {
  c.fillStyle = color;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

// `scale` keeps the eased price axis between frames; pass a fresh {} per canvas.
export function drawChart(canvas, game, pairs, scale, small) {
  const [c, W, H, d] = fit(canvas);
  if (!W || !pairs.length) return;
  const pair = pairs[game.p];
  const { run, done, progress } = game;
  const trading = game.mode === 'run';
  c.fillStyle = '#1b2035';
  c.fillRect(0, 0, W, H);

  const axis = 62 * d;
  const plot = W - axis;
  const narrow = plot / d < 420;
  const visible = small ? 20 : narrow ? 24 : 40;
  const gap = plot / (visible + 7);
  const ease = progress < 1 ? progress * progress * (3 - 2 * progress) : 1;
  const last = game.at + (game.mode === 'set' ? 0 : done) - 1 + (trading ? 1 : 0);

  const bars = [];
  for (let i = Math.max(0, last - visible - 1); i <= last && i < pair.n; i += 1) {
    const bar = { ...candle(pair, i), i };
    if (i === last && trading) {
      const close = bar.c;
      const grown = Math.min(1, progress * 1.6);
      bar.c = bar.o + (close - bar.o) * ease + Math.sin(progress * 11) * (1 - progress) * (bar.h - bar.l) * 0.3;
      bar.h = Math.max(bar.o, bar.c, bar.o + (bar.h - bar.o) * grown);
      bar.l = Math.min(bar.o, bar.c, bar.o + (bar.l - bar.o) * grown);
    }
    bars.push(bar);
  }
  if (!bars.length) return;

  let low = Math.min(...bars.map((b) => b.l));
  let high = Math.max(...bars.map((b) => b.h));
  const pad = (high - low) * 0.12 || 1e-6;
  low -= pad;
  high += pad;
  const follow = (from, to) => (from == null || Math.abs(from - to) > (high - low) * 3 ? to : from + (to - from) * 0.14);
  scale.low = follow(scale.low, low);
  scale.high = follow(scale.high, high);
  const top = H * (small ? 0.2 : 0.15);
  const bottom = H * (small ? 0.84 : 0.93);
  const Y = (v) => top + ((scale.high - v) / (scale.high - scale.low)) * (bottom - top);
  const X = (i) => plot - gap * 4 - (last - i) * gap - (trading ? gap * (Math.min(1, progress * 3) - 1) : 0);

  const last1 = bars[bars.length - 1];
  const priceY = Y(last1.c);
  c.font = `500 ${12 * d}px Archivo,sans-serif`;
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  c.lineWidth = d;
  for (let i = 0; i < 6; i += 1) {
    const value = scale.low + ((scale.high - scale.low) * (i + 0.5)) / 6;
    const y = Y(value);
    c.strokeStyle = 'rgba(255,255,255,.07)';
    c.beginPath(); c.moveTo(0, y); c.lineTo(plot, y); c.stroke();
    if (Math.abs(y - priceY) > 18 * d) {
      c.fillStyle = '#8e96b0';
      c.fillText(value.toFixed(pair.dec), plot + 6 * d, y);
    }
  }
  bars.forEach((b) => {
    const x = X(b.i);
    if (b.i % 8 === 0) {
      c.strokeStyle = 'rgba(255,255,255,.05)';
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke();
    }
    const width = gap * 0.64;
    c.fillStyle = b.c >= b.o ? UP : DOWN;
    c.fillRect(x - Math.max(1, gap * 0.06), Y(b.h), Math.max(2, gap * 0.12), Math.max(1, Y(b.l) - Y(b.h)));
    c.fillRect(x - width / 2, Math.min(Y(b.o), Y(b.c)), width, Math.max(2 * d, Math.abs(Y(b.c) - Y(b.o))));
  });
  if (run && game.mode !== 'set') {
    run.trades.slice(0, done).forEach((t, i) => {
      const x = X(game.at + i);
      if (x < 0) return;
      c.fillStyle = resultColor(t.result);
      c.beginPath();
      c.arc(x, Y(candle(pair, game.at + i).h) - 9 * d, Math.min(4 * d, gap * 0.22), 0, 7);
      c.fill();
    });
  }

  c.setLineDash([4 * d, 4 * d]);
  c.strokeStyle = 'rgba(200,210,240,.55)';
  c.beginPath(); c.moveTo(0, priceY); c.lineTo(plot, priceY); c.stroke();
  c.setLineDash([]);
  pill(c, plot + 2 * d, priceY - 11 * d, axis - 4 * d, 22 * d, 4 * d, '#4a6da6');
  c.fillStyle = '#fff';
  c.fillText(last1.c.toFixed(pair.dec), plot + 6 * d, priceY);

  const trade = trading && run.trades[done];
  if (trade) {
    const x = X(last);
    const y = Y(last1.o);
    const color = trade.up ? UP : DOWN;
    c.strokeStyle = color;
    c.lineWidth = 2 * d;
    c.beginPath(); c.moveTo(x, y); c.lineTo(plot, y); c.stroke();
    c.fillStyle = '#fff';
    c.beginPath(); c.arc(x, y, 5 * d, 0, 7); c.fill();
    const label = `${trade.up ? '▲ Buy' : '▼ Sell'} $${trade.amount}`;
    c.font = `700 ${14 * d}px Archivo,sans-serif`;
    const width = c.measureText(label).width + 20 * d;
    const bx = Math.max(2, x - width - gap);
    const by = Math.min(bottom - 20 * d, Math.max(top - 10 * d, y + (trade.up ? 18 : -46) * d));
    pill(c, bx, by, width, 28 * d, 7 * d, color);
    c.fillStyle = '#fff';
    c.fillText(label, bx + 10 * d, by + 15 * d);
  }

  const flash = game.flash;
  const age = flash ? (performance.now() - flash.at) / 850 : 1;
  if (age < 1) {
    c.globalAlpha = 1 - age * age;
    c.textAlign = 'center';
    c.font = `750 ${(small ? 26 : narrow ? 32 : 46) * d}px Archivo,sans-serif`;
    c.fillStyle = flash.result === 'win' ? '#58dc6e' : flash.result === 'loss' ? '#ff6a5b' : '#c4cbe0';
    c.fillText(flash.text, plot * (narrow ? 0.34 : 0.5), top + (bottom - top) * ((narrow ? 0.14 : 0.32) - age * 0.12));
    c.globalAlpha = 1;
    c.textAlign = 'left';
  }

  c.font = `600 ${14 * d}px Archivo,sans-serif`;
  const nameWidth = c.measureText(pair.pair).width + 22 * d;
  pill(c, 12 * d, 12 * d, nameWidth, 32 * d, 7 * d, '#2a3049');
  c.fillStyle = '#fff';
  c.fillText(pair.pair, 23 * d, 29 * d);
  c.fillStyle = '#58dc6e';
  c.fillText('92%', nameWidth + 22 * d, 29 * d);
}

// Balance through the same 40 trades, one line per limit. `part` 0..1 draws them in.
export function drawLimits(canvas, runs, picked, part) {
  const [c, W, H, d] = fit(canvas);
  if (!W || !runs.length) return;
  c.clearRect(0, 0, W, H);
  const left = 46 * d;
  const right = 12 * d;
  const all = runs.flatMap((r) => r.trades.map((t) => t.balance)).concat(BANK);
  let low = Math.min(...all);
  let high = Math.max(...all);
  const pad = (high - low) * 0.08 + 1;
  low -= pad;
  high += pad;
  const X = (i) => left + ((W - left - right) * i) / TRADES;
  const Y = (v) => 8 * d + ((H - 16 * d) * (high - v)) / (high - low);
  const steps = [1, 2, 5, 10, 20, 50, 100, 200];
  const step = steps.find((s) => (high - low) / s <= 6) || 500;
  c.font = `500 ${13 * d}px Archivo,sans-serif`;
  c.textBaseline = 'middle';
  c.lineWidth = d;
  for (let v = Math.ceil(low / step) * step; v < high; v += step) {
    c.strokeStyle = v === BANK ? 'rgba(251,234,221,.6)' : 'rgba(251,234,221,.13)';
    c.beginPath(); c.moveTo(left, Y(v)); c.lineTo(W - right, Y(v)); c.stroke();
    c.fillStyle = '#cfae98';
    c.fillText(`$${v}`, 0, Y(v));
  }
  const order = runs.map((_, i) => i).sort((a, b) => (a === picked) - (b === picked));
  order.forEach((limit) => {
    const { trades, short } = runs[limit];
    const on = limit === picked;
    const count = trades.length * part;
    let x = X(0);
    let y = Y(BANK);
    c.globalAlpha = on ? 1 : 0.55;
    c.strokeStyle = LIMIT_COLORS[limit];
    c.lineWidth = (on ? 5 : 2) * d;
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(x, y);
    for (let i = 0; i < count; i += 1) {
      const from = i ? trades[i - 1].balance : BANK;
      const share = Math.min(1, count - i);
      x = X(i + share);
      y = Y(from + (trades[i].balance - from) * share);
      c.lineTo(x, y);
    }
    c.stroke();
    if (on || short) {
      c.fillStyle = LIMIT_COLORS[limit];
      c.beginPath(); c.arc(x, y, (on ? 8 : 5) * d, 0, 7); c.fill();
    }
  });
  c.globalAlpha = 1;
}

export const flashText = (trade) => (trade.result === 'tie' ? 'Tie' : `${trade.change > 0 ? '+' : ''}${usd(trade.change)}`);
