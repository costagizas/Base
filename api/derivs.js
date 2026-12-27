/* Coinalyze data for the Crypto page: buy/sell volume for the CVD chart, long/short ratio and liquidations.
   The key stays here (Vercel's settings) and every visitor shares the cached answers.
   The free plan allows 40 calls a minute, and every market asked for counts as one call:
     ?part=oi&coin=BTC    open interest: up to 4 markets every 10 min
     ?coin=BTC            CVD: up to 7 markets every 2 min, long/short: up to 2 every 5 min
     ?part=liq            liquidations of the biggest coins: 12 markets every 3 min
     ?part=liq&coin=ADA   liquidations of one other coin: 3 markets every 3 min
   Open interest goes first: the rest stops at 22 calls a minute, so there is always room to open more coins.
   When the calls run out, the answer says how many seconds to wait. */
const API = 'https://api.coinalyze.net/v1';
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const PERP = [['A', 'Binance'], ['6', 'Bybit'], ['3', 'OKX'], ['H', 'Hyperliquid']];
const SPOT = [['A', 'Binance'], ['C', 'Coinbase'], ['6', 'Bybit']];
const BIG = ['BTC', 'ETH', 'SOL', 'XRP'];
const ALIAS = { GRAM: ['GRAM', 'TON'] }; /* Toncoin was renamed; some exchanges may still use the old ticker */
const keyName = Object.keys(process.env).find(k => /^coinalyze.?api.?key$/i.test(k.trim()));
const KEY = keyName ? process.env[keyName].trim() : '';
const mem = new Map();
let calls = [], shut = 0;

const busy = ms => Object.assign(new Error('out of calls'), { wait: Math.min(60, Math.max(2, Math.ceil(ms / 1000))) });

async function ask(path, cost = 1, max = 22) {
  const now = Date.now();
  calls = calls.filter(t => now - t < MIN);
  if (now < shut) throw busy(shut - now);
  const over = calls.length + cost - max;
  if (over > 0) throw busy((calls[over - 1] || now) + MIN - now); /* when enough of the old calls are a minute old */
  for (let i = 0; i < cost; i++) calls.push(now);
  const r = await fetch(API + path, { headers: { api_key: KEY, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => null);
  if (r.status === 429) { shut = Date.now() + (+r.headers.get('retry-after') || 15) * 1000; throw busy(shut - Date.now()); }
  if (!r.ok || !Array.isArray(j)) throw new Error(`Coinalyze ${r.status}: ${(j && j.message) || 'no message'}`);
  return j;
}

/* Ask at most once per period. If it fails, keep the last answer (up to an hour old) and wait before trying again. */
function shared(name, ttl, load) {
  let m = mem.get(name);
  if (!m) {
    if (mem.size > 600) mem.delete(mem.keys().next().value);
    mem.set(name, m = { data: null, at: 0, next: 0, busy: null });
  }
  if (m.busy) return m.busy;
  const old = () => m.data && Date.now() - m.at < Math.max(HOUR, ttl * 2);
  if (Date.now() < m.next) return old() ? Promise.resolve(m.data) : Promise.reject(m.err);
  m.busy = load().then(
    d => { m.data = d; m.at = Date.now(); m.next = m.at + ttl; return d; },
    e => { console.error(name, e.message); m.err = e; m.next = Date.now() + (e.wait || 30) * 1000; if (old()) return m.data; throw e; }
  ).finally(() => { m.busy = null; });
  return m.busy;
}

/* kPEPE, 1000PEPE and PEPE are the same coin in different sizes */
const UNIT = /^(1000000|100000|10000|1000|1M|k(?=[A-Z]))(?=[A-Z0-9]{2})/;
function split(base) {
  const p = UNIT.exec(base);
  if (p) return [base.slice(p[1].length), p[1] === 'k' ? 1000 : p[1] === '1M' ? 1e6 : +p[1]];
  if (/^[A-Z]{2,}1000$/.test(base)) return [base.slice(0, -4), 1000];
  return [base, 1];
}

const markets = () => shared('markets', DAY, async () => {
  const [f, s] = await Promise.all([ask('/future-markets', 1, 38), ask('/spot-markets', 1, 38)]);
  const table = (list, exchanges, quotes) => {
    const out = {};
    for (const m of list) {
      const q = quotes.indexOf(m.quote_asset);
      if (q < 0 || !m.has_buy_sell_data || !exchanges.some(e => e[0] === m.exchange)) continue;
      const [coin, unit] = split(m.base_asset), k = coin + '|' + m.exchange;
      if (!out[k] || q < out[k].q) out[k] = { q, unit, symbol: m.symbol, ls: !!m.has_long_short_ratio_data };
    }
    return out;
  };
  return {
    perp: table(f.filter(m => m.is_perpetual && m.oi_lq_vol_denominated_in === 'BASE_ASSET'), PERP, ['USDT', 'USDC', 'USD']),
    spot: table(s, SPOT, ['USDT', 'USD', 'USDC'])
  };
});

const pick = (table, exchanges, coin) => exchanges.map(([code, name]) => {
  const m = (ALIAS[coin] || [coin]).map(c => table[c + '|' + code]).find(Boolean);
  return m && { ...m, name };
}).filter(Boolean);

async function history(kind, list, interval, span, extra = '', max = 22) {
  const to = Math.floor(Date.now() / 1000);
  const j = await ask(`/${kind}?symbols=${list.map(m => encodeURIComponent(m.symbol)).join(',')}&interval=${interval}&from=${to - span}&to=${to}${extra}`, list.length, max);
  const by = new Map(j.map(x => [x.symbol, x.history || []]));
  return list.map(m => ({ ...m, h: by.get(m.symbol) || [] })).filter(m => m.h.length);
}

/* 12 hours of one-minute buying minus selling, in dollars, added up over the exchanges */
async function cvd(coin) {
  const M = await markets(), perp = pick(M.perp, PERP, coin), spot = pick(M.spot, SPOT, coin);
  const got = await history('ohlcv-history', [...perp.map(m => ({ ...m, side: 1 })), ...spot.map(m => ({ ...m, side: 3 }))], '1min', 12 * 3600 + 300);
  /* Two coins can share a ticker, so leave out any market whose price is not this coin's price */
  const px = m => m.h[m.h.length - 1].c / m.unit, ref = got.find(m => m.name === 'Hyperliquid') || got[0];
  if (!ref) throw new Error('no trades for ' + coin);
  const good = got.filter(m => Math.abs(px(m) / px(ref) - 1) < 0.03), rows = new Map();
  for (const m of good) for (const b of m.h) {
    let r = rows.get(b.t);
    if (!r) rows.set(b.t, r = [b.t, 0, 0, 0, 0]);
    const usd = (b.h + b.l + b.c) / 3;
    r[m.side] += (2 * b.bv - b.v) * usd;
    r[m.side + 1] += b.v * usd;
  }
  /* At more than double or less than half the price, the ticker is something else there, so count the open interest again
     without it. Smaller gaps are real: exchanges can drift far apart when a coin moves fast. */
  const off = ref.name === 'Hyperliquid' ? got.filter(m => m.side === 1 && Math.abs(Math.log(px(m) / px(ref))) > Math.log(2)).map(m => m.name) : [], o = mem.get('oi ' + coin);
  if (o && o.data && o.data.ex.some(n => off.includes(n))) mem.delete('oi ' + coin);
  const names = s => good.filter(m => m.side === s).map(m => m.name);
  return { at: Date.now(), perp: names(1), spot: names(3), off, rows: [...rows.values()].sort((a, b) => a[0] - b[0]).map(r => r.map(v => Math.round(v))) };
}

/* Share of accounts that are long, averaged over the exchanges that publish it, now and over the last 24 hours */
async function ratio(coin) {
  const M = await markets(), list = pick(M.perp, PERP, coin).filter(m => m.ls);
  if (!list.length) return null;
  const got = await history('long-short-ratio-history', list, '30min', 86400);
  if (!got.length) return null;
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length;
  const now = mean(got.map(m => m.h[m.h.length - 1].l)), day = mean(got.map(m => mean(m.h.map(q => q.l))));
  if (!(now > 0 && now < 100 && day > 0 && day < 100)) return null;
  return { long: +now.toFixed(2), day: +day.toFixed(2), ex: got.map(m => m.name) };
}

/* 16 days of open interest in 30-minute candles, in coins, added up over the exchanges: [start in ms, open, high, low, close].
   Once the CVD has compared prices, an exchange where the ticker is another coin or a stock is left out. Without a
   Hyperliquid market there is nothing to compare with (PURR is a stock elsewhere), so those coins get none. */
async function openInterest(coin) {
  const M = await markets(), c = mem.get('cvd ' + coin), off = (c && c.data && c.data.off) || [];
  const list = pick(M.perp, PERP, coin).filter(m => !off.includes(m.name)), none = { at: Date.now(), ex: [], rows: [] };
  if (!(coin + '|H' in M.perp) || !list.length) return none;
  const all = await history('open-interest-history', list, '30min', 16 * 86400, '', 38), longest = Math.max(0, ...all.map(m => m.h.length));
  const got = all.filter(m => m.h.length > longest * 0.8 && Date.now() / 1000 - m.h[m.h.length - 1].t < 2 * 3600);
  if (!got.length) return none;
  const from = Math.max(...got.map(m => m.h[0].t)), last = got.map(() => 0), at = got.map(m => new Map(m.h.map(b => [b.t, b])));
  const times = [...new Set(got.flatMap(m => m.h.map(b => b.t)))].sort((a, b) => a - b), rows = [];
  for (const t of times) {
    const sum = [0, 0, 0, 0];
    got.forEach((m, i) => {
      const b = at[i].get(t); /* an exchange that skips a step keeps its last number */
      (b ? [b.o, b.h, b.l, b.c] : Array(4).fill(last[i])).forEach((v, k) => { sum[k] += v * m.unit; });
      if (b) last[i] = b.c;
    });
    if (t >= from) rows.push([t * 1000, ...sum.map(v => +v.toPrecision(6))]);
  }
  return { at: Date.now(), ex: got.map(m => m.name), rows };
}

/* One-minute totals of forced closes over the last 2 hours: [time, coin, 'L' or 'S', dollars, exchange] */
async function liquidations(coins) {
  const M = await markets();
  const list = coins.flatMap(coin => pick(M.perp, PERP.slice(0, 3), coin).map(m => ({ ...m, coin })));
  if (!list.length) return { at: Date.now(), coins, ex: [], rows: [] };
  const got = await history('liquidation-history', list, '1min', 7200, '&convert_to_usd=true'), rows = [];
  for (const m of got) for (const b of m.h) {
    if (b.l >= 1) rows.push([b.t, m.coin, 'L', Math.round(b.l), m.name]);
    if (b.s >= 1) rows.push([b.t, m.coin, 'S', Math.round(b.s), m.name]);
  }
  return { at: Date.now(), coins, ex: [...new Set(list.map(m => m.name))], rows: rows.sort((a, b) => b[0] - a[0]) };
}

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const send = (body, seconds, stale = seconds) => {
    res.setHeader('Cache-Control', seconds ? `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${stale}` : 'no-store');
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200; /* failures are cached too, so they can't use up the calls. Only "busy" is not, since asking again costs nothing */
    res.end(JSON.stringify(body));
  };
  if (!KEY) return send({ ok: false, why: 'no key' }, 30);
  const fail = e => (e && e.wait ? send({ ok: false, why: 'busy', wait: e.wait }, 0) : send({ ok: false, why: 'source' }, 30));
  try {
    const liq = q.get('part') === 'liq';
    if (liq && !q.get('coin')) return send({ ok: true, liq: await shared('liq', 3 * MIN - 5e3, () => liquidations(BIG)) }, 90);
    const name = q.get('coin') || '', coin = /^[A-Za-z0-9]{1,16}$/.test(name) ? split(name)[0] : '';
    if (q.get('part') === 'oi') {
      if (!coin) return send({ ok: false, why: 'unknown coin' }, 3600);
      /* &pre=1 loads a saved coin ahead of time, only while there are calls to spare */
      if (q.get('pre') && !mem.has('oi ' + coin)) { const used = calls.filter(t => Date.now() - t < MIN).length; if (used > 18 || Date.now() < shut) throw busy(15e3); }
      return send({ ok: true, oi: await shared('oi ' + coin, 10 * MIN - 5e3, () => openInterest(coin)) }, 300, 3600);
    }
    const M = await markets();
    if (!coin || !(coin + '|H' in M.perp)) return send({ ok: false, why: 'unknown coin' }, 3600);
    if (liq) return send({ ok: true, liq: await shared('liq ' + coin, 3 * MIN - 5e3, () => liquidations([coin])) }, 90);
    const [c, r] = await Promise.allSettled([
      shared('cvd ' + coin, 2 * MIN - 5e3, () => cvd(coin)),
      shared('ratio ' + coin, 5 * MIN - 5e3, () => ratio(coin))
    ]);
    const v = x => (x.status === 'fulfilled' ? x.value : null);
    if (!v(c) && !v(r)) return fail(c.reason);
    return send({ ok: true, cvd: v(c), ratio: v(r) }, v(c) ? 60 : 30);
  } catch (e) {
    return fail(e);
  }
};
