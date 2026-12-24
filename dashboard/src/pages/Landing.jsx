import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowRight } from 'lucide-react';
import Navbar from '../components/Navbar';
import { useAuth } from '../hooks/useAuth';
import { usePageMeta } from '../hooks/usePageMeta';
import { usePhoneLike } from '../lib/device';
import { AFFILIATE_LINK } from '../lib/affiliate';
import { trackPlay } from '../lib/funnel';
import { SITE_ORIGIN } from '../lib/site';
import { usePlay } from './play/usePlay';
import { BANK, LIMITS, PAYOUT, STAKES, TRADES, ladder, runPath, shareText, usd } from './play/sim';
import { LIMIT_COLORS } from './play/draw';
import '../styles/home.css';
import '../styles/play.css';

// The promo code the affiliate link applies (promoCodeConsistency.test.jsx keeps the two in sync).
const AFFILIATE_PROMO_CODE = 'WELCOME50'; // eslint-disable-line no-unused-vars
const SUPPORT_EMAIL = 'avalisapobot@gmail.com';

// Hero copy. landingLeadsWithFree.test.jsx guards this block: it must lead with the free Demo
// and make no outcome claim.
const HERO = {
  title: 'Press Start and watch me trade.',
  sub: 'I’m Avalisa, a bot for Pocket Option. Set my limit and watch 40 trades on real recorded prices. No sign-up.',
  cta: 'Start 10 free Demo trades',
  // Phone visitors go straight to the phone setup: it runs the same 10 free Demo trades with no signup.
  phoneCta: 'Start on this phone',
  phoneSub: '10 free Demo trades in Safari or Chrome. No app to install.',
};
// hero-copy-end
const RISK = 'Trading involves risk. Start on a demo account.';

const STEPS = [
  ['Add me to your browser', 'A Chrome extension on a computer, a bookmark on a phone. No app store.'],
  ['Open Pocket Option and set my limit', 'You log in yourself. I never ask for that password.'],
  ['Press Start on their demo account', '10 Martingale trades are free. Stop me whenever you want.'],
];

const limitName = (limit) => (limit === 0 ? 'Never double' : limit === 1 ? 'Double once' : `Double ${limit} times`);
const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const moment = (seconds) => new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

function Choice({ label, options, value, format, onPick }) {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div>{options.map((option) => (
        <button type="button" key={option} aria-pressed={option === value} onClick={() => onPick(option)}>{format(option)}</button>
      ))}</div>
    </fieldset>
  );
}

function status(g, pair) {
  if (g.prices === 'failed') return 'The prices did not load. Reload to try again.';
  if (g.mode === 'run') return `Trading ${pair.pair}`;
  if (g.mode === 'set') return `Practice balance ${usd(BANK)}`;
  const change = g.run.balance - BANK;
  if (Math.abs(change) < 0.005) return 'Finished level';
  return `Finished ${usd(Math.abs(change))} ${change > 0 ? 'up' : 'down'}`;
}

function endNote(run) {
  if (run.stopped) return 'You stopped me here.';
  if (run.short) return `I stopped early. The next trade was ${usd(run.short)} and the balance could not cover it.`;
  return '';
}

const say = (text, options) => toast(text, { position: 'bottom-center', ...options });

export default function Landing() {
  usePageMeta({ title: 'Free Demo | Avalisa PO Bot for Pocket Option', description: 'Watch Avalisa trade recorded Pocket Option prices, set your own limit, then start with 10 free Demo trades.', path: '/' });
  const { user } = useAuth();
  const phone = usePhoneLike();
  const startHref = phone ? '/webapp' : user ? '/dashboard' : '/register';
  const startLabel = phone ? HERO.phoneCta : HERO.cta;
  const [showSticky, setShowSticky] = useState(false);
  const { g, refs, pair, pairs, compared, odds, start, finish, reset, choose, revealed } = usePlay({
    onReceived: () => say('A run was sent to you. Press Start to play the same prices.'),
  });

  useEffect(() => {
    const onScroll = () => setShowSticky(window.scrollY > 700);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const { mode, run, done, stake, limit } = g;
  const trade = mode === 'run' ? run.trades[done] : null;
  const amount = trade ? trade.amount : stake;
  const balance = run && done ? run.trades[done - 1].balance : BANK;
  const steps = ladder(stake, limit);
  const total = steps.reduce((sum, value) => sum + value, 0);
  const note = mode === 'end' ? endNote(run) : '';
  const win = `+$${(amount * PAYOUT).toFixed(2)}`;

  const again = () => start();
  const watchLimit = () => {
    document.getElementById('top')?.scrollIntoView();
    start({ same: true });
  };
  const pickLimit = (next) => { if (!choose({ limit: next })) say('Let this run finish first.'); };
  const send = async () => {
    const text = shareText(run, pair.pair, limit);
    const url = `${SITE_ORIGIN}${runPath(g)}`;
    trackPlay('send');
    if (phone && navigator.share) {
      try { await navigator.share({ text, url }); } catch { /* closed the share sheet */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      say('Copied. Paste it to a friend.');
    } catch { say(`${text} ${url}`, { duration: 12000 }); }
  };

  return (
    <div className="play">
      <main>
        <section className="hero" id="top" ref={refs.hero} aria-labelledby="hero-title">
          <canvas className="satin" ref={refs.satin} aria-hidden="true" />
          <div className="her" ref={refs.her}>
            <img src="/play/avalisa-still.webp" alt="Avalisa, the Avalisa PO Bot mascot, in a champagne satin dress" width="738" height="1362" fetchPriority="high" decoding="async" />
            <canvas ref={refs.film} aria-hidden="true" />
          </div>
          <div className="hero-main">
            <Navbar />
            <div className="lead">
              <h1 id="hero-title">{HERO.title}</h1>
              <div className="lead-copy">
                <p>{HERO.sub}</p>
                <Link className="lead-cta" to={startHref}>{startLabel} <ArrowRight size={17} aria-hidden="true" /></Link>
                {!phone && <p className="lead-note">{RISK}</p>}
              </div>
            </div>

            <div className="stage">
              <div className="screen">
                <div className="po-phone-head" aria-hidden="true"><span>{usd(balance)}</span></div>
                <img className="po" src="/play/po-desktop.jpg" alt="The Pocket Option demo page" width="2160" height="1290" />
                <span className="on-po on-time">00:00:30</span>
                <span className="on-po on-amount">{amount}</span>
                <span className="on-po on-win">{win}</span>
                <span className="on-po on-balance">{usd(balance)}</span>
                <i className="press press-buy" ref={refs.buy} /><i className="press press-sell" ref={refs.sell} />
                <canvas className="chart" ref={refs.chart} role="img" aria-label={pair ? `Recorded ${pair.pair} prices with the bot’s trades marked` : 'Recorded prices'} />
                {mode !== 'run' && <button type="button" className="fill big-start" onClick={again}>{mode === 'end' ? 'Run again' : 'Start'}</button>}
              </div>

              <section className="bot" aria-label="Avalisa bot panel">
                <div className="bot-head">
                  <img src="/play/face.webp" alt="" width="46" height="46" />
                  <div><b>Avalisa</b><span role="status">{status(g, pair)}</span></div>
                </div>
                {mode === 'set' && (
                  <>
                    <Choice label="First trade" options={STAKES} value={stake} format={(v) => `$${v}`} onPick={(v) => choose({ stake: v })} />
                    <Choice label="Most times to double after a loss" options={LIMITS} value={limit} format={String} onPick={(v) => choose({ limit: v })} />
                  </>
                )}
                {mode !== 'end' && (
                  <ol className="ladder" aria-hidden="true">
                    {steps.map((value, i) => {
                      const on = mode === 'set' || trade?.step === i;
                      const shown = on && trade && revealed ? trade.result : '';
                      return <li key={value} className={`${on ? 'is-on' : ''} ${shown}`} style={{ '--h': `${Math.max(5, (value / steps[steps.length - 1]) * 58)}px` }}>${value}</li>;
                    })}
                  </ol>
                )}
                {mode === 'set' && <p className="cost">If every one of these loses, it costs <b>{usd(total)}</b>. Then I start again at ${stake}.</p>}
                {mode === 'run' && (
                  <dl className="numbers">
                    <div><dt>Balance</dt><dd>{usd(balance)}</dd></div>
                    <div><dt>Trade</dt><dd>{Math.min(done + 1, TRADES)} of {TRADES}</dd></div>
                  </dl>
                )}
                {mode === 'end' && (
                  <dl className="numbers">
                    <div><dt>Ended at</dt><dd>{usd(run.balance)}</dd></div>
                    <div><dt>Won and lost</dt><dd>{run.won} and {run.lost}</dd></div>
                    <div><dt>Lowest point</dt><dd>{usd(run.low)}</dd></div>
                    <div><dt>Biggest trade</dt><dd>{usd(run.biggest)}</dd></div>
                  </dl>
                )}
                {note && <p className="cost">{note}</p>}
                {mode !== 'set' && <div className="dots" aria-hidden="true">{Array.from({ length: TRADES }, (_, i) => <i key={i} className={i < done ? run.trades[i]?.result : ''} />)}</div>}
                <div className="bot-actions">
                  {mode === 'set' && <button type="button" className="fill wide" onClick={again} disabled={g.prices !== 'ready'}>Start</button>}
                  {mode === 'run' && <div className="pair"><button type="button" className="outline" onClick={() => finish(true)}>Stop</button><button type="button" className="outline" onClick={() => finish()}>Skip to end</button></div>}
                  {mode === 'end' && (
                    <>
                      <button type="button" className="fill wide" onClick={again}>Run again on new prices</button>
                      <div className="pair"><button type="button" className="outline" onClick={() => reset()}>Change limit</button><button type="button" className="outline" onClick={send} disabled={!run.trades.length}>Send this run</button></div>
                      <Link className="to-demo" to={startHref} onClick={() => trackPlay('demo')}>Try it on Pocket Option’s demo, free</Link>
                    </>
                  )}
                </div>
              </section>
            </div>
            {phone && <p className="lead-note">{HERO.phoneSub} {RISK}</p>}
            <p className="source">
              {pair ? `${pair.pair}, recorded from Pocket Option’s public demo on ${moment(pair.start + g.at * 30)} UTC and replayed faster. Each trade lasts one 30-second candle at a 92% payout. The starting point is picked at random.` : 'Loading recorded prices…'}
            </p>
          </div>
        </section>

        <section className="band dark" id="controls" aria-labelledby="limits-title">
          <div className="wrap">
            <div className="band-top">
              <h2 id="limits-title">Same prices, different limit</h2>
              <p>These are the 40 trades from the screen above, played again under every limit. Pick a line to see it. The limit is the setting that matters most, so I show it before you start.</p>
            </div>
            <canvas className="balance-lines" ref={refs.limits} role="img" aria-label="Balance through 40 trades for each doubling limit" />
            <div className="limits">
              <div className="limit limit-head" aria-hidden="true"><span>Limit</span><span>Ended at</span><span>Lowest point</span><span>Biggest trade</span><span>Runs that lost half the balance or more</span></div>
              {compared.map((result, i) => (
                <button type="button" className="limit" key={i} aria-pressed={i === limit} onClick={() => pickLimit(i)}>
                  <b><s style={{ background: LIMIT_COLORS[i] }} />{limitName(i)}</b>
                  <span data-label="Ended at">{usd(result.balance)}{result.short ? ', ran out' : ''}</span>
                  <span data-label="Lowest">{usd(result.low)}</span>
                  <span data-label="Biggest trade">{usd(result.biggest)}</span>
                  <span className="odds" data-label="Lost half or more"><i style={{ '--w': `${odds[i]}%` }} />{odds[i] > 0 && odds[i] < 1 ? 'under 1' : Math.round(odds[i])} in 100</span>
                </button>
              ))}
            </div>
            <div className="band-actions">
              <button type="button" className="fill" onClick={watchLimit}>Watch this limit</button>
              <button type="button" className="outline" onClick={() => reset(true)}>Try other prices</button>
            </div>
            <p className="small">First trade ${stake}, practice balance {usd(BANK)}, {TRADES} trades. The last column replays 400 starting points spread across all the recorded prices. Past prices do not tell you what comes next.</p>
          </div>
        </section>

        <section className="on-phone" id="phone" aria-labelledby="phone-title">
          <span id="how" /><span id="how-it-works" /><span id="webapp" />
          <div className="on-phone-copy">
            <h2 id="phone-title">Your run, on your phone</h2>
            <p>I open inside Pocket Option in Safari or Chrome. This phone is playing the same run as the big screen.</p>
            <ol>{STEPS.map(([title, copy]) => <li key={title}><b>{title}</b><span>{copy}</span></li>)}</ol>
            <div className="band-actions"><Link className="ink" to="/webapp">Open phone setup</Link><Link className="plain" to="/guide">Open the setup guide</Link></div>
          </div>
          <div className="phone">
            <img src="/play/po-phone.jpg" alt="Pocket Option on a phone with Avalisa’s bar above Buy and Sell" width="780" height="1688" loading="lazy" />
            <span className="on-phone-po pp-balance">{usd(balance)}</span><span className="on-phone-po pp-time">00:00:30</span><span className="on-phone-po pp-amount">{amount}</span>
            <span className="on-phone-po pp-payout">${(amount * (1 + PAYOUT)).toFixed(2)}</span><span className="on-phone-po pp-win">{win}</span>
            <canvas ref={refs.phone} aria-hidden="true" />
            <div className="phone-bot">
              <img src="/play/face.webp" alt="" width="38" height="38" />
              <div><b>{mode === 'run' ? `Trade ${Math.min(done + 1, TRADES)} of ${TRADES}` : 'Avalisa'}</b><span>{mode === 'set' ? `First trade $${stake}` : `Balance ${usd(balance)}`}</span></div>
              <button type="button" className="fill" aria-label={mode === 'run' ? 'Stop the run on the phone' : 'Start the run on the phone'} onClick={() => (mode === 'run' ? finish(true) : start())}>{mode === 'run' ? 'Stop' : 'Start'}</button>
            </div>
          </div>
          <img className="on-phone-her" src="/play/avalisa-phone.webp" alt="" loading="lazy" />
        </section>

        <section className="band pale" id="pricing" aria-labelledby="plans-title">
          <div className="wrap">
            <h2 id="plans-title">New to Pocket Option? Pro is free.</h2>
            <div className="plans">
              <article className="plan plan-free">
                <h3>Pro, through our link</h3><strong>Free</strong>
                <p>Open a new Pocket Option account through our link, then enter its ID in your Avalisa account. Pro starts once the partner system confirms it.</p>
                <a className="fill" href={AFFILIATE_LINK} target="_blank" rel="noreferrer">Open Pocket Option</a>
                <small>We may earn a commission.</small>
              </article>
              <article className="plan">
                <h3>Demo</h3><strong>$0</strong>
                <p>10 Martingale trades on a practice balance. No card.</p>
                <Link className="outline" to={startHref}>Start free Demo</Link>
              </article>
              <article className="plan">
                <h3>Basic</h3><strong>$69</strong><small>one payment</small>
                <p>Martingale with no trade limit.</p>
                <Link className="outline" to="/pricing#basic">View Basic</Link>
              </article>
              <article className="plan">
                <h3>Pro</h3><strong>$119</strong><small>one payment, or $29/month</small>
                <p>Everything in Basic. Avalisa Bot 4-rule mode is Pro.</p>
                <Link className="outline" to="/pricing#pro">View Pro</Link>
              </article>
            </div>
          </div>
        </section>

        <section className="band dark" id="faq" aria-labelledby="faq-title">
          <span id="trust" />
          <div className="wrap faq">
            <h2 id="faq-title">Before you ask</h2>
            <div>
              <details open><summary>Are the prices on this page real?</summary><p>Yes.{pairs.length > 0 && ` They were recorded from Pocket Option’s public demo between ${day(Math.min(...pairs.map((p) => p.start)))} and ${day(Math.max(...pairs.map((p) => p.start + p.n * 30)))}, on ${pairs.length} OTC pairs.`} The page picks a random starting point and never chooses a good one. The trades are a replay: nothing is sent to Pocket Option.</p></details>
              <details><summary>Will the bot make me money?</summary><p>Nobody can promise that, and I don’t. I place trades by your rules and stop at your limits. You can lose money, so start on the demo account.</p></details>
              <details><summary>Do you need my Pocket Option password?</summary><p>No. You log in to Pocket Option yourself, in your own browser.</p></details>
              <details><summary>What does doubling after a loss do?</summary><p>It is called Martingale. One win can recover the losses before it, but every loss makes the next trade twice as big. The limit decides when I go back to your first amount.</p></details>
              <details><summary>Can I talk to a person?</summary><p>Yes. Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and we will help you set up.</p></details>
            </div>
          </div>
          <p className="wrap independent">Avalisa PO Bot is an independent tool, not made by Pocket Option. {RISK} You can lose money.</p>
        </section>
      </main>
      {showSticky && <div className="home-sticky"><span>10 free Demo trades · No card</span><Link to={startHref}>{phone ? 'Phone setup' : 'Start free Demo'} <ArrowRight size={16} /></Link></div>}
    </div>
  );
}
