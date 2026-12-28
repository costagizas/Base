/* Crypto market totals from CoinMarketCap: total market cap, altcoin caps, dominance, stablecoins.
   The key stays here (CMC_API_KEY in Vercel's settings) and every visitor shares one cached answer.
   The free plan has 15,000 credits a month. One credit buys up to 100 data points, so per month:
     recent  100 five-minute points every 5 min   ~8,900
     day     300 five-minute points every 6 h       ~370
     hours   720 hourly points every 6 h            ~990
     days    365 daily points every 24 h            ~120
     stables 2 coins x 29 points every 3 h          ~250
     mood    fear and greed + altcoin season, 1 h   ~1,460
     supply  coins in circulation, top 1,000, 12 h    ~300
     fear    370 daily fear and greed readings, 6 h   ~480  total ~12,900 */
const API = 'https://pro-api.coinmarketcap.com';
const MIN = 60e3, HOUR = 60 * MIN;
const mem = {};

async function cmc(path) {
  const r = await fetch(API + path, {
    headers: { 'X-CMC_PRO_API_KEY': process.env.CMC_API_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  const j = await r.json().catch(() => ({}));
  const code = j.status && Number(j.status.error_code);
  if (!r.ok || code) throw new Error(`CoinMarketCap ${r.status} code ${code || 0}: ${(j.status && j.status.error_message) || 'no message'}`);
  return j.data;
}

const usd = q => (Array.isArray(q.quote) ? q.quote[0] : q.quote && q.quote.USD) || {};
const round = (v, d) => Number(Number(v).toFixed(d));

/* One row per moment: [time, total $B, BTC %, ETH %, 24h volume $B] */
async function totals(interval, count) {
  const data = await cmc(`/v1/global-metrics/quotes/historical?interval=${interval}&count=${count}`);
  const rows = (data.quotes || []).map(q => {
    const u = usd(q);
    return [Date.parse(q.timestamp || u.timestamp), round(u.total_market_cap / 1e9, 3), round(q.btc_dominance, 4), round(q.eth_dominance, 4), round((u.total_volume_24h || 0) / 1e9, 2)];
  }).filter(r => r.every(Number.isFinite) && r[1] > 0 && r[2] > 0 && r[3] > 0).sort((a, b) => a[0] - b[0]);
  if (!rows.length) throw new Error('CoinMarketCap sent no market totals');
  return rows;
}

/* USDT + USDC over the last 7 days: [time, $B] */
async function stables() {
  const data = await cmc('/v3/cryptocurrency/quotes/historical?id=825,3408&interval=6h&count=29');
  const coins = (Array.isArray(data) ? data : Object.values(data)).flat();
  const maps = coins.map(c => new Map((c.quotes || []).map(q => [Math.round(Date.parse(q.timestamp) / (6 * HOUR)), usd(q).market_cap])));
  if (maps.length !== 2) throw new Error('CoinMarketCap sent no stablecoin history');
  const rows = [...maps[0]].filter(([t, v]) => v > 0 && maps[1].get(t) > 0).map(([t, v]) => [t * 6 * HOUR, round((v + maps[1].get(t)) / 1e9, 3)]).sort((a, b) => a[0] - b[0]);
  if (rows.length < 2) throw new Error('CoinMarketCap sent no stablecoin history');
  return rows;
}

/* Crypto fear and greed, and the altcoin season index. Both run from 0 to 100. */
async function mood() {
  const [f, a] = await Promise.allSettled([cmc('/v3/fear-and-greed/latest'), cmc('/v1/altcoin-season-index/latest')]);
  const read = (r, value, time) => {
    if (r.status !== 'fulfilled') return console.error('mood', r.reason.message), null;
    const d = Array.isArray(r.value) ? r.value[0] : r.value, v = d && d[value] != null ? Number(d[value]) : NaN;
    if (!(v >= 0 && v <= 100)) return null;
    const t = d[time], at = /^\d+$/.test(t) ? Number(t) * (String(t).length > 11 ? 1 : 1000) : Date.parse(t);
    return { v: Math.round(v), at: at > 0 ? at : null };
  };
  const out = { at: Date.now(), fear: read(f, 'value', 'update_time'), alt: read(a, 'altcoin_index', 'snapshot_time') };
  if (!out.fear && !out.alt) throw new Error('CoinMarketCap sent no fear and greed or altcoin season');
  return out;
}

/* A little over a year of daily crypto fear and greed readings: [start of the day, 0 to 100], oldest first */
async function fear() {
  const data = await cmc('/v3/fear-and-greed/historical?limit=370');
  const rows = (Array.isArray(data) ? data : []).map(d => [Number(d.timestamp) * 1000, Math.round(Number(d.value))])
    .filter(r => r[0] > 0 && r[1] >= 0 && r[1] <= 100).sort((a, b) => a[0] - b[0]);
  if (rows.length < 7) throw new Error('CoinMarketCap sent no fear and greed history');
  return { at: Date.now(), rows };
}

/* Coins in circulation for the 1,000 biggest coins: [ticker, price, coins]. The price is there to tell apart coins that share a ticker. */
async function supply() {
  const data = await cmc('/v1/cryptocurrency/listings/latest?limit=1000');
  const rows = (Array.isArray(data) ? data : []).map(c => [c.symbol, Number(usd(c).price), Number(c.circulating_supply)])
    .filter(r => typeof r[0] === 'string' && r[1] > 0 && r[2] > 0).map(r => [r[0], Number(r[1].toPrecision(5)), Math.round(r[2])]);
  if (rows.length < 100) throw new Error('CoinMarketCap sent no coin supplies');
  return { at: Date.now(), rows };
}

/* Ask CoinMarketCap at most once per period. If it fails, keep the last answer and wait before trying again. */
function shared(name, ttl, load) {
  const m = mem[name] || (mem[name] = { at: 0, data: null, next: 0, busy: null });
  if (m.busy) return m.busy;
  if (Date.now() < m.next) return m.data ? Promise.resolve(m.data) : Promise.reject(m.err);
  m.busy = load().then(
    d => { m.data = d; m.next = Date.now() + ttl; return d; },
    e => { console.error(name, e.message); m.err = e; m.next = Date.now() + Math.min(ttl, 5 * MIN); if (m.data) return m.data; throw e; }
  ).finally(() => { m.busy = null; });
  return m.busy;
}

module.exports = async (req, res) => {
  const part = new URL(req.url, 'http://x').searchParams.get('part'), history = part === 'history';
  const send = (body, seconds) => {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200; /* failures are cached too, so they can't use up the credits */
    res.end(JSON.stringify(body));
  };
  if (!process.env.CMC_API_KEY) return send({ ok: false, why: 'no key' }, 30);
  try {
    if (part === 'mood') return send({ ok: true, ...(await shared('mood', HOUR - 5e3, mood)) }, 1800);
    if (part === 'fear') return send({ ok: true, ...(await shared('fear', 6 * HOUR, fear)) }, 3600);
    if (part === 'supply') return send({ ok: true, ...(await shared('supply', 12 * HOUR, supply)) }, 6 * 3600);
    if (!history) return send({ ok: true, recent: await shared('recent', 5 * MIN - 5e3, () => totals('5m', 100)) }, 120);
    const [day, hours, days, st] = await Promise.allSettled([
      shared('day', 6 * HOUR, () => totals('5m', 300)),
      shared('hours', 6 * HOUR, () => totals('1h', 720)),
      shared('days', 24 * HOUR, () => totals('1d', 365)),
      shared('stables', 3 * HOUR, stables)
    ]);
    if ([day, hours, days].some(r => r.status === 'rejected')) return send({ ok: false, why: 'source' }, 120);
    return send({ ok: true, day: day.value, hours: hours.value, days: days.value, stables: st.status === 'fulfilled' ? st.value : null }, st.status === 'fulfilled' ? 3600 : 300);
  } catch (e) {
    return send({ ok: false, why: 'source' }, 120);
  }
};
