/* Real news headlines, with links to the original articles.
     /api/news?t=NVDA&p=AMD,INTC   headlines about one stock or coin, plus a few about its closest peers
     /api/news                     market, crypto and company headlines for the News box
     /api/news?v=all&o=40          the News page, 40 at a time from story o. v: all, stocks, crypto, macro, watch (with s=AAPL,BTC),
                                   sym (with s=NVDA) or find (with q=rate cut)
   The headlines come from the GDELT Project (free, any use allowed, must be credited with a link). The "News headlines"
   workflow in .github collects them every 15 minutes and stores them on this repository's "news" release. */
const SRC = 'https://github.com/costagizas/base/releases/download/news/news.json';
const MIN = 60e3;
let mem = null, next = 0, busy = null;

async function load() {
  const r = await fetch(SRC, { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('news file HTTP ' + r.status);
  const d = await r.json();
  if (!Array.isArray(d.items) || !/^\d{14}$/.test(d.last)) throw new Error('news file has a new format');
  d.at = Date.parse(d.last.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z'));
  d.items = d.items.filter(x => /^https?:\/\//.test(x.u) && x.h && x.p);
  return d;
}
/* Keep the last answer for 4 minutes, and longer if the file can't be read */
function news() {
  if (busy) return busy;
  if (mem && Date.now() < next) return Promise.resolve(mem);
  busy = load().then(d => { mem = d; next = Date.now() + 4 * MIN; return d; }, e => {
    console.error(e.message);
    if (!mem) throw e;
    next = Date.now() + MIN;
    return mem;
  }).finally(() => { busy = null; });
  return busy;
}

const COINS = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'AVAX', 'LINK', 'LTC', 'HYPE', 'SHIB']);
const FUTURES = new Set(['CL', 'GC', 'SI']);
const PAGE = 40;
/* No more than 3 of any 10 stories in a row from one publisher, so a busy outlet can't fill the page */
function mix(items) {
  const out = [];
  for (const x of items) if (out.slice(-9).filter(y => y.p === x.p).length < 3) out.push(x);
  return out;
}
/* The companies and coins with the most stories in the last 24 hours, or 48 on a quiet day */
function busiest(d) {
  const count = h => {
    const c = {};
    for (const x of d.items) if (!x.w && x.t * 1e3 > d.at - h * 36e5) for (const s of x.s) if (!FUTURES.has(s)) c[s] = (c[s] || 0) + 1;
    return Object.entries(c).filter(e => e[1] > 1).sort((a, b) => b[1] - a[1]).slice(0, 20);
  };
  const day = count(24);
  return day.length >= 8 ? { h: 24, top: day } : { h: 48, top: count(48) };
}
function page(d, v, syms, q, from) {
  const set = new Set(syms), words = q.toLowerCase().split(/\s+/).filter(Boolean), news = d.items.filter(x => !x.w);
  const L = v === 'stocks' ? mix(news.filter(x => x.s.some(s => !COINS.has(s) && !FUTURES.has(s))))
    : v === 'crypto' ? mix(news.filter(x => x.c || x.s.some(s => COINS.has(s))))
    : v === 'macro' ? mix(news.filter(x => x.m || x.s.some(s => FUTURES.has(s))))
    : v === 'watch' ? mix(news.filter(x => x.s.some(s => set.has(s))))
    : v === 'sym' ? d.items.filter(x => x.s.some(s => set.has(s)))
    : v === 'find' ? (words.length ? d.items.filter(x => { const h = (x.h + ' ' + x.p).toLowerCase(); return words.every(w => h.includes(w)); }) : [])
    : mix(news);
  return { ok: true, at: d.at, n: L.length, items: L.slice(from, from + PAGE), ...(from ? {} : { busy: busiest(d) }) };
}

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams, ok = s => /^[A-Z0-9.]{1,8}$/.test(s);
  const t = q.get('t') || '', peers = (q.get('p') || '').split(',').filter(ok).slice(0, 5);
  const send = (body, s) => {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${s}, stale-while-revalidate=120`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200;
    res.end(JSON.stringify(body));
  };
  if (t && !ok(t)) return send({ ok: false, why: 'unknown symbol' }, 3600);
  let d;
  try { d = await news(); } catch (e) { return send({ ok: false, why: 'headlines are not available' }, 30); }
  if (q.get('v')) {
    const from = Math.min(2000, Math.max(0, parseInt(q.get('o'), 10) || 0));
    return send(page(d, q.get('v'), (q.get('s') || '').split(',').filter(ok).slice(0, 80), (q.get('q') || '').slice(0, 60), from), 240);
  }
  if (t) {
    const own = d.items.filter(x => x.s.includes(t)).slice(0, 30);
    /* Peers share the space evenly, so one busy company can't fill it */
    const rel = [], used = new Set(own.map(x => x.u));
    for (const p of peers) for (const x of d.items.filter(x => x.s.includes(p) && !used.has(x.u)).slice(0, 4)) { used.add(x.u); rel.push({ ...x, r: p }); }
    return send({ ok: true, at: d.at, items: [...own, ...rel].sort((a, b) => b.t - a.t) }, 240);
  }
  return send({ ok: true, at: d.at, items: d.items.filter(x => !x.w).slice(0, 220) }, 240);
};
