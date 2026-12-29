/* Daily net flows of the US spot Bitcoin ETFs, from cryptoetf.today (worked out from what each fund publishes).
   The key stays here (CRYPTOETF_API_KEY in Vercel's settings) and every visitor shares one cached answer.
   Free plan: 30 days of history, 60 calls a minute, noncommercial use, with a visible link to cryptoetf.today beside the data.
   BEFORE CHARGING USERS: move to its Commercial plan. A trading day shows up the next morning. */
const SOURCE = 'https://api.cryptoetf.today/v1/flows/btc/funds';
const MIN = 60e3;
const keyName = Object.keys(process.env).find(k => /^crypto.?etf(.?today)?(.?api)?.?key$/i.test(k.trim()));
const KEY = keyName ? process.env[keyName].trim() : '';
let data = null, next = 0, busy = null;

async function load() {
  const r = await fetch(SOURCE, { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !Array.isArray(j.days)) throw new Error(`cryptoetf.today ${r.status}`);
  /* [day, net flow in $M]. A day without a figure from the two biggest funds yet is left out, because its total is not final. */
  const rows = j.days.filter(d => /^\d{4}-\d\d-\d\d$/.test(d.date) && Number.isFinite(d.totalUsdM) && Array.isArray(d.funds)
    && ['IBIT', 'FBTC'].every(t => d.funds.some(f => f.ticker === t && Number.isFinite(f.netFlowUsdM))))
    .map(d => [d.date, d.totalUsdM]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-7);
  if (rows.length < 7) throw new Error('cryptoetf.today sent too few days');
  return { at: Date.now(), rows };
}

module.exports = async (req, res) => {
  const send = (body, seconds) => {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200;
    res.end(JSON.stringify(body));
  };
  if (!KEY) return send({ ok: false, why: 'no key' }, 30);
  if (!busy && Date.now() >= next) busy = load().then(d => { data = d; next = Date.now() + 15 * MIN; }, e => { console.error('etf', e.message); next = Date.now() + 2 * MIN; }).finally(() => { busy = null; });
  if (busy) await busy;
  /* old numbers are fine over a long weekend, not for longer */
  return data && Date.now() - data.at < 4 * 24 * 60 * MIN ? send({ ok: true, ...data }, 900) : send({ ok: false, why: 'source' }, 120);
};
