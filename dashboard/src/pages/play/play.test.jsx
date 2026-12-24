import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from '../Landing';
import { trackPlay } from '../../lib/funnel';
import { RUN_PREVIEW, toRunPage } from '../../../scripts/sent-run-page.mjs';
import { BANK, LEAD, TRADES, halfLost, parseRunPath, randomStart, runPath, shareText, simulate } from './sim';

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));
vi.mock('../../lib/funnel', () => ({ trackPlay: vi.fn() }));

const dashboard = path.resolve(__dirname, '../../..');
const pairs = JSON.parse(fs.readFileSync(path.join(dashboard, 'public/play/candles-1.json'), 'utf8'));
// Every candle rises (1) or falls (-1): alternating Buy and Sell then win and lose in turn.
const flat = (step) => ({ pair: 'TEST', dec: 2, base: 0, start: 0, n: 200, d: Array.from({ length: 200 }, () => [0, 1, -1, step]).flat() });

describe('the replay maths', () => {
  test('wins pay 92%, a loss doubles the next trade, a win resets it', () => {
    const run = simulate(flat(1), LEAD, 1, 2); // Buy wins $1; Sell loses $1; Buy wins $2; Sell loses $1...
    expect(run.trades.slice(0, 4).map((t) => [t.result, t.amount, t.balance])).toEqual([
      ['win', 1, 100.92], ['loss', 1, 99.92], ['win', 2, 101.76], ['loss', 1, 100.76],
    ]);
  });

  test('a tie returns the stake and changes nothing else', () => {
    const run = simulate(flat(0), LEAD, 5, 3);
    expect(run).toMatchObject({ balance: BANK, won: 0, lost: 0, biggest: 5 });
    expect(run.trades).toHaveLength(TRADES);
  });

  test('never passes the limit, and stops when the balance cannot cover the next trade', () => {
    let ranOut = 0;
    pairs.forEach((pair) => {
      for (let at = LEAD; at < pair.n - TRADES - 1; at += 37) {
        [0, 2, 5].forEach((limit) => {
          const run = simulate(pair, at, 10, limit);
          expect(run.biggest).toBeLessThanOrEqual(10 * 2 ** limit);
          expect(run.low).toBeGreaterThanOrEqual(0);
          if (run.short) { ranOut += 1; expect(run.short).toBeGreaterThan(run.balance); }
        });
      }
    });
    expect(ranOut).toBeGreaterThan(0);
  });

  test('the recorded prices do not flatter the bot: the average run ends below its start', () => {
    const ends = pairs.flatMap((pair) => Array.from({ length: 44 }, (_, i) => simulate(pair, LEAD + i * 40, 1, 2).balance));
    expect(ends.reduce((a, b) => a + b, 0) / ends.length).toBeLessThan(BANK);
  });

  test('a higher limit loses half the balance more often', () => {
    const odds = halfLost(pairs, 1);
    expect(odds[5]).toBeGreaterThan(odds[2]);
  });

  test('random starts always leave room for a whole run', () => {
    [0, 0.5, 0.999999].forEach((r) => {
      const { p, at } = randomStart(pairs, () => r);
      expect(at).toBeGreaterThanOrEqual(LEAD);
      expect(at + TRADES).toBeLessThan(pairs[p].n);
    });
  });
});

describe('sending a run', () => {
  test('the link brings back the same prices and settings', () => {
    const sent = { p: 3, at: 512, stake: 5, limit: 4 };
    expect(parseRunPath(runPath(sent), pairs)).toEqual(sent);
  });

  test('a broken or made-up link is ignored', () => {
    ['/', '/run/', '/run/1-99-512-5-4', '/run/1-3-9999-5-4', '/run/1-3-512-7-4', '/run/1-3-512-5-9', '/run/2-3-512-5-4', '/run/x']
      .forEach((bad) => expect(parseRunPath(bad, pairs)).toBeNull());
  });

  test('the message calls it a practice replay and shows wins and losses', () => {
    const text = shareText({ won: 18, lost: 21, balance: 83.4 }, 'EUR/USD OTC', 2);
    expect(text).toContain('practice replay');
    expect(text).toContain('18 won, 21 lost, $100 ended at $83.40');
  });

  test('chat apps get the run picture, and it exists at the declared size', () => {
    const html = toRunPage(fs.readFileSync(path.join(dashboard, 'index.html'), 'utf8'));
    expect(html).toContain(`property="og:image" content="${RUN_PREVIEW.image}"`);
    expect(html).toContain(`property="og:title" content="${RUN_PREVIEW.title}"`);
    expect(html).not.toContain('og:url');
    expect(`${RUN_PREVIEW.title} ${RUN_PREVIEW.description}`).not.toMatch(/profit|guarantee|win rate|earn/i);
    const png = fs.readFileSync(path.join(dashboard, 'public', new URL(RUN_PREVIEW.image).pathname));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    const { rewrites } = JSON.parse(fs.readFileSync(path.join(dashboard, 'vercel.json'), 'utf8'));
    expect(rewrites[0]).toEqual({ source: '/run/:code', destination: '/run.html' });
  });
});

describe('playing on the page', () => {
  const panel = () => within(screen.getByRole('region', { name: 'Avalisa bot panel' }));
  const open = async (url = '/') => {
    window.history.pushState({}, '', url);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => pairs }));
    render(<MemoryRouter><Landing /></MemoryRouter>);
    await waitFor(() => expect(panel().getByRole('button', { name: 'Start' })).toBeEnabled());
  };
  beforeEach(() => trackPlay.mockClear());
  afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, '', '/'); });

  test('shows what a losing run costs before Start', async () => {
    await open();
    expect(panel().getByText('$7')).toBeInTheDocument();
    fireEvent.click(panel().getByRole('button', { name: '5' }));
    expect(panel().getByText('$63')).toBeInTheDocument();
  });

  test('a sent run plays to the same end, and every step is counted once', async () => {
    await open('/run/1-0-900-1-2');
    const expected = simulate(pairs[0], 900, 1, 2);
    fireEvent.click(panel().getByRole('button', { name: 'Start' }));
    fireEvent.click(panel().getByRole('button', { name: 'Skip to end' }));
    expect(panel().getByText(`$${expected.balance.toFixed(2)}`)).toBeInTheDocument();
    expect(panel().getByText(`${expected.won} and ${expected.lost}`)).toBeInTheDocument();
    fireEvent.click(panel().getByRole('link', { name: /try it on pocket option’s demo/i }));
    expect(trackPlay.mock.calls.map(([event]) => event)).toEqual(['open', 'start', 'finish', 'demo']);
  });

  test('copying a run gives a working link', async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await open('/run/1-0-900-1-2');
    fireEvent.click(panel().getByRole('button', { name: 'Start' }));
    fireEvent.click(panel().getByRole('button', { name: 'Skip to end' }));
    fireEvent.click(panel().getByRole('button', { name: 'Send this run' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toMatch(/https:\/\/avalisabot\.vercel\.app\/run\/1-0-900-1-2$/);
  });

  test('Stop ends the run early, and picking another limit keeps the same prices', async () => {
    await open('/run/1-0-900-1-2');
    fireEvent.click(panel().getByRole('button', { name: 'Start' }));
    fireEvent.click(panel().getByRole('button', { name: 'Stop' }));
    expect(panel().getByText('You stopped me here.')).toBeInTheDocument();
    expect(panel().getByRole('button', { name: 'Send this run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^double 4 times/i }));
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: 'Watch this limit' }));
    fireEvent.click(panel().getByRole('button', { name: 'Skip to end' }));
    const expected = simulate(pairs[0], 900, 1, 4);
    expect(panel().getByText(`${expected.won} and ${expected.lost}`)).toBeInTheDocument();
  });

  test('says so when the prices do not load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<MemoryRouter><Landing /></MemoryRouter>);
    expect(await screen.findByText('The prices did not load. Reload to try again.')).toBeInTheDocument();
    expect(panel().getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});
