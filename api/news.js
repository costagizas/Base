/* Real news headlines, with links to the original articles.
     /api/news?t=NVDA&p=AMD,INTC   headlines about one stock or coin, plus a few about its closest peers
     /api/news                     market, crypto and company headlines for the News box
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
  if (t) {
    const own = d.items.filter(x => x.s.includes(t)).slice(0, 30);
    /* Peers share the space evenly, so one busy company can't fill it */
    const rel = [], used = new Set(own.map(x => x.u));
    for (const p of peers) for (const x of d.items.filter(x => x.s.includes(p) && !used.has(x.u)).slice(0, 4)) { used.add(x.u); rel.push({ ...x, r: p }); }
    return send({ ok: true, at: d.at, items: [...own, ...rel].sort((a, b) => b.t - a.t) }, 240);
  }
  return send({ ok: true, at: d.at, items: d.items.filter(x => !x.w).slice(0, 220) }, 240);
};
