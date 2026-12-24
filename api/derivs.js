/* TEMPORARY look at the raw Coinalyze answers, replaced by the real version right after */
const name = Object.keys(process.env).find(k => /^coinalyze.?api.?key$/i.test(k.trim()));
const key = name ? process.env[name].trim() : '';
module.exports = async (req, res) => {
  const get = async p => {
    const r = await fetch('https://api.coinalyze.net/v1' + p, { headers: { api_key: key }, signal: AbortSignal.timeout(9000) });
    return { status: r.status, retry: r.headers.get('retry-after'), body: await r.json().catch(() => null) };
  };
  const now = Math.floor(Date.now() / 1000), out = { v: 3, name: name || null };
  const coins = ['BTC', 'ADA', 'HYPE', 'PEPE', '1000PEPE', 'kPEPE'];
  try {
    const [ex, f, s] = await Promise.all([get('/exchanges'), get('/future-markets'), get('/spot-markets')]);
    const pick = (r, k) => [r.status, Array.isArray(r.body) ? r.body.length : r.body, Array.isArray(r.body) ? r.body.filter(m => coins.includes(m.base_asset) && k(m)) : null];
    out.ex = ex; out.f = pick(f, m => m.is_perpetual); out.s = pick(s, () => true);
    out.o = await get(`/ohlcv-history?symbols=BTCUSDT_PERP.A,BTCUSDT.A,BTCUSDT_PERP.6&interval=1min&from=${now - 600}&to=${now}`);
    out.l = await get(`/liquidation-history?symbols=BTCUSDT_PERP.A,BTCUSDT_PERP.6&interval=5min&from=${now - 7200}&to=${now}&convert_to_usd=true`);
    out.r = await get(`/long-short-ratio-history?symbols=BTCUSDT_PERP.A,BTCUSDT_PERP.6&interval=5min&from=${now - 3600}&to=${now}`);
  } catch (e) { out.err = e.message; }
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=120');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(out));
};
