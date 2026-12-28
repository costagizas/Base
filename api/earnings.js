/* When companies last reported, what they earned, and an estimate of the next date, for the Earnings page.
   The "Company data" workflow in .github collects it from SEC filings and stores it on this repository's "data" release. */
const SRC = 'https://github.com/costagizas/base/releases/download/data/earnings.json';
const MIN = 60e3;
let mem = null, next = 0, busy = null;

function load() {
  if (busy) return busy;
  if (Date.now() < next) return mem ? Promise.resolve(mem) : Promise.reject(new Error('waiting to try again'));
  busy = fetch(SRC, { signal: AbortSignal.timeout(9000) }).then(async r => {
    if (!r.ok) throw new Error('earnings file HTTP ' + r.status);
    const d = await r.json();
    if (!d.by || !d.at) throw new Error('earnings file has a new format');
    next = Date.now() + 9 * MIN;
    return mem = d;
  }).catch(e => {
    console.error(e.message);
    next = Date.now() + MIN;
    if (!mem) throw e;
    return mem;
  }).finally(() => { busy = null; });
  return busy;
}
module.exports = async (req, res) => {
  let body, seconds = 600;
  try { body = { ok: true, ...await load() }; } catch (e) { body = { ok: false, why: 'source' }; seconds = 60; }
  res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
  res.setHeader('Content-Type', 'application/json');
  res.statusCode = 200;
  res.end(JSON.stringify(body));
};
