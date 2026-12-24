/* TEMPORARY: is the Coinalyze key saved under the expected name? Never shows a value, and only shows names made of capitals and underscores. */
module.exports = async (req, res) => {
  const near = Object.keys(process.env).filter(k => /coin|analy|alyze/i.test(k)).map(k => (/^[A-Z_ ]{4,30}$/.test(k) ? k : 'other name, ' + k.length + ' long') + (process.env[k] ? ' (filled)' : ' (empty)'));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ v: 2, env: process.env.VERCEL_ENV, cmc: !!process.env.CMC_API_KEY, near }));
};
