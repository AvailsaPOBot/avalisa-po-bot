// The playable home page: a replay of the bot's Martingale on recorded Pocket Option
// demo prices. Pure functions only, so the numbers a visitor sees can be tested.

export const TRADES = 40;
export const BANK = 100;
export const PAYOUT = 0.92;
export const STAKES = [1, 2, 5, 10];
export const LIMITS = [0, 1, 2, 3, 4, 5];
export const LEAD = 34; // candles shown on the chart before the first trade
export const DATASET = 1; // public/play/candles-1.json. New prices = new file and number, so old links still replay.

const cents = (value) => Math.round(value * 100) / 100;

// One trade per 30-second candle. Direction alternates, as in the bot. A tie returns the stake.
// The run ends early when the balance cannot cover the next trade.
export function simulate(pair, at, stake, limit) {
  const trades = [];
  let balance = BANK;
  let low = BANK;
  let step = 0;
  let biggest = 0;
  let won = 0;
  let lost = 0;
  for (let i = 0; i < TRADES; i += 1) {
    const amount = stake * 2 ** step;
    if (amount > balance) return { trades, balance, low, biggest, won, lost, short: amount };
    const open = pair.d[(at + i) * 4];
    const close = pair.d[(at + i) * 4 + 3];
    const up = i % 2 === 0;
    const result = close === open ? 'tie' : (close > open) === up ? 'win' : 'loss';
    const change = result === 'tie' ? 0 : result === 'win' ? amount * PAYOUT : -amount;
    balance = cents(balance + change);
    low = Math.min(low, balance);
    biggest = Math.max(biggest, amount);
    if (result === 'win') won += 1;
    if (result === 'loss') lost += 1;
    trades.push({ up, amount, result, change, balance, step });
    if (result === 'win') step = 0;
    if (result === 'loss') step = step < limit ? step + 1 : 0;
  }
  return { trades, balance, low, biggest, won, lost, short: 0 };
}

// What is left of a run the visitor stopped after `count` trades.
export function cutRun(run, count) {
  const trades = run.trades.slice(0, count);
  return {
    trades,
    balance: trades.length ? trades[trades.length - 1].balance : BANK,
    low: Math.min(BANK, ...trades.map((t) => t.balance)),
    biggest: Math.max(0, ...trades.map((t) => t.amount)),
    won: trades.filter((t) => t.result === 'win').length,
    lost: trades.filter((t) => t.result === 'loss').length,
    short: 0,
    stopped: true,
  };
}

const lastStart = (pair) => pair.n - TRADES - 1;

// Always random. Never choose a start because it looks good.
export function randomStart(pairs, random = Math.random) {
  const p = Math.floor(random() * pairs.length);
  return { p, at: LEAD + Math.floor(random() * (lastStart(pairs[p]) - LEAD)) };
}

// Out of 100 runs, how many fell to half the balance or lower, for each limit.
export function halfLost(pairs, stake) {
  const runs = 400;
  return LIMITS.map((limit) => {
    let hit = 0;
    for (let i = 0; i < runs; i += 1) {
      const pair = pairs[i % pairs.length];
      const at = LEAD + ((i * 7919) % (lastStart(pair) - LEAD));
      if (simulate(pair, at, stake, limit).low <= BANK / 2) hit += 1;
    }
    return (hit * 100) / runs;
  });
}

export const ladder = (stake, limit) => Array.from({ length: limit + 1 }, (_, i) => stake * 2 ** i);

export function usd(value) {
  const size = Math.abs(value);
  const text = Number.isInteger(cents(size)) ? size.toFixed(0) : size.toFixed(2);
  return `${value < 0 ? '−$' : '$'}${text}`;
}

// A sent run: /run/<dataset>-<pair>-<start>-<first trade>-<limit>
export const runPath = ({ p, at, stake, limit }) => `/run/${DATASET}-${p}-${at}-${stake}-${limit}`;

export function parseRunPath(pathname, pairs) {
  const match = /^\/run\/(\d+)-(\d+)-(\d+)-(\d+)-(\d)\/?$/.exec(pathname || '');
  if (!match) return null;
  const [dataset, p, at, stake, limit] = match.slice(1).map(Number);
  const pair = pairs[p];
  if (dataset !== DATASET || !pair || at < LEAD || at > lastStart(pair)) return null;
  if (!STAKES.includes(stake) || !LIMITS.includes(limit)) return null;
  return { p, at, stake, limit };
}

export function shareText(run, pairName, limit) {
  const cap = limit === 0 ? 'never double' : limit === 1 ? 'double once' : `double ${limit} times`;
  return `Avalisa practice replay on recorded ${pairName} prices: ${run.won} won, ${run.lost} lost, $100 ended at ${usd(run.balance)}. Limit: ${cap}. Play the same prices with your own limit:`;
}

export function candle(pair, index) {
  const scale = 10 ** pair.dec;
  const read = (n) => (pair.base + pair.d[index * 4 + n]) / scale;
  return { o: read(0), h: read(1), l: read(2), c: read(3) };
}
