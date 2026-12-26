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
/* Top stories for the News page: real news first, opinion and clickbait last. Picked by rules, from the headline alone */
const BIG = /^(CNBC|Reuters|Bloomberg|The Wall Street Journal|Financial Times|MarketWatch|Barron's|AP News|The New York Times|The Washington Post|CNN|CBS News|NBC News|ABC News|NPR|BBC|The Guardian|Axios|Business Insider|Fortune|Forbes|Fox Business|Investor's Business Daily|Morningstar|Yahoo Finance|Marketplace|investingLive|Kitco|CoinDesk|Cointelegraph|The Block|Decrypt|TechCrunch|The Verge|Tom's Hardware)$/;
const BAIT = /\?|^\d+ |here'?s (?:why|what|how|who|the)|prediction|\bpredict|could be|should you|you'd|you need|better buy|best .* stocks?|stocks? to |forget |history says|this is |attractive|millionaire|only \d|worth \$|is it (?:still|too)|buy now|my |^(?:why|how|what|when) |valuation|chart of the day|for the week|\bdeals (?:at|on)\b|boxing day|price drops|401\(k\)|^(?:he|she|i|my) |live charts|favorite|\bvs\.|buffett|trillion or|: (?:buy|sell|hold)\b/i;
const EVENT = /\b(?:says?|said|report(?:s|ed)?|announc\w+|launch\w*|cuts?|rais\w+|hits?|falls?|fell|ris(?:e|es)|rose|jumps?|surges?|slides?|drops?|plung\w+|wins?|sues?|approv\w+|agree\w*|acquir\w+|buys?|sells?|settle\w*|plans?|warns?|ban(?:s|ned)?|delay\w*|tops?|beats?|miss(?:es)?|record|deal|data|earnings|billion|rate)\b/i;
function lead(L, at) {
  const near = L.filter(x => at - x.t * 1e3 < 48 * 36e5).slice(0, 400), pool = near.length >= 8 ? near : L.slice(0, 40), c = {};
  for (const x of pool) for (const s of x.s) c[s] = (c[s] || 0) + 1;
  const score = x => (BIG.test(x.p) ? 3 : 0) - (BAIT.test(x.h) ? 8 : 0) + (EVENT.test(x.h) ? 2 : 0) + (x.m ? 1 : 0) + Math.min(2, x.s.length ? (c[x.s[0]] - 1) / 3 : 0) - (at - x.t * 1e3) / 36e5 / 10 - (x.w ? 9 : 0);
  const out = [], pub = {}, sub = {};
  for (const [x] of pool.map(x => [x, score(x)]).sort((a, b) => b[1] - a[1])) {
    const s = x.s[0];
    if (pub[x.p] || s && sub[s]) continue;
    pub[x.p] = 1; if (s) sub[s] = 1;
    out.push(x);
    if (out.length === 5) return out;
  }
  /* One company's page: every story has the same subject, so only the publisher has to differ */
  for (const [x] of pool.map(x => [x, score(x)]).sort((a, b) => b[1] - a[1])) if (!out.includes(x) && !pub[x.p] && out.length < 5) { pub[x.p] = 1; out.push(x); }
  return out;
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
  return { ok: true, at: d.at, n: L.length, items: L.slice(from, from + PAGE), ...(from ? {} : { busy: busiest(d), lead: v === 'find' ? [] : lead(L, d.at) }) };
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
