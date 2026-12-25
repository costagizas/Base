/* The rest of the US economic calendar for the Macro page (api/macro.js has the Labor Department part).
     /api/calendar   { dates: [{ id, at, per, ... }], rows: { gdp: [['2026-Q3', 4.3], ...], ... }, off: [...] }
   Free official sources, no key needed: BEA (GDP, PCE), Census Bureau (retail sales, housing, trade...),
   Federal Reserve (decisions, speeches, factory output), EIA (oil and gas stocks), TreasuryDirect (auctions).
   Jobless claims: the Labor Department turns away automated readers, so their numbers need a free FRED key,
   saved in Vercel as FRED_API_KEY. Without it the date shows and the result stays empty.
   "off" lists the sources that did not answer. */
const zlib = require('zlib');
const { get, eastern, shared } = require('./macro.js').tools;
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;

/* ---- dates that have no feed. Month-day, Eastern time. Read Dec 24, 2026 from the Census Bureau's calendar,
   the Fed's meeting page and the EIA's schedules. Add 2028 when they publish it. ---- */
const CENSUS = {
  retail: ['08:30', 1, '12-16', '01-15 02-17 03-16 04-16 05-14 06-16 07-16 08-16 09-16 10-15 11-16 12-15'],
  starts: ['08:30', 1, '12-17', '01-20 02-18 03-17 04-20 05-18 06-17 07-20 08-17 09-21 10-19 11-17 12-16'],
  newhome: ['10:00', 1, '12-23', '01-27 02-24 03-23 04-23 05-25 06-24 07-26 08-24 09-24 10-26 11-24 12-22'],
  durable: ['08:30', 1, '12-23', '01-27 02-25 03-25 04-27 05-27 06-25 07-28 08-25 09-27 10-27 11-24 12-22'],
  trade: ['08:30', 2, '12-08', '01-07 02-04 03-09 04-06 05-05 06-09 07-07 08-05 09-08 10-06 11-04 12-07'],
  constr: ['10:00', 2, '12-01', '01-04 02-01 03-01 04-01 05-03 06-01 07-01 08-02 09-01 10-01 11-01 12-01'],
  factory: ['10:00', 2, '12-03', '01-07 02-03 03-04 04-02 05-04 06-03 07-02 08-03 09-02 10-04 11-03 12-02'],
  whole: ['10:00', 2, '12-09', '01-08 02-09 03-10 04-08 05-10 06-09 07-09 08-09 09-10 10-07 11-08 12-08'],
  businv: ['10:00', 2, '12-16', '01-15 02-17 03-16 04-16 05-14 06-16 07-16 08-16 09-16 10-15 11-16 12-15']
};
const FOMC = ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17'];
/* Weeks when a holiday moves the report: usual day -> new day and time */
const CRUDE = { '2027-01-20': '2027-01-21', '2027-02-17': '2027-02-18', '2027-06-02': '2027-06-03', '2027-07-07': '2027-07-08', '2027-09-08': '2027-09-09', '2027-10-13': '2027-10-14' };
const GAS = { '2026-12-24': '2026-12-23', '2027-11-11': '2027-11-10', '2027-11-25': '2027-11-24' };
const CLAIMS = { '2026-12-24': '2026-12-23', '2027-11-11': '2027-11-10', '2027-11-25': '2027-11-24' };

const iso = t => new Date(t).toISOString().slice(0, 10);
const add = (d, n) => iso(Date.parse(d) + n * DAY);
const months = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 - n, 1)).toISOString().slice(0, 7);
const quarter = d => { const y = +d.slice(0, 4), q = Math.floor((+d.slice(5, 7) - 1) / 3); return q ? `${y}-Q${q}` : `${y - 1}-Q4`; };
const pct = (v, i, n, d = 1) => v[i - n] ? Number(((v[i][1] / v[i - n][1] - 1) * 100).toFixed(d)) + 0 : null;
const change = (v, n = 1) => v.map((r, i) => [r[0], pct(v, i, n)]).filter(r => r[1] !== null);
const scale = (v, k, d) => v.map(r => [r[0], Number((r[1] * k).toFixed(d)) + 0]);
const text = s => (s || '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/* One file out of a zip: the named one, or the first */
function unzip(b, name) {
  let p = b.readUInt32LE(b.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')) + 16);
  while (name && b.readUInt32LE(p) === 0x02014b50 && b.toString('latin1', p + 46, p + 46 + b.readUInt16LE(p + 28)) !== name) p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  if (b.readUInt32LE(p) !== 0x02014b50) throw new Error(`no ${name || 'file'} in zip`);
  const size = b.readUInt32LE(p + 20), at = b.readUInt32LE(p + 42);
  const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + size);
  return (b.readUInt16LE(p + 10) ? zlib.inflateRawSync(raw) : raw).toString('latin1').replace(/\r\n/g, '\n');
}

/* The rows of one sheet in an .xlsx file, as { A: ..., B: ... } */
function sheet(b, name) {
  const words = [...unzip(b, 'xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => text([...m[1].matchAll(/<t[^>]*>([^<]*)</g)].map(x => x[1]).join('')));
  return [...unzip(b, name).matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
    const c = {};
    for (const [, col, a, v] of row.matchAll(/<c r="([A-Z]+)\d+"([^>]*)>(?:<f[^>]*>[^<]*<\/f>|<f[^>]*\/>)?<v>([^<]*)<\/v>/g)) c[col] = /t="s"/.test(a) ? words[+v] : v;
    return c;
  });
}

/* Every GDP estimate as it was first published: { '2026-Q3': [['2026-12-23', 4.3, 'Third'], ['2026-11-25', 4.3, 'Second'], ...] }, newest first */
async function gdpEstimates() {
  const b = Buffer.from(await (await get('https://apps.bea.gov/national/xls/gdp-gdi-vintage-history.xlsx', { signal: AbortSignal.timeout(15000) })).arrayBuffer());
  const out = {};
  let q = null;
  for (const c of sheet(b, 'xl/worksheets/sheet2.xml')) {
    const m = /^(\d{4})\s*Q(\d)/.exec(c.A || ''), d = /^([A-Z][a-z]{2})[a-z]*\.? (\d+), (\d{4})/.exec(c.G || ''), n = parseFloat(c.E);
    if (m) out[q = `${m[1]}-Q${m[2]}`] = [];
    else if (q && d && Number.isFinite(n)) out[q].push([`${d[3]}-${String(MON.indexOf(d[1]) + 1).padStart(2, '0')}-${d[2].padStart(2, '0')}`, n, c.B]);
  }
  if (Object.keys(out).length < 8) throw new Error('BEA estimate history has a new layout');
  return out;
}

/* ---- BEA: every national accounts series is in two text files, one line per number ---- */
async function bea(now) {
  const file = async n => {
    const r = await get(`https://apps.bea.gov/national/Release/TXT/NipaData${n}.txt`, { signal: AbortSignal.timeout(25000) });
    const t = await r.text();
    return {
      at: Date.parse(r.headers.get('last-modified') || '') || now,
      series: code => {
        const i = t.indexOf(`\n${code},`), out = [];
        if (i < 0) throw new Error(`BEA has no ${code}`);
        for (const l of t.slice(i + 1, i + 40000).split(/\r?\n/)) {
          const m = /^([A-Z0-9]+),(\d{4})([MQ])(\d+),"?([-\d.,]+)"?$/.exec(l);
          if (!m || m[1] !== code) break;
          out.push([m[3] === 'Q' ? `${m[2]}-Q${m[4]}` : `${m[2]}-${m[4]}`, parseFloat(m[5].replace(/,/g, ''))]);
        }
        return out;
      }
    };
  };
  const [dates, q, m, est] = await Promise.all([get('https://apps.bea.gov/API/signup/release_dates.json').then(r => r.json()), file('Q'), file('M'), gdpEstimates().catch(e => { console.error('gdp estimates', e.message); return null; })]);
  const list = (name, id, per) => (dates[name] ? dates[name].release_dates : []).map(s => {
    const at = Date.parse(s), d = iso(at);
    return { id, at, per: per(d) };
  });
  const out = [...list('Gross Domestic Product', 'gdp', quarter), ...list('Personal Income and Outlays', 'pce', d => months(d, 1))];
  if (!out.length) throw new Error('BEA sent no dates');
  /* GDP comes out three times per quarter. Until the file is newer than the report, the old estimate must not pass for the new one. */
  const last = out.filter(e => e.id === 'gdp' && e.at <= now).sort((a, b) => b.at - a.at)[0];
  if (last && q.at < last.at - 5 * MIN) last.wait = 1;
  const p = m.series('DPCERG'), c = m.series('DPCCRG'), gdp = q.series('A191RL');
  /* The second and third report on a quarter follow the estimate before them, not the quarter before */
  const NTH = ['Advance', '2nd estimate', '3rd estimate'], per = {};
  for (const e of out.filter(x => x.id === 'gdp').sort((x, y) => x.at - y.at)) {
    const d = iso(e.at), n = per[e.per] = (per[e.per] || 0) + 1, all = (est && est[e.per]) || [], k = all.findIndex(v => v[0] === d);
    e.nth = NTH[n - 1] || '';
    if (n > 1) { const older = k >= 0 ? all[k + 1] : all.find(v => v[0] < d); e.prev = older ? older[1] : null; }
    else { const y = +e.per.slice(0, 4), qn = +e.per.slice(6), last = est && (est[qn > 1 ? `${y}-Q${qn - 1}` : `${y - 1}-Q4`] || []).find(v => v[0] <= d); if (last) e.prev = last[1]; }
    if (k >= 0) { e.act = all[k][1]; delete e.wait; }
  }
  return { dates: out, rows: { gdp, pcem: change(p), pcey: change(p, 12), cpcem: change(c), cpcey: change(c, 12), income: change(m.series('A065RC')), spend: change(m.series('DPCERC')) } };
}

/* ---- Census Bureau: each survey is a zip with one CSV ---- */
async function survey(code, want) {
  const r = await get(`https://www.census.gov/econ_getzippedfile/?programCode=${code}`, { signal: AbortSignal.timeout(20000) });
  const t = unzip(Buffer.from(await r.arrayBuffer())), part = (from, to) => { const i = t.search(from), s = t.slice(i); const j = s.slice(5).search(to); return (j < 0 ? s : s.slice(0, j + 5)).split('\n'); };
  const index = lines => { const o = {}; for (const l of lines) { const m = /^(\d+),([^,]+)/.exec(l); if (m) o[m[2].trim()] = m[1]; } return o; };
  const cat = index(part(/^CATEGORIES\s*$/m, /^(DATA|ERROR|GEO) /m)), typ = index(part(/^DATA TYPES\s*$/m, /^(ERROR|GEO|TIME) /m));
  const per = {};
  for (const l of part(/^per_idx,per_name\s*$/m, /^DATA\s*$/m)) { const m = /^(\d+),(\w{3})-(\d{4})/.exec(l); if (m) per[m[1]] = `${m[3]}-${String(MON.indexOf(m[2]) + 1).padStart(2, '0')}`; }
  const lines = part(/^per_idx,cat_idx,/m, /^\s*$/m), head = lines[0].trim().split(','), col = n => head.indexOf(n), out = {};
  const c = { p: col('per_idx'), c: col('cat_idx'), d: col('dt_idx'), e: col('et_idx'), g: col('geo_idx'), a: col('is_adj'), v: col('val') };
  const keys = Object.fromEntries(Object.entries(want).map(([k, [x, y]]) => [`${cat[x]}|${typ[y]}`, k]));
  for (const l of lines.slice(1)) {
    const f = l.split(','), k = keys[`${f[c.c]}|${f[c.d]}`], n = parseFloat(f[c.v]);
    if (k && f[c.a] === '1' && f[c.g] === '1' && (c.e < 0 || f[c.e] === '0') && per[f[c.p]] && Number.isFinite(n)) (out[k] = out[k] || []).push([per[f[c.p]], n]);
  }
  for (const k in want) if (!out[k]) throw new Error(`Census ${code} has no ${k}`);
  return out;
}
/* Wholesale inventories come out twice: an advance estimate, then the full report. Census names the advance number on both pages */
async function advance() {
  const page = u => get(u).then(r => r.text()).then(t => t.replace(/<[^>]*>/g, ' ').replace(/&\w+;/g, ' ').replace(/\s+/g, ' ')).catch(e => { console.error('advance', e.message); return ''; });
  const [full, early] = await Promise.all([page('https://www.census.gov/wholesale/current/index.html'), page('https://www.census.gov/econ/indicators/current/index.html')]);
  const row = (month, year, how, n) => { const m = MON.indexOf(month.slice(0, 3)) + 1; return m && [`${year}-${String(m).padStart(2, '0')}`, /unchanged/.test(how) ? 0 : (how === 'down' ? -1 : 1) * parseFloat(n)]; };
  const a = /Total inventories of merchant.*? to (\w+) (\d{4}) percent change was (?:un)?revised from the advance estimate of (up|down|(?:virtually )?unchanged) ?([\d.]*)/.exec(full);
  const b = /Indicators Report - (\w+) (\d{4})/.exec(early), c = /Wholesale inventories for \w+, .*? billion, (up|down|(?:virtually )?unchanged) ?([\d.]*)/.exec(early);
  const out = [a && row(a[1], a[2], a[3], a[4]), b && c && row(b[1], b[2], c[1], c[2])].filter(r => r && Number.isFinite(r[1]));
  if (!out.length) console.error('advance: Census pages have a new layout');
  return out;
}
const SURVEYS = {
  retail: () => survey('MARTS', { retail: ['44X72', 'MPCSM'], retailx: ['44Y72', 'MPCSM'] }),
  starts: async () => { const s = await survey('RESCONST', { starts: ['ASTARTS', 'TOTAL'], permits: ['APERMITS', 'TOTAL'] }); return { starts: scale(s.starts, .001, 2), permits: scale(s.permits, .001, 2) }; },
  newhome: () => survey('RESSALES', { newhome: ['ASOLD', 'TOTAL'] }),
  durable: () => survey('M3ADV', { durable: ['MDM', 'MPCNO'], durablex: ['DXT', 'MPCNO'] }),
  trade: async () => ({ trade: scale((await survey('FTD', { t: ['BOPGS', 'BAL'] })).t, .001, 1) }),
  constr: async () => ({ constr: change((await survey('VIP', { t: ['AXXXX', 'T'] })).t) }),
  factory: () => survey('M3', { factory: ['MTM', 'MPCNO'] }),
  whole: async () => { const [s, wholeadv] = await Promise.all([survey('MWTS', { t: ['42', 'IM'] }), advance()]); return { whole: change(s.t), wholeadv }; },
  businv: () => survey('MTIS', { businv: ['TOTBUS', 'MPCIM'] })
};

/* ---- Federal Reserve ---- */
async function fed(now) {
  const [j, moves] = await Promise.all([get('https://www.federalreserve.gov/json/calendar.json').then(r => r.text()), get('https://www.federalreserve.gov/monetarypolicy/openmarket.htm').then(r => r.text())]);
  const from = iso(now - 70 * DAY), to = iso(now + 100 * DAY), out = [];
  for (const e of JSON.parse(j.replace(/^\uFEFF/, '')).events) {
    if (!e || !e.month || e.month < from.slice(0, 7) || e.month > to.slice(0, 7)) continue;
    const T = /(\d+):(\d+)\s*([ap])/i.exec(e.time || ''), title = text(e.title);
    if (e.type === 'Other' && /^Holiday/.test(title)) { const d = `${e.month}-${String(parseInt(e.days, 10)).padStart(2, '0')}`; out.push({ id: 'holiday', at: eastern(d, '00:00'), per: d, what: title.replace(/^Holiday\s*[-–]\s*/, '') }); continue; }
    if (!T) continue;
    const time = `${String(+T[1] % 12 + (/p/i.test(T[3]) ? 12 : 0)).padStart(2, '0')}:${T[2]}`;
    for (const day of String(e.days).split(',')) {
      const n = parseInt(day.split('-').pop(), 10), d = `${e.month}-${String(n).padStart(2, '0')}`;
      if (!n) continue;
      const put = (id, more) => out.push({ id, at: eastern(d, time), per: d, ...more });
      if (e.type === 'FOMC') {
        if (/minutes/i.test(title)) put('minutes'); else if (/press conf/i.test(title)) put('presser'); else if (/meeting/i.test(title)) put('fomc');
      } else if (e.type === 'Beige') put('beige');
      else if (e.type === 'Speeches' || e.type === 'Testimony') {
        const who = title.replace(/^[^-–]*[-–]\s*/, '');
        put('speak', { who, about: text(e.description), where: text(e.location), top: /^Chair(man)? /.test(who) ? 1 : 0 });
      } else if (e.type === 'Stat' && /^G\.17/.test(title)) out.push({ id: 'ip', at: eastern(d, time), per: months(d, 1), day: d });
    }
  }
  if (!out.length) throw new Error('the Fed sent no dates');
  for (const d of FOMC) if (!out.some(e => e.id === 'fomc' && e.per === d)) {
    out.push({ id: 'fomc', at: eastern(d, '14:00'), per: d }, { id: 'presser', at: eastern(d, '14:30'), per: d });
    const m = add(d, 21);
    if (!out.some(e => e.id === 'minutes' && e.per === m)) out.push({ id: 'minutes', at: eastern(m, '14:00'), per: m });
  }
  /* Every change of the target range, newest first. It counts from the day after the meeting. The upper end is shown. */
  const plain = text(moves), rate = [];
  let year = 0;
  for (const m of plain.matchAll(/(20\d\d) Date Increase|(January|February|March|April|May|June|July|August|September|October|November|December) (\d+)[ *]+(?:\d+|\.\.\.) (?:[\d-]+|\.\.\.) ([\d.]+)(?:-([\d.]+))?/g)) {
    if (m[1]) year = +m[1]; else if (year) rate.push([`${year}-${String(MON.indexOf(m[2].slice(0, 3)) + 1).padStart(2, '0')}-${m[3].padStart(2, '0')}`, parseFloat(m[5] || m[4])]);
  }
  rate.sort((a, b) => a[0] < b[0] ? -1 : 1);
  const rows = {};
  /* Meetings before the listed ones come from the change list alone, so the history shows changes */
  if (rate.length) {
    const met = out.filter(e => e.id === 'fomc' && e.at <= now).map(e => e.per), at = d => { const r = rate.filter(x => x[0] <= add(d, 1)).pop(); return r && [d, r[1]]; };
    rows.fomc = [...rate.map(r => [add(r[0], -1), r[1]]).filter(r => !met.includes(r[0])), ...met.map(at).filter(Boolean)].sort((a, b) => a[0] < b[0] ? -1 : 1);
  }
  const ip = out.filter(e => e.id === 'ip' && e.at <= now).sort((a, b) => b.at - a.at);
  for (const e of ip.slice(0, 2)) {
    const t = await get(`https://www.federalreserve.gov/releases/g17/${e.day.replace(/-/g, '')}/g17.txt`).then(r => r.text()).catch(() => null);
    const g = t && factoryOutput(t, e.per);
    if (g) { Object.assign(rows, g); break; }
  }
  out.forEach(e => { delete e.day; });
  return { dates: out, rows };
}
/* The summary table has the last six months, ending with the month the report covers */
function factoryOutput(t, per) {
  const nums = s => (s.match(/-?\d*\.\d+/g) || []).map(Number), tag = v => v.slice(-6).map((n, i, L) => [months(`${per}-01`, L.length - 1 - i), n]);
  const a = /^ *Total index +\|([^|]+)\|([^|]+)\|/m.exec(t), b = /^ *Total industry +\|?([^\n]*)$/m.exec(t);
  if (!a || nums(a[2]).length < 6) return null;
  const out = { ip: tag(nums(a[2])) }, u = b && b[1].split('|').map(nums).reverse().find(x => x.length === 6 && x.every(n => n > 50 && n < 100));
  if (u) out.caputil = tag(u);
  return out;
}

/* ---- EIA: weekly stocks, from ir.eia.gov, the site EIA keeps for release-time downloads.
   (www.eia.gov turns away automated readers.) Oil comes only as a PDF there, gas as an old Excel file. ---- */
const eia = async path => Buffer.from(await (await get(`https://ir.eia.gov/${path}`, { headers: { 'User-Agent': 'economic-calendar/1.0' }, signal: AbortSignal.timeout(15000) })).arrayBuffer());

/* The words on the first page of a PDF, in drawing order: one entry per placed piece of text */
function pdfText(b) {
  const s = b.toString('latin1');
  const obj = n => { const m = new RegExp(`(?:^|\\n)${n} 0 obj\\b`).exec(s); return m ? [m.index, s.slice(m.index, s.indexOf('endobj', m.index))] : [0, '']; };
  const body = n => {
    const [i, o] = obj(n), m = /stream\r?\n/.exec(o), len = m && /\/Length (\d+)(?! \d+ R)/.exec(o.slice(0, m.index));
    if (!len) throw new Error('unreadable PDF');
    const a = i + m.index + m[0].length, raw = b.subarray(a, a + +len[1]);
    return (/FlateDecode/.test(o.slice(0, m.index)) ? zlib.inflateSync(raw) : raw).toString('latin1');
  };
  const page = obj(/\/Kids \[ (\d+)/.exec(s)[1])[1], fonts = {};
  const uni = h => (h.match(/.{4}/g) || []).map(x => String.fromCharCode(parseInt(x, 16))).join('');
  for (const [, name, n] of page.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
    const map = fonts[name] = {}, t = body(/\/ToUnicode (\d+)/.exec(obj(n)[1])[1]);
    for (const [, block] of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const [, a, c] of block.matchAll(/<(\w+)> <(\w+)>/g)) map[a.toUpperCase()] = uni(c);
    for (const [, block] of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const [, a, z, c] of block.matchAll(/<(\w+)> <(\w+)> <(\w+)>/g)) for (let k = parseInt(a, 16), q = 0; k <= parseInt(z, 16); k++, q++) map[k.toString(16).toUpperCase().padStart(4, '0')] = String.fromCharCode(parseInt(c, 16) + q);
  }
  const out = [];
  let font = {}, cur = '';
  for (const [, f, hex, brk] of body(/\/Contents (\d+)/.exec(page)[1]).matchAll(/\/(F\d+) [\d.]+ Tf|<(\w+)> Tj|(\bTm\b|\bET\b)/g)) {
    if (f) font = fonts[f] || {};
    else if (hex) cur += (hex.toUpperCase().match(/.{4}/g) || []).map(x => font[x] || '').join('');
    else if (brk && cur) { out.push(cur.trim()); cur = ''; }
  }
  return out.filter(Boolean);
}
/* Table 1: stocks this week, a week ago and the difference, in millions of barrels. Further down, the stock change
   per day in both weeks, in thousands. The two must agree, so that a new layout can't show a wrong number. */
async function crude() {
  const w = pdfText(await eia('wpsr/overview.pdf')), num = x => parseFloat(x.replace(/,/g, '')), three = i => w.slice(i + 1, i + 4).map(num);
  const d = /Week Ending (\d+)\/(\d+)\/(\d{4})/.exec(w.join(' ')), i = w.findIndex(x => /^Commercial \(Excluding SPR\)/.test(x)), j = w.findIndex(x => /^Commercial Stock Change/.test(x));
  if (!d || i < 0 || j < 0) throw new Error('EIA oil report has a new layout');
  const per = `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}`, [a, b, diff] = three(/^\d$/.test(w[i + 1]) ? i + 1 : i) /* a lone digit is the footnote mark */, [day, before] = three(j), week = x => Number((x * 7 / 1000).toFixed(1)) + 0;
  if (![a, b, diff, day, before].every(Number.isFinite) || Math.abs(a - b - diff) > .11 || Math.abs(week(day) - diff) > .11) throw new Error('EIA oil numbers do not add up');
  return { crude: [[add(per, -7), week(before)], [per, diff]] };
}

/* Dates and one column of numbers from the first sheet of an old .xls file */
function xlsColumn(b, column) {
  const size = 1 << b.readUInt16LE(30), at = n => (n + 1) * size, fat = [];
  for (let i = 0; i < Math.min(109, b.readUInt32LE(44)); i++) { const n = b.readUInt32LE(76 + i * 4); for (let k = 0; k < size; k += 4) fat.push(b.readUInt32LE(at(n) + k)); }
  const chain = n => { const out = []; while (n < 0xfffffff0 && out.length <= fat.length) { out.push(b.subarray(at(n), at(n) + size)); n = fat[n]; } return Buffer.concat(out); };
  const dir = chain(b.readUInt32LE(48));
  let book = null;
  for (let i = 0; i < dir.length; i += 128) if (/^(Workbook|Book)$/.test(dir.toString('utf16le', i, i + Math.max(0, dir.readUInt16LE(i + 64) - 2)))) book = chain(dir.readUInt32LE(i + 116));
  if (!book) throw new Error('unreadable Excel file');
  const rk = v => { const n = v & 2 ? v >> 2 : (() => { const f = Buffer.alloc(8); f.writeInt32LE(v & ~3, 4); return f.readDoubleLE(0); })(); return v & 1 ? n / 100 : n; };
  const cells = {}, put = (r, c, v) => { (cells[r] = cells[r] || {})[c] = v; };
  let depth = 0;
  for (let p = 0; p + 4 <= book.length;) {
    const type = book.readUInt16LE(p), len = book.readUInt16LE(p + 2), q = p + 4;
    if (type === 0x809) depth++; /* the first part is the workbook itself, the second is the first sheet */
    if (depth > 2) break;
    if (depth === 2) {
      if (type === 0x203) put(book.readUInt16LE(q), book.readUInt16LE(q + 2), book.readDoubleLE(q + 6));
      if (type === 0x27e) put(book.readUInt16LE(q), book.readUInt16LE(q + 2), rk(book.readInt32LE(q + 6)));
      if (type === 0xbd) for (let k = 0, c = book.readUInt16LE(q + 2); k < (len - 6) / 6; k++) put(book.readUInt16LE(q), c + k, rk(book.readInt32LE(q + 6 + k * 6)));
    }
    p = q + len;
  }
  return Object.keys(cells).map(Number).sort((x, y) => x - y).map(r => [cells[r][0], cells[r][column]]).filter(r => r[0] > 36000 && Number.isFinite(r[1])).map(r => [iso((r[0] - 25569) * DAY), r[1]]);
}
async function gas() {
  const [h, j] = await Promise.allSettled([eia('ngs/ngshistory.xls').then(b => xlsColumn(b, 9)), eia('ngs/wngsr.json').then(b => JSON.parse(b.toString('utf8').replace(/^\uFEFF/, '')))]);
  if (h.status === 'rejected') console.error('gas history', h.reason.message);
  const v = h.status === 'fulfilled' ? h.value : [], rows = v.map((r, i) => i ? [r[0], r[1] - v[i - 1][1]] : null).filter(Boolean);
  const n = j.status === 'fulfilled' && j.value;
  if (n && !rows.some(r => r[0] === n.current_week)) rows.push([n.current_week, n.series[0].calculated.net_change]);
  if (!rows.length) throw new Error('EIA sent no gas stocks');
  return { gas: rows };
}

/* ---- Treasury auctions of notes and bonds. The result is the highest yield accepted ---- */
async function auctions() {
  const td = q => get(`https://www.treasurydirect.gov/TA_WS/securities/${q}`).then(r => r.json());
  const [n, b, t, up] = await Promise.all([td('auctioned?format=json&days=200&type=Note'), td('auctioned?format=json&days=200&type=Bond'), td('auctioned?format=json&days=400&type=TIPS'), td('upcoming?format=json')]);
  const dates = [], rows = {}, seen = {};
  for (const a of [...n, ...b, ...t, ...up]) {
    const y = parseInt(a.originalSecurityTerm, 10), T = /(\d+):(\d+) ([AP])/.exec(a.competitiveAuctionCloseTime || ''), d = (a.competitiveAuctionCloseDate || '').slice(0, 10);
    if (!/^(Note|Bond|TIPS)$/.test(a.type) || !y || !T || !d || seen[a.cusip + d]) continue;
    seen[a.cusip + d] = 1;
    const id = (a.type === 'TIPS' ? 'tp' : 'au') + y, hi = parseFloat(a.highYield), btc = parseFloat(a.bidToCoverRatio);
    dates.push({ id, at: eastern(d, `${String(+T[1] % 12 + (T[3] === 'P' ? 12 : 0)).padStart(2, '0')}:${T[2]}`), per: d, size: Math.round(a.offeringAmount / 1e9) || 0, ...(btc ? { btc } : {}) });
    if (Number.isFinite(hi)) (rows[id] = rows[id] || []).push([d, hi]);
  }
  if (!dates.length) throw new Error('Treasury sent no auctions');
  Object.values(rows).forEach(v => v.sort((x, y) => x[0] < y[0] ? -1 : 1));
  return { dates, rows };
}

/* ---- jobless claims, only with a key. FRED's terms do not allow stored copies, so each visit asks FRED (/api/calendar?part=claims) ---- */
async function claims() {
  const s = async id => (await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&file_type=json&sort_order=desc&limit=20&api_key=${process.env.FRED_API_KEY}`).then(r => r.json())).observations.map(o => [o.date, parseFloat(o.value) / 1000]).filter(r => Number.isFinite(r[1])).reverse();
  const [a, b] = await Promise.all([s('ICSA'), s('CCSA')]);
  return { claims: a, contin: scale(b, .001, 2) };
}

/* The first estimate of productivity and labor costs per quarter. The Labor Department's own feed only has the latest one */
async function firsts() {
  const s = async id => (await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&file_type=json&output_type=4&realtime_start=${iso(Date.now() - 400 * DAY)}&realtime_end=9999-12-31&observation_start=${iso(Date.now() - 370 * DAY)}&api_key=${process.env.FRED_API_KEY}`).then(r => r.json())).observations.map(o => [`${o.date.slice(0, 4)}-Q${(+o.date.slice(5, 7) + 2) / 3}`, parseFloat(o.value)]).filter(r => Number.isFinite(r[1]));
  const [prod, ulc] = await Promise.all([s('PRS85006092'), s('PRS85006112')]);
  return { prod, ulc };
}

/* ---- estimates by two regional Fed banks, shown as Forecast. They are not Wall Street's consensus, so the page names the bank ---- */
/* New York Fed Staff Nowcast: one GDP estimate a week per quarter. Its terms allow business use with credit */
async function newYork() {
  const b = Buffer.from(await (await get('https://www.newyorkfed.org/medialibrary/Research/Interactives/Data/NowCast/Downloads/New-York-Fed-Staff-Nowcast_download_data.xlsx', { signal: AbortSignal.timeout(15000) })).arrayBuffer());
  const all = sheet(b, 'xl/worksheets/sheet2.xml'), [head, ...rows] = all.slice(all.findIndex(r => r.A === 'Forecast Date')), out = {};
  for (const r of rows) for (const c in head) {
    const q = /^(\d{4})Q(\d)$/.exec(head[c]), v = parseFloat(r[c]);
    if (q && +r.A > 40000 && Number.isFinite(v)) (out[`${q[1]}-Q${q[2]}`] = out[`${q[1]}-Q${q[2]}`] || []).push([iso((r.A - 25569) * DAY), v]);
  }
  if (!Object.keys(out).length) throw new Error('New York Fed file has a new layout');
  return out;
}
/* Cleveland Fed inflation nowcast: CPI and PCE, every business day. NONCOMMERCIAL USE ONLY.
   Before the site charges anyone, get the bank's written permission or set this to false */
const CLEVELAND = true;
async function cleveland() {
  const NAMES = { 'CPI Inflation': 'cpi', 'Core CPI Inflation': 'core', 'PCE Inflation': 'pcem', 'Core PCE Inflation': 'cpcem' }, YEAR = { cpi: 'cpiy', core: 'corey', pcem: 'pcey', cpcem: 'cpcey' }, out = {};
  await Promise.all(['month', 'year'].map(async p => {
    const j = await (await get(`https://www.clevelandfed.org/-/media/files/webcharts/inflationnowcasting/nowcast_${p}.json?sc_lang=en`, { signal: AbortSignal.timeout(20000) })).json();
    for (const c of j.slice(-6)) for (const d of c.dataset) {
      /* The line stops the day before the real number comes out, so its last point is the final estimate */
      const [y, m] = c.chart.subcaption.split('-'), k = NAMES[d.seriesname], v = parseFloat((d.data.filter(x => x.value).pop() || {}).value);
      if (k && Number.isFinite(v)) (out[p === 'year' ? YEAR[k] : k] = out[p === 'year' ? YEAR[k] : k] || []).push([`${y}-${m.padStart(2, '0')}`, Number(v.toFixed(1)) + 0]);
    }
  }));
  if (Object.keys(out).length < 8) throw new Error('Cleveland Fed file has a new layout');
  return out;
}

/* ---- put together ---- */
function fixed(now) {
  const out = [], a = now - 70 * DAY, b = now + 100 * DAY;
  for (const [id, [time, lag, old, next]] of Object.entries(CENSUS)) for (const d of [`2026-${old}`, ...next.split(' ').map(x => `2027-${x}`)]) out.push({ id, at: eastern(d, time), per: months(d, lag) });
  /* Weekly reports: Wednesday or Thursday, about the week that ended before */
  for (let t = Date.parse(iso(a)); t < b; t += DAY) {
    const day = new Date(t).getUTCDay(), d = iso(t);
    if (day === 3) out.push({ id: 'crude', at: CRUDE[d] ? eastern(CRUDE[d], '12:00') : eastern(d, '10:30'), per: add(d, -5) });
    if (day === 4) {
      out.push({ id: 'gas', at: GAS[d] ? eastern(GAS[d], '12:00') : eastern(d, '10:30'), per: add(d, -6) });
      out.push({ id: 'claims', at: eastern(CLAIMS[d] || d, '08:30'), per: add(d, -5), per2: add(d, -12) });
    }
  }
  return out;
}
/* When to ask a source again: just after its next report, every 10 minutes while a result is missing, else after 6 hours */
const wait = (dates, ids, key) => d => {
  const now = Date.now(), mine = dates.filter(e => ids.includes(e.id)), has = e => (d.rows || d)[key || e.id];
  if (mine.some(e => e.at < now && e.at > now - 8 * HOUR && (e.wait || (has(e) && !has(e).some(r => r[0] === e.per))))) return 10 * MIN;
  const next = Math.min(...mine.filter(e => e.at > now).map(e => e.at));
  return Math.max(2 * MIN, Math.min(6 * HOUR, next - now + 2 * MIN));
};

async function load() {
  const now = Date.now(), base = fixed(now), off = [];
  const src = (name, ttl, fn) => shared(name, ttl, fn).catch(() => { off.push(name); return null; });
  const own = (ids, key) => d => wait(d.dates, ids, key)(d);
  const jobs = [src('bea', d => Math.min(own(['gdp'])(d), own(['pce'], 'pcem')(d)), () => bea(Date.now())), src('fed', d => Math.min(own(['ip'])(d), own(['fomc'])(d), 3 * HOUR), () => fed(Date.now())), src('auctions', d => Math.min(3 * HOUR, wait(d.dates, [...new Set(d.dates.map(e => e.id))])(d)), auctions)];
  const nums = [...Object.keys(SURVEYS).map(k => src(k, wait(base, [k]), SURVEYS[k])), src('crude', wait(base, ['crude']), crude), src('gas', wait(base, ['gas']), gas)];
  const banks = Promise.all([src('newyork', 3 * HOUR, newYork), CLEVELAND ? src('cleveland', 3 * HOUR, cleveland) : null]);
  const whole = await Promise.all(jobs), flat = await Promise.all(nums), [ny, cle] = await banks;
  const dates = [...base, ...whole.filter(Boolean).flatMap(w => w.dates)].filter(e => e.at > now - 60 * DAY && e.at < now + 90 * DAY).sort((a, b) => a.at - b.at);
  const rows = {};
  for (const r of [...whole.filter(Boolean).map(w => w.rows), ...flat.filter(Boolean)]) for (const k in r) rows[k] = r[k].slice(-14);
  /* The full wholesale report follows the advance estimate of the same month */
  for (const e of dates) if (e.id === 'whole') { const a = (rows.wholeadv || []).find(r => r[0] === e.per); if (a) { e.prev = a[1]; e.est = 1; } else if (e.at < now) e.rev = 1; }
  delete rows.wholeadv;
  /* GDP: the last weekly estimate before the quarter's first report */
  const fc = { ...(cle || {}) };
  for (const e of dates) if (e.id === 'gdp' && e.nth === 'Advance') { const v = ((ny || {})[e.per] || []).filter(r => r[0] < iso(e.at)).pop(); if (v) (fc.gdp = fc.gdp || []).push([e.per, Number(v[1].toFixed(1)) + 0]); }
  return { ok: Object.keys(rows).length > 0, dates, rows, fc, off, at: now };
}
/* How long the whole answer may be shared: until just after the next report, at most half an hour, less while a result is missing */
const KEY = { pce: 'pcem' };
function fresh(j) {
  const now = Date.now(), next = j.dates.find(e => e.at > now && e.id !== 'holiday');
  const late = j.off.length || j.dates.some(e => e.at < now && e.at > now - 8 * HOUR && (e.wait || (j.rows[KEY[e.id] || e.id] && !j.rows[KEY[e.id] || e.id].some(r => r[0] === e.per))));
  return Math.max(MIN, Math.min(late ? 5 * MIN : 30 * MIN, next ? next.at - now + 2 * MIN : 30 * MIN));
}

module.exports = async (req, res) => {
  const part = /[?&]part=(claims|prod)\b/.exec(req.url);
  if (part) {
    const rows = process.env.FRED_API_KEY ? await (part[1] === 'prod' ? firsts() : claims()).catch(e => { console.error(part[1], e.message); return null; }) : null;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: !!rows, rows }));
  }
  const j = await load().catch(e => { console.error('calendar', e.message); return { ok: false }; });
  const s = Math.round((j.ok ? fresh(j) : 2 * MIN) / 1000);
  res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${s}, stale-while-revalidate=60`);
  res.setHeader('Content-Type', 'application/json');
  res.statusCode = 200;
  res.end(JSON.stringify(j));
};
module.exports.config = { maxDuration: 60 };
