/**
 * Avalisa PO Bot v2 - what a losing run costs, and what the last session did.
 * Display only: nothing here is read by the trading code.
 */
// >>> avalisa-run-summary (display only; the same block is in extension/runSummary.js and
// dashboard/public/webapp-bot/panel.js, and test/run-summary.test.js keeps the two identical)
var AvalisaRunSummary = (function () {
  function usd(value) {
    var n = Math.abs(Number(value) || 0), cents = Math.round(n * 100) / 100;
    return '$' + cents.toLocaleString('en-US', { minimumFractionDigits: cents % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function count(n, word) { return n + ' ' + word + (n === 1 ? '' : word === 'loss' ? 'es' : 's'); }
  function round(n) { return Math.round(n * 100) / 100; }

  // The stakes of one unbroken losing run, rounded exactly as the bot rounds them.
  // stopAt = the stake the bot refuses because it passes the phone version's limit.
  function losingRun(o) {
    var stake = Number(o.start) > 0 ? Number(o.start) : 1, mult = Number(o.mult) || 2;
    var endless = o.steps === 'infinite' || !(parseInt(o.steps, 10) >= 0);
    var trades = endless ? 40 : parseInt(o.steps, 10) + 1, stakes = [], stopAt = null;
    for (var i = 0; i < trades; i++) {
      if (i && o.cap && stake > o.cap) { stopAt = stake; break; }
      stakes.push(stake);
      stake = Number((stake * mult).toFixed(2));
    }
    return { stakes: stakes, stopAt: stopAt, endless: endless && stopAt === null };
  }
  function sum(list) { return round(list.reduce(function (a, b) { return a + b; }, 0)); }

  function cost(o) {
    var run = losingRun(o), total = sum(run.stakes), n = run.stakes.length;
    var balance = Number(o.balance) > 0 ? Number(o.balance) : null, covers = 0, spent = 0;
    if (balance !== null) while (covers < n && round(spent + run.stakes[covers]) <= balance) { spent = round(spent + run.stakes[covers]); covers++; }
    var runsOut = balance === null || covers === n ? '' : covers === 0
      ? 'Your ' + usd(balance) + ' does not cover the first trade.'
      : 'Your ' + usd(balance) + ' covers ' + count(covers, 'loss') + ' in a row (' + usd(spent) + '). The next trade needs ' + usd(run.stakes[covers]) + ', so the bot stops there.';
    if (run.endless) {
      return { value: 'No limit', warn: true, detail: (runsOut || count(5, 'loss') + ' in a row cost ' + usd(sum(run.stakes.slice(0, 5))) + ', 8 cost ' + usd(sum(run.stakes.slice(0, 8))) + '.') + ' Set Martingale Steps to limit it.' };
    }
    var stakes = n === 1 ? '1 loss' : count(n, 'loss') + ' in a row: ' + (n <= 4 ? run.stakes.map(usd).join(' + ') : usd(run.stakes[0]) + ' up to ' + usd(run.stakes[n - 1]));
    var then = run.stopAt === null ? 'Then back to ' + usd(run.stakes[0]) + '.' : 'Then the bot stops: the next trade needs ' + usd(run.stopAt) + ', over the ' + usd(o.cap) + ' phone limit.';
    return { value: usd(total), warn: !!runsOut || (balance !== null && total > balance / 2), detail: stakes + '. ' + (runsOut || then) };
  }

  // What one finished trade paid. PO's own figure first; then the balance change, unless it is
  // far from the payout shown at the order (a balance still counting up, or a trade the user
  // placed by hand at the same time). PO can pay a few points off the rate it shows: 88% on
  // a 92% button, 2026-12-25.
  function paid(t) {
    if (t.result === 'tie') return 0;
    if (t.result === 'loss') return -t.amount;
    if (t.exact > 0) return t.exact;
    var change = t.before != null && t.after != null ? round(t.after - t.before) : null;
    var expected = t.payout > 0 ? round(t.amount * t.payout / 100) : null;
    if (expected === null) return change > 0 ? change : null;
    return change !== null && Math.abs(change - expected) <= Math.max(0.02, t.amount * 0.15) ? change : expected;
  }

  function add(totals, t) {
    var s = Object.assign({ won: 0, lost: 0, tied: 0, net: 0, low: 0, biggest: 0, streak: 0, worst: 0, about: false }, totals);
    if (t.result !== 'win' && t.result !== 'loss' && t.result !== 'tie') return s;
    var pay = paid(t);
    if (pay === null) { pay = 0; s.about = true; }
    s.net = round(s.net + pay);
    s.low = Math.min(s.low, s.net);
    s.biggest = Math.max(s.biggest, t.amount);
    if (t.result === 'win') { s.won++; s.streak = 0; }
    else if (t.result === 'loss') { s.lost++; s.streak++; s.worst = Math.max(s.worst, s.streak); }
    else s.tied++;
    return s;
  }

  // null = nothing to show. opened = trades the bot placed in this session.
  function summary(totals, opened, account) {
    var s = totals || {}, done = (s.won || 0) + (s.lost || 0) + (s.tied || 0), open = Math.max(0, (Number(opened) || 0) - done);
    if (!done && !open) return null;
    var note = open ? count(open, 'trade') + (open === 1 ? ' has' : ' have') + ' no confirmed result and ' + (open === 1 ? 'is' : 'are') + ' not counted. Check Pocket Option’s trade history.' : '';
    if (!done) return { title: 'Last session' + (account ? ' (' + account + ')' : ''), value: 'No result yet', rows: [], note: note };
    var way = s.net > 0 ? ' up' : s.net < 0 ? ' down' : '';
    return {
      title: 'Last session' + (account ? ' (' + account + ')' : ''),
      value: (s.about ? 'about ' : '') + (way ? usd(s.net) + way : 'Even'),
      rows: [
        ['Won and lost', s.won + ' and ' + s.lost + (s.tied ? ', ' + count(s.tied, 'tie') : '')],
        ['Lowest point', s.low < 0 ? usd(s.low) + ' down' : 'Never below the start'],
        ['Biggest trade', usd(s.biggest)],
        ['Most losses in a row', String(s.worst)],
      ],
      note: note,
    };
  }

  // Text only (no HTML from data). box holds [data-run=title|value|detail|rows|note].
  function paint(box, view) {
    box.hidden = !view;
    if (!view) return;
    var key = JSON.stringify(view);
    if (box.getAttribute('data-key') === key) return;
    box.setAttribute('data-key', key);
    box.classList.toggle('warn', !!view.warn);
    ['title', 'value', 'detail', 'note'].forEach(function (name) {
      var el = box.querySelector('[data-run=' + name + ']');
      if (el && (name in view)) { el.textContent = view[name]; el.hidden = !view[name]; }
    });
    var rows = box.querySelector('[data-run=rows]');
    if (!rows) return;
    rows.textContent = '';
    (view.rows || []).forEach(function (r) {
      var dt = rows.ownerDocument.createElement('dt'), dd = rows.ownerDocument.createElement('dd');
      dt.textContent = r[0]; dd.textContent = r[1];
      rows.appendChild(dt); rows.appendChild(dd);
    });
  }

  return { usd: usd, losingRun: losingRun, cost: cost, paid: paid, add: add, summary: summary, paint: paint };
})();
// <<< avalisa-run-summary
