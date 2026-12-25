/* US economic data for the Macro page. Free government sources, no key needed.
     /api/macro            daily 2-year and 10-year yields (US Treasury)
     /api/macro?part=mood  stock fear and greed: SentiSense's Market Mood (same day, needs a free key saved in Vercel as SENTISENSE_API_KEY).
                           Without it, our own index from the Office of Financial Research's daily stress readings (two business days behind)
     /api/macro?part=cal   report dates and actual results (Bureau of Labor Statistics)
   BLS allows 25 calls a day without a key, and one call covers every report. So the calendar answer is
   cached until the next report is due. A free key saved in Vercel as BLS_API_KEY raises that to 500. */
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const mem = {};

/* ---- report dates, from www.bls.gov/schedule (read Dec 24, 2026). Month-day, Eastern time ----
   bls.gov turns away automated readers, so the dates are kept here. They cover 2027: add 2028 when BLS
   publishes it, and check them if a report is moved (a government shutdown can do that). */
const TIMES = {
  jobs: '08:30',
  cpi: '08:30',
  ppi: '08:30',
  jolts: '10:00',
  imp: '08:30',
  eci: '08:30',
  prod: '08:30'
};
const DATES = {
  2026: {
    jobs: '12-04', cpi: '12-10', ppi: '12-15', jolts: '12-01', imp: '12-17', prod: '12-08'
  },
  2027: {
    jobs: '01-08 02-05 03-05 04-02 05-07 06-04 07-02 08-06 09-03 10-08 11-05 12-03',
    cpi: '01-13 02-11 03-10 04-13 05-12 06-10 07-14 08-11 09-14 10-14 11-10 12-10',
    ppi: '01-14 02-12 03-12 04-14 05-13 06-11 07-15 08-10 09-10 10-15 11-12 12-15',
    jolts: '01-05 02-02 03-09 03-30 05-04 06-02 06-29 08-03 08-31 10-05 11-02 12-01',
    imp: '01-15 02-17 03-17 04-16 05-14 06-16 07-16 08-13 09-17 10-19 11-16 12-16',
    eci: '01-29 04-30 07-30 10-29',
    prod: '02-04 03-04 05-06 06-03 08-05 09-02 11-04 12-07'
  }
};

/* ---- the numbers: BLS series and how the headline figure is worked out ---- */
const SERIES = {
  payrolls: ['CES0000000001', 'diff', 0],
  unemp: ['LNS14000000', 'level', 1],
  ahe: ['CES0500000003', 'pct', 1],
  cpi: ['CUSR0000SA0', 'pct', 1],
  cpiy: ['CUUR0000SA0', 'year', 1],
  core: ['CUSR0000SA0L1E', 'pct', 1],
  corey: ['CUUR0000SA0L1E', 'year', 1],
  ppi: ['WPSFD4', 'pct', 1],
  ppicore: ['WPSFD49104', 'pct', 1],
  jolts: ['JTS000000000000000JOL', 'thousands', 2],
  imp: ['EIUIR', 'pct', 1],
  eci: ['CIS1010000000000Q', 'level', 1],
  prod: ['PRS85006092', 'level', 1],
  ulc: ['PRS85006112', 'level', 1]
};

async function get(url, opt) {
  const r = await fetch(url, { signal: AbortSignal.timeout(9000), ...opt });
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return r;
}

/* An Eastern wall-clock time as a UTC timestamp */
function eastern(date, time) {
  const utc = Date.parse(`${date}T${time}:00Z`);
  const wall = new Date(new Date(utc).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' UTC').getTime();
  return utc + (utc - wall);
}

/* Which month or quarter a report covers: 'YYYY-MM' or 'YYYY-Q1' */
function covers(id, date) {
  let y = +date.slice(0, 4), m = +date.slice(5, 7);
  if (id === 'eci' || id === 'prod') {
    const q = Math.floor((m - 1) / 3);
    return q ? `${y}-Q${q}` : `${y - 1}-Q4`;
  }
  /* Job openings run two months behind, but some reports come out in the last days of the month before */
  m -= id === 'jolts' && +date.slice(8) < 25 ? 2 : 1;
  if (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

const listed = () => Object.entries(DATES).flatMap(([y, ids]) => Object.entries(ids).flatMap(([id, days]) => days.split(' ').map(d => ({ id, date: `${y}-${d}`, time: TIMES[id] }))));

/* Productivity comes out twice per quarter. rev marks the second report: it follows a first estimate that BLS's feed no longer has */
const schedule = () => listed().map(e => ({ id: e.id, at: eastern(e.date, e.time), per: covers(e.id, e.date), ...(e.id === 'prod' && +e.date.slice(5, 7) % 3 === 0 ? { rev: 1 } : {}) })).sort((a, b) => a.at - b.at);

/* The last 14 readings of every series: { cpi: [['2026-11', 0.3], ...] }, oldest first */
async function results() {
  const key = process.env.BLS_API_KEY, year = new Date().getUTCFullYear();
  const r = await get(`https://api.bls.gov/publicAPI/${key ? 'v2' : 'v1'}/timeseries/data/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seriesid: Object.values(SERIES).map(s => s[0]), startyear: String(year - 3), endyear: String(year), ...(key ? { registrationkey: key } : {}) })
  });
  const j = await r.json();
  if (j.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${j.status} ${(j.message || []).join(' ')}`);
  const raw = Object.fromEntries(j.Results.series.map(s => [s.seriesID, s.data])), out = {};
  for (const [k, [id, how, digits]] of Object.entries(SERIES)) {
    const v = new Map();
    for (const d of raw[id] || []) {
      const n = parseFloat(d.value), p = +d.period.slice(1);
      if (Number.isFinite(n) && /^(M(0\d|1[0-2])|Q0[1-4])$/.test(d.period)) v.set(d.period[0] === 'Q' ? `${d.year}-Q${p}` : `${d.year}-${String(p).padStart(2, '0')}`, n);
    }
    const back = (per, n) => {
      const t = new Date(Date.UTC(+per.slice(0, 4), +per.slice(5) - 1 - n, 1));
      return v.get(t.toISOString().slice(0, 7));
    };
    const rows = [...v.keys()].sort().map(per => {
      const x = v.get(per), b = how === 'pct' || how === 'diff' ? back(per, 1) : how === 'year' ? back(per, 12) : 1;
      if (b === undefined) return null;
      const y = how === 'diff' ? x - b : how === 'level' ? x : how === 'thousands' ? x / 1000 : (x / b - 1) * 100;
      return [per, Number(y.toFixed(digits)) + 0];
    }).filter(Boolean).slice(-14);
    if (rows.length) out[k] = rows;
  }
  if (!out.cpi || !out.payrolls) throw new Error('BLS sent no numbers');
  return { rows: out, at: Date.now() };
}

/* Daily closing yields for a bit over a year: [time, 2-year, 10-year], oldest first */
async function yields() {
  const y = new Date().getUTCFullYear();
  const files = await Promise.all([y - 1, y].map(async n => (await get(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${n}`)).text()));
  const val = (e, tag) => { const m = new RegExp(`<d:${tag}[^>]*>([^<]+)<`).exec(e); return m ? m[1] : null; };
  const rows = files.join('').split('<entry').slice(1).map(e => {
    const d = val(e, 'NEW_DATE');
    return d ? [eastern(d.slice(0, 10), '15:30'), parseFloat(val(e, 'BC_2YEAR')), parseFloat(val(e, 'BC_10YEAR'))] : [NaN];
  }).filter(r => r.length === 3 && r.every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
  if (rows.length < 20) throw new Error('Treasury sent no yields');
  return rows.slice(-280);
}

/* The Office of Financial Research, part of the US Treasury, scores stress in world markets after every trading day and
   publishes it two business days later. Above 0 is more stress than usual. Free to reuse with credit.
   Our index is the average of four parts, each 0 (fear) to 100 (greed): how unusual today's reading is against the year
   before it. Stock valuations are first compared with their own 125-day average, so that part follows the trend.
   SOFT keeps one odd week from pushing a part straight to 0 or 100. */
const YEAR = 252, TREND = 125, SOFT = 1.25;
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
/* Share of a bell curve below z, 0 to 100 (Abramowitz and Stegun 26.2.17) */
function bell(z) {
  const t = 1 / (1 + .2316419 * Math.abs(z));
  const p = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * t * (.31938153 + t * (-.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return 100 * (z > 0 ? 1 - p : p);
}
function mood(rows) {
  const cols = [1, 2, 3, 4].map(k => rows.map(r => r[k]));
  cols[0] = cols[0].map((x, i, a) => x - mean(a.slice(Math.max(0, i - TREND + 1), i + 1)));
  const score = (c, i) => {
    const w = c.slice(i - YEAR + 1, i + 1), m = mean(w), sd = Math.sqrt(mean(w.map(x => (x - m) ** 2)));
    return bell(sd > 1e-6 ? (m - c[i]) / sd / SOFT : 0);
  };
  const out = [];
  for (let i = Math.max(YEAR + TREND, rows.length - 260); i < rows.length; i++) {
    const parts = cols.map(c => score(c, i));
    out.push([rows[i][0], Math.round(mean(parts)), ...parts.map(Math.round)]);
  }
  return out;
}
/* Rows, oldest first: [time, index, stock valuations, volatility, credit, safe havens] */
async function stress() {
  const text = await (await get('https://www.financialresearch.gov/financial-stress-index/data/fsi.csv')).text();
  const lines = text.trim().split(/\r?\n/).map(l => l.split(',').map(c => c.replace(/"/g, '').trim()));
  const col = [/^date/i, /equity/i, /volatil/i, /credit/i, /safe/i].map(re => lines[0].findIndex(h => re.test(h)));
  if (col.some(i => i < 0)) throw new Error(`OFR columns changed: ${lines[0].join(' | ').slice(0, 200)}`);
  const rows = lines.slice(1).map(l => [Date.parse(l[col[0]]), ...col.slice(1).map(i => parseFloat(l[i]))]).filter(r => r.every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
  if (rows.length < 600) throw new Error('OFR sent no readings');
  return { rows: mood(rows), at: Date.now() };
}

/* SentiSense Market Mood, 0 (fear) to 100 (greed), worked out several times per trading day. The free plan allows 1,000 calls a month
   and only covers a site that does not charge or carry ads. Hourly around US trading and every 6 hours otherwise is about 350 calls.
   Its terms do not allow passing on raw data, so only what the page shows is sent. */
const ssName = Object.keys(process.env).find(k => /^senti.?sense.?api.?key$/i.test(k.trim()));
const ssKey = ssName ? process.env[ssName].trim() : '';
const ssWait = () => {
  const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })), h = ny.getHours(), d = ny.getDay();
  return d > 0 && d < 6 && h >= 8 && h < 22 ? HOUR : 6 * HOUR;
};
async function sentisense() {
  if (!ssKey) throw new Error('no SentiSense key saved');
  const m = (await (await get('https://app.sentisense.ai/api/v2/market-mood?days=60', { headers: { 'X-SentiSense-API-Key': ssKey } })).json()).market || {};
  const h = (m.history || []).filter(d => /^\d{4}-\d\d-\d\d$/.test(d.date) && Number.isFinite(d.score)).sort((a, b) => (a.date < b.date ? -1 : 1));
  const last = h[h.length - 1];
  if (!last || !Number.isFinite(m.currentScore)) throw new Error('SentiSense sent no score');
  const ago = n => { const t = new Date(Date.parse(last.date) - n * DAY).toISOString().slice(0, 10), d = h.filter(x => x.date <= t).pop(); return d ? Math.round(d.score) : null; };
  const parts = (m.signals || []).filter(x => typeof x.key === 'string' && Number.isFinite(x.value)).map(x => [x.key, Math.round(x.value)]);
  return { date: last.date, score: Math.round(m.currentScore), day: ago(1), week: ago(7), month: ago(30), parts, at: Date.now() };
}

/* Ask a source at most once per period. If it fails, keep the last answer and wait before trying again. */
function shared(name, ttl, load, retry = 10 * MIN) {
  const m = mem[name] || (mem[name] = { data: null, next: 0, busy: null });
  if (m.busy) return m.busy;
  if (Date.now() < m.next) return m.data ? Promise.resolve(m.data) : Promise.reject(m.err);
  m.busy = load().then(
    d => { m.data = d; m.next = Date.now() + (typeof ttl === 'function' ? ttl(d) : ttl); return d; },
    e => { console.error(name, e.message); m.err = e; m.next = Date.now() + retry; if (m.data) return m.data; throw e; }
  ).finally(() => { m.busy = null; });
  return m.busy;
}

const KEYS = { jobs: 'payrolls', cpi: 'cpi', ppi: 'ppi', jolts: 'jolts', imp: 'imp', eci: 'eci', prod: 'prod' };
/* How long the numbers stay good: until just after the next report, or 10 minutes if one is out but not in yet */
function fresh(dates, rows) {
  const now = Date.now();
  const late = dates.some(e => e.at < now && e.at > now - 6 * HOUR && !(rows[KEYS[e.id]] || []).some(r => r[0] === e.per));
  const next = dates.find(e => e.at > now);
  return late ? 10 * MIN : Math.max(MIN, Math.min(12 * HOUR, next ? next.at - now + 2 * MIN : 12 * HOUR));
}

module.exports = async (req, res) => {
  const part = new URL(req.url, 'http://x').searchParams.get('part'), cal = part === 'cal';
  const send = (body, ms) => {
    const s = Math.round(ms / 1000);
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${s}, stale-while-revalidate=60`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200; /* failures are cached too, so they can't use up the daily calls */
    res.end(JSON.stringify(body));
  };
  const settle = p => p.catch(() => null);
  if (cal) {
    const dates = schedule();
    const got = await settle(shared('results', d => fresh(dates, d.rows), results, 30 * MIN));
    const now = Date.now();
    return send({ ok: true, dates: dates.filter(e => e.at > now - 60 * DAY && e.at < now + 90 * DAY), rows: got && got.rows, at: got && got.at }, got ? fresh(dates, got.rows) : 30 * MIN);
  }
  if (part === 'mood') {
    const [s, m] = await Promise.all([ssKey ? settle(shared('sentisense', ssWait, sentisense, 30 * MIN)) : null, settle(shared('stress', 3 * HOUR, stress))]);
    /* SentiSense only counts while its score is for a newer day than our own */
    if (s && Date.parse(s.date) > (m ? m.rows[m.rows.length - 1][0] : Date.now() - 6 * DAY)) return send({ ok: true, now: s }, 30 * MIN);
    if (ssKey) return send({ ok: !!m, ...m }, 10 * MIN);
    return send({ ok: !!m, ...m }, m ? 3 * HOUR : 5 * MIN);
  }
  const y = await settle(shared('yields', 30 * MIN, yields));
  return send({ ok: !!y, yields: y }, y ? 30 * MIN : 5 * MIN);
};
/* Shared with api/calendar.js */
module.exports.tools = { get, eastern, shared };
