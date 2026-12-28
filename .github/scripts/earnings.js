/* Collects when every company on the site last reported and what it earned, and writes earnings.json.

   Everything comes from the site's own /api/company, which reads the SEC's free data:
   - part=reports: the moment each company filed its results (8-K, item 2.02)
   - the plain call: revenue and earnings per share per quarter, from the 10-Q and 10-K
   The next date is an estimate: the same quarter's report a year ago plus 52 weeks. It is not a confirmed date.

   Usage: node earnings.js OLD.json NEW.json   (OLD.json may be missing; it covers for a company that fails to load) */
const fs = require('fs');
const SITE = process.env.SITE || 'https://base-tau-six.vercel.app';
const DAY = 864e5, sleep = ms => new Promise(r => setTimeout(r, ms));
const gap = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

/* New York clock: before the open or after the close. A filing a little after the open belongs to results sent out that morning. */
function session(at) {
  const [h, m] = new Date(at).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).split(':').map(Number), n = h * 60 + m;
  return n < 780 ? 'b' : 'a';
}
/* Results come out at least 9 days after the quarter ends (earlier 8-Ks are sales or delivery updates) and by the time the
   10-Q is filed. If a company filed more than one, the last one before the 10-Q is the report. */
function match(q, at, filed) {
  const L = at.filter(a => { const n = gap(q.e, a); return n >= 9 && n < 89 && (!filed || gap(filed, a) < 2); }).sort();
  return first(L, L[L.length - 1]);
}
/* some companies file twice on the day: take the first */
const first = (L, a) => (a ? L.find(b => gap(b, a) >= 0 && gap(b, a) < .7) : null);
/* Q4 2026 -> Q1 2027 */
const after = n => { const m = /^Q(\d) (\d+)$/.exec(n || ''); return m ? (m[1] === '4' ? `Q1 ${+m[2] + 1}` : `Q${+m[1] + 1} ${m[2]}`) : null; };
function company(c, at) {
  at = at.map(a => new Date(a).toISOString()).sort();
  const Q = c.q.map(x => ({ e: x.e, fq: x.fq, rv: x.rv, eps: x.eps, at: match(x, at, x.e === c.q[c.q.length - 1].e && c.src ? c.src.filed : null) }));
  const last = Q[Q.length - 1], fresh = first(at, at.filter(a => gap(last.e, a) > 91 + 8 && (!last.at || gap(last.at, a) > 45)).pop());
  /* results are out, but the full report with the numbers is not filed yet */
  if (fresh) Q.push({ e: null, fq: after(last.fq), rv: null, eps: null, at: fresh });
  const year = (x, i) => x.e ? Q.find(y => y.e && Math.abs(gap(y.e, x.e) - 364) < 20) : i === Q.length - 1 && gap(last.e, x.at) < 190 ? Q[i - 4] : null;
  const L = Q.slice(-8).map(x => {
    const y = year(x, Q.indexOf(x));
    return { e: x.e, fq: x.fq, at: x.at, s: x.at ? session(x.at) : null, eps: x.eps, rv: x.rv, eps0: y ? y.eps : null, rv0: y ? y.rv : null };
  });
  /* the quarter after the last one, a year ago */
  const now = Q[Q.length - 1].at, p = Q[Q.length - 4], guess = now && at.find(a => Math.abs(gap(a, now) - 273) < 25);
  const was = p && p.at && now && Math.abs(gap(p.at, now) - 273) < 40 ? p.at : guess, next = was ? new Date(Date.parse(was) + 364 * DAY).toISOString() : null;
  return { q: L, next, ns: next ? session(was) : null };
}
module.exports = { company, session };

async function get(q) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${SITE}/api/company?${q}`, { signal: AbortSignal.timeout(60000) }), j = r.ok ? await r.json() : { why: 'HTTP ' + r.status };
      if (j.ok) return j;
      throw new Error(j.why || 'no data');
    } catch (e) { if (i === 2) throw e; await sleep(20000 * (i + 1)); }
  }
}
async function main() {
  const { CIK } = require('../../api/company.js'), T = Object.keys(CIK), [, , oldF, newF] = process.argv;
  let old = {}, was = 0; try { const o = JSON.parse(fs.readFileSync(oldF)); old = o.by; was = Date.parse(o.full) || 0; } catch (e) { /* first run */ }
  /* the numbers are read again once a day; in between only for companies with something new, to go easy on the site */
  const full = Date.now() - was > 22 * 36e5 || !Object.values(old).some(c => c.q.some(x => x.fq));
  /* right after a change to the code, the new version of the site may need a few minutes to be up */
  for (let i = 0; !(await get('t=NVDA')).q[0].fq; i++) { if (i === 15) throw new Error('the site does not name the quarters yet'); await sleep(20000); }
  const by = {}, failed = [];
  const work = async () => {
    while (T.length) {
      const t = T.shift(), k = 't=' + encodeURIComponent(t);
      try {
        const r = await get(k + '&part=reports'), o = old[t], l = o && o.q[o.q.length - 1], newest = r.at.map(a => new Date(a).toISOString()).sort().pop();
        const same = l && l.at && newest && Math.abs(gap(l.at, newest)) < 1, waiting = l && l.rv == null && gap(l.at, new Date()) < 60;
        by[t] = !full && same && !waiting ? o : company(await get(k), r.at);
      }
      catch (e) { failed.push(`${t} (${e.message})`); if (old[t]) by[t] = old[t]; }
    }
  };
  await Promise.all([work(), work(), work()]);
  if (failed.length) console.log('Not updated:', failed.join(', '));
  if (failed.length > 20) throw new Error('too many companies failed');
  fs.writeFileSync(newF, JSON.stringify({ at: new Date().toISOString(), full: new Date(full ? Date.now() : was).toISOString(), by }));
  console.log(Object.keys(by).length, 'companies saved');
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
