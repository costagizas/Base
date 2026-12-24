/* Company financials and filings from the SEC's free EDGAR data (data.sec.gov), for the Research page.
     ?t=NVDA                 12 quarters of income, cash flow and balance sheet numbers
     ?t=NVDA&part=filings    the latest filings, with links to the real documents
   The SEC allows 10 requests a second and asks every tool to name itself with a contact address.
   That address is private, so it lives in Vercel's settings as SEC_CONTACT and never in this public code.
   Every visitor shares the cached answers, so the SEC sees very few requests. */
const API = 'https://data.sec.gov';
/* Accept small differences in how the setting was typed, such as sec_contact or a stray space */
const contactName = Object.keys(process.env).find(k => /^sec.?contact$/i.test(k.trim()));
const CONTACT = contactName ? process.env[contactName].trim() : '';
const MIN = 60e3, DAY = 864e5;
const CIK = {
  MSFT: 789019, AAPL: 320193, NVDA: 1045810, AVGO: 1730168, ORCL: 1341439, CRM: 1108524, AMD: 2488, ADBE: 796343, CSCO: 858877, ACN: 1467373,
  QCOM: 804328, TXN: 97476, INTU: 896878, IBM: 51143, NOW: 1373715, AMAT: 6951, MU: 723125, INTC: 50863, PANW: 1327567, LRCX: 707549,
  GOOGL: 1652044, META: 1326801, NFLX: 1065280, TMUS: 1283699, DIS: 1744489, VZ: 732712, T: 732717, CMCSA: 1166691,
  AMZN: 1018724, TSLA: 1318605, HD: 354950, MCD: 63908, BKNG: 1075531, LOW: 60667, TJX: 109198, SBUX: 829224, NKE: 320187,
  'BRK.B': 1067983, JPM: 19617, V: 1403161, MA: 1141391, BAC: 70858, WFC: 72971, GS: 886982, MS: 895421, AXP: 4962, SPGI: 64040, BLK: 2012383, C: 831001,
  LLY: 59478, UNH: 731766, JNJ: 200406, ABBV: 1551152, MRK: 310158, TMO: 97745, ABT: 1800, ISRG: 1035267, AMGN: 318154, PFE: 78003, DHR: 313616,
  GE: 40545, CAT: 18230, RTX: 101829, UBER: 1543151, HON: 773840, UNP: 100885, BA: 12927, LMT: 936468, DE: 315189, UPS: 1090727,
  WMT: 104169, COST: 909832, PG: 80424, KO: 21344, PEP: 77476, PM: 1413329, MDLZ: 1103982,
  XOM: 2115436, CVX: 93410, COP: 1163165, EOG: 821189, SLB: 87347,
  NEE: 753308, SO: 92122, DUK: 1326160, CEG: 1868275,
  PLD: 1045609, AMT: 1053507, EQIX: 1101239, WELL: 766704,
  LIN: 1707925, SHW: 89800, APD: 2969, FCX: 831259
};
/* Some reports are filed jointly with a subsidiary, and the SEC then lists the parent's numbers under the
   subsidiary's id. Exxon moved to a new holding company in 2026, so its history sits under the old id. */
const ALSO = { XOM: [34088], NEE: [37634], SO: [66904, 1004155], DUK: [17797], CEG: [1168165], PLD: [1045610] };
/* These only report part of their costs under the usual tag, so a gross margin from it would be wrong */
const NOGP = new Set(['UNH', 'MCD', 'XOM', 'CVX', 'COP', 'EOG', 'SLB', 'WELL', 'NEE', 'SO', 'DUK', 'CEG']);
/* Lenders and insurers: "cash minus debt" and gross margin say nothing about them */
const BANK = new Set(['JPM', 'BAC', 'WFC', 'GS', 'MS', 'C', 'AXP', 'BRK.B']);

let slot = 0;
async function sec(path) {
  const now = Date.now(), at = slot = Math.max(now, slot + 130);
  if (at > now) await new Promise(r => setTimeout(r, at - now));
  const r = await fetch(API + path, {
    headers: { 'User-Agent': `ZentraMarkets ${CONTACT}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error(`SEC ${r.status} for ${path}`);
  return r.json();
}

/* ---------- quarters out of the raw XBRL facts ---------- */
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/* Quarterly values of one tag: end date -> value. Reports give some quarters directly and the rest only as
   "since the year began" totals, so those are worked out by subtracting. The newest filing wins, which picks up
   restated numbers and stock splits. */
function flow(facts, tag, unit, kind) {
  const F = facts[tag] && facts[tag].units[unit], out = new Map();
  if (!F) return out;
  const best = new Map();
  for (const f of F) {
    if (!f.start || !/^10-[QK]/.test(f.form)) continue;
    const k = f.start + '|' + f.end, o = best.get(k);
    if (!o || f.filed >= o.filed) best.set(k, f);
  }
  const years = new Map();
  for (const f of best.values()) {
    const n = days(f.start, f.end);
    if (n < 70 || n > 380) continue;
    if (n <= 125) { const o = out.get(f.end); if (!o || f.filed >= o.filed) out.set(f.end, { v: f.val, start: f.start, filed: f.filed }); }
    if (!years.has(f.start)) years.set(f.start, []);
    years.get(f.start).push(f);
  }
  for (const L of years.values()) {
    L.sort((a, b) => (a.end < b.end ? -1 : 1));
    for (let i = 1; i < L.length; i++) {
      const a = L[i - 1], b = L[i], gap = days(a.end, b.end);
      if (gap < 70 || gap > 125 || out.has(b.end)) continue;
      /* an average share count can't be subtracted, so weight it by the number of quarters instead */
      const nq = Math.round(days(b.start, b.end) / 91), up = b.val / a.val;
      /* a split between the two reports leaves them on different share counts: go by the newer one */
      const mix = kind === 'avg' && (up > 1.4 || up < .72);
      out.set(b.end, { v: mix ? b.val : kind === 'avg' ? b.val * nq - a.val * (nq - 1) : b.val - a.val, start: a.end, filed: b.filed, calc: 1, mix });
    }
  }
  return out;
}
function point(facts, tag) {
  const F = facts[tag] && facts[tag].units.USD, out = new Map();
  for (const f of F || []) { if (f.start || !/^10-[QK]/.test(f.form)) continue; const o = out.get(f.end); if (!o || f.filed >= o.filed) out.set(f.end, { v: f.val, filed: f.filed }); }
  return out;
}

const firstFiled = (facts, tag, end) => { const L = ((facts[tag] && facts[tag].units.USD) || []).filter(f => f.end === end && f.start && days(f.start, end) < 125 && f.form === '10-Q'); return L.length ? L.reduce((a, b) => (b.filed < a.filed ? b : a)).val : null; };
/* Adds the facts the SEC filed under a related id */
function merge(j, more) {
  for (const m of more) for (const ns of ['us-gaap', 'dei']) for (const [tag, x] of Object.entries((m.facts && m.facts[ns]) || {})) {
    const to = (j.facts[ns] = j.facts[ns] || {})[tag] = j.facts[ns][tag] || { units: {} };
    for (const u in x.units) to.units[u] = (to.units[u] || []).concat(x.units[u]);
  }
  return j;
}

const TAGS = {
  rv: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'],
  rvOther: ['RevenueFromContractWithCustomerIncludingAssessedTax', 'RegulatedAndUnregulatedOperatingRevenue', 'RealEstateRevenueNet'],
  cor: ['CostOfRevenue', 'CostOfGoodsAndServicesSold'],
  gp: ['GrossProfit'],
  oi: ['OperatingIncomeLoss'],
  pre: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'],
  ni: ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic', 'ProfitLoss'],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  cap: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets', 'PaymentsToAcquireOtherPropertyPlantAndEquipment', 'PaymentsToAcquireOtherProductiveAssets'],
  bb: ['PaymentsForRepurchaseOfCommonStock', 'PaymentsForRepurchaseOfEquity'],
  dv: ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends', 'PaymentsOfOrdinaryDividends']
};
const first = (maps, end) => { for (const m of maps) if (m.has(end)) return m.get(end).v; return null; };
const SPLITS = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 25, 50];

function build(t, j) {
  const g = j.facts['us-gaap'], dei = j.facts.dei || {}, M = {};
  for (const k in TAGS) M[k] = TAGS[k].map(x => flow(g, x, 'USD'));
  const net = flow(g, 'RevenuesNetOfInterestExpense', 'USD');
  const eps = ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted'].map(x => flow(g, x, 'USD/shares'));
  const sh = ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted'].map(x => flow(g, x, 'shares', 'avg'));
  const P = x => point(g, x), I = {
    cash: P('CashAndCashEquivalentsAtCarryingValue'), cash2: P('CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'),
    sti: ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent', 'DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent'].map(P),
    ta: P('Assets'), tl: P('Liabilities'), tle: P('LiabilitiesAndStockholdersEquity'),
    eq: P('StockholdersEquity'), eqn: P('StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'),
    ltn: ['LongTermDebtNoncurrent', 'LongTermDebtAndCapitalLeaseObligations', 'LongTermNotesAndLoans', 'LongTermNotesPayable'].map(P), lt: ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities'].map(P),
    dc: P('DebtCurrent'), ltc: ['LongTermDebtCurrent', 'LongTermDebtAndCapitalLeaseObligationsCurrent', 'NotesPayableCurrent'].map(P), stb: P('ShortTermBorrowings'), cp: P('CommercialPaper')
  };
  const v = (m, e) => (m.has(e) ? m.get(e).v : null), add = (...a) => (a.every(x => x == null) ? null : a.reduce((s, x) => s + (x || 0), 0));
  const pos = x => (x == null || x < 0 ? null : x);
  const ends = [...new Set(M.ni.flatMap(m => [...m.keys()]))].sort().slice(-12);
  const q = ends.map(e => {
    let rv = BANK.has(t) ? v(net, e) : null;
    if (rv == null) { const L = M.rv.map(m => v(m, e)).filter(x => x != null); rv = L.length ? Math.max(...L) : first(M.rvOther, e); }
    const ni = first(M.ni, e), cor0 = BANK.has(t) || NOGP.has(t) ? null : first(M.cor, e);
    const skip = BANK.has(t) || NOGP.has(t);
    let gp = skip ? null : first(M.gp, e);
    if (gp == null && rv != null && cor0 != null) gp = rv - cor0;
    let ep = first(eps, e), s = first(sh, e);
    if (s && ep && ni != null && ni / ep / s > 500) s = ni / ep; /* share count filed in thousands or millions */
    const got = m => (m.find(x => x.has(e)) || { get: () => ({}) }).get(e), own = ni != null && s ? ni / s : null;
    /* quarters worked out by subtracting carry rounding, so profit ÷ shares is closer when the two agree */
    if (own != null && (ep == null || got(sh).mix || (got(eps).calc && Math.abs(own - ep) <= .025))) ep = own;
    const cash = v(I.cash, e) ?? v(I.cash2, e), cur = v(I.dc, e) ?? add(first(I.ltc, e), v(I.stb, e), v(I.cp, e)), ltn = first(I.ltn, e), lt = first(I.lt, e);
    const debt = ltn != null ? ltn + (cur || 0) : lt != null ? lt + (add(v(I.stb, e), v(I.cp, e)) || 0) : null; /* only the short-term part is known: no total */
    const eq = v(I.eq, e) ?? v(I.eqn, e), tot = v(I.tle, e) ?? v(I.ta, e), all = v(I.eqn, e) ?? eq;
    return {
      e, rv, cor: rv != null && gp != null ? rv - gp : null, gp, oi: first(M.oi, e), pre: first(M.pre, e), ni, eps: ep == null ? null : Math.round(ep * 1000) / 1000, sh: s,
      ocf: first(M.ocf, e), cap: pos(first(M.cap, e)), bb: pos(first(M.bb, e)), dv: pos(first(M.dv, e)),
      cash: cash == null ? null : cash + (first(I.sti, e) || 0), ta: v(I.ta, e), tl: v(I.tl, e) ?? (tot != null && all != null ? tot - all : null), eq, debt: BANK.has(t) ? null : debt
    };
  });
  /* After a stock split, older quarters that haven't been restated yet still count the old shares */
  let k = 1;
  for (let i = q.length - 2; i >= 0; i--) {
    const a = q[i].sh, b = q[i + 1].sh0 || q[i + 1].sh;
    q[i].sh0 = a;
    if (a && b) { const r = b / a, up = r > 1 ? r : 1 / r, s = up > 1.4 && SPLITS.find(x => Math.abs(up / x - 1) < .08); if (s) k *= r > 1 ? s : 1 / s; }
    if (k !== 1) { if (a) q[i].sh = a * k; if (q[i].eps != null) q[i].eps = Math.round(q[i].eps / k * 1000) / 1000; }
  }
  q.forEach(x => delete x.sh0);
  if (q.length < 5) throw new Error('not enough quarters for ' + t);
  const last = q[q.length - 1].e;
  /* After a big spin-off the newest report restates only the quarter a year ago. The quarters in between still
     include the business that left, so yearly totals would mix two different companies. */
  const ya = q.find(x => Math.abs(days(x.e, last) - 364) < 20), was = ya && Math.min(...TAGS.rv.map(x => firstFiled(g, x, ya.e)).filter(Boolean).map(x => Math.abs(1 - ya.rv / x)));
  const cut = !BANK.has(t) && was > .15 && was < 1;
  let src = null;
  for (const f of g.NetIncomeLoss ? g.NetIncomeLoss.units.USD : g.ProfitLoss.units.USD) if (f.end === last && /^10-[QK]/.test(f.form) && (!src || f.filed < src.filed)) src = { form: f.form, filed: f.filed, acc: f.accn };
  const so = dei.EntityCommonStockSharesOutstanding && dei.EntityCommonStockSharesOutstanding.units.shares, lastSo = so && so.reduce((a, b) => (b.end >= a.end ? b : a));
  return { name: j.entityName, cut: cut || undefined, bank: BANK.has(t), src, out: lastSo ? lastSo.val : null, q };
}

/* ---------- filings ---------- */
const ITEM = {
  '1.01': 'New major agreement', '1.02': 'Major agreement ended', '1.03': 'Bankruptcy', '1.05': 'Cybersecurity incident', '2.01': 'Bought or sold a business', '2.02': 'Earnings results', '2.03': 'New debt', '2.05': 'Restructuring or layoffs', '2.06': 'Asset write-down',
  '3.01': 'Stock listing notice', '3.02': 'Sold unregistered shares', '3.03': 'Change to shareholder rights', '4.01': 'Changed its auditor', '4.02': 'Past results can no longer be relied on', '5.01': 'Change in control', '5.02': 'Executive or board change', '5.03': 'Bylaws or fiscal year change', '5.07': 'Shareholder vote results', '7.01': 'Investor update', '8.01': 'Other company news'
};
const FORM = {
  '10-K': ['r', 'Annual report', 'The full yearly report: business, risks, all financial statements'],
  '10-Q': ['r', 'Quarterly report', 'Full financial statements, risks and management discussion'],
  '4': ['i', 'Insider trade report', 'Shares bought, sold or received by an executive, director or big owner'],
  '3': ['i', 'New insider', 'First report of what a new executive, director or big owner holds'],
  '144': ['i', 'Planned insider sale', 'Notice that an insider intends to sell shares'],
  'DEF 14A': ['o', 'Proxy statement', 'Executive pay, board members and shareholder votes'],
  'SCHEDULE 13G': ['o', 'Large holder report', 'An investor owning more than 5% filed its stake'],
  'SCHEDULE 13D': ['o', 'Large active holder report', 'An investor owning more than 5% that may push for changes']
};
FORM['SC 13G'] = FORM['SCHEDULE 13G']; FORM['SC 13D'] = FORM['SCHEDULE 13D'];

function listFilings(cik, j) {
  const r = j.filings.recent, n = { r: 0, i: 0, o: 0 }, out = [];
  for (let i = 0; i < r.form.length; i++) {
    const amended = /\/A$/.test(r.form[i]), form = r.form[i].replace(/\/A$/, '');
    let d = FORM[form];
    if (form === '8-K') {
      const it = String(r.items[i] || '').split(',').map(x => ITEM[x.trim()]).filter(Boolean);
      d = [/2\.02/.test(r.items[i]) ? 'r' : 'o', it[0] || 'Current report', it.length > 1 ? 'Also: ' + it.slice(1).join(', ').toLowerCase() : 'Material news the company has to disclose quickly'];
    }
    if (!d || n[d[0]] >= 30) continue;
    n[d[0]]++;
    const acc = r.accessionNumber[i], per = (form === '10-K' || form === '10-Q') && r.reportDate[i];
    out.push({ form: r.form[i], k: d[0], title: d[1] + (amended ? ' (amended)' : ''), note: d[2], per: per || null, date: r.filingDate[i], acc, url: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${r.primaryDocument[i] || ''}` });
  }
  return { list: out };
}

/* Ask the SEC at most once per period. If it fails, keep the last answer and wait before trying again. */
const mem = new Map();
function shared(name, ttl, load, force) {
  let m = mem.get(name);
  if (!m) mem.set(name, m = { data: null, at: 0, next: 0, busy: null });
  if (m.busy) return m.busy;
  if (Date.now() < m.next && !(force && m.data && force(m.data) && Date.now() - m.at > MIN)) return m.data ? Promise.resolve(m.data) : Promise.reject(m.err);
  m.busy = load().then(
    d => { m.data = d; m.at = Date.now(); m.next = m.at + ttl; return d; },
    e => { console.error(name, e.message); m.err = e; m.next = Date.now() + MIN; if (m.data) return m.data; throw e; }
  ).finally(() => { m.busy = null; });
  return m.busy;
}

module.exports = async (req, res) => {
  const p = new URL(req.url, 'http://x').searchParams, t = String(p.get('t') || '').toUpperCase(), fil = p.get('part') === 'filings', v = p.get('v');
  const send = (body, seconds) => {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200; /* failures are cached too, so they can't flood the SEC */
    res.end(JSON.stringify(body));
  };
  if (!Object.hasOwn(CIK, t)) return send({ ok: false, why: 'unknown company' }, 86400);
  if (!CONTACT) return send({ ok: false, why: 'no contact' }, 30);
  try {
    if (fil) return send({ ok: true, cik: CIK[t], ...await shared('f' + t, 50e3, async () => {
      const get = c => sec(`/submissions/CIK${String(c).padStart(10, '0')}.json`).then(j => listFilings(c, j)), a = await get(CIK[t]);
      if (t === 'XOM') a.list = a.list.concat((await get(ALSO.XOM[0])).list).sort((x, y) => (x.date < y.date ? 1 : -1)); /* older reports sit under the old id */
      return a;
    }) }, 60);
    /* v = the newest report the visitor's filings list shows, so a new report replaces a cached answer right away */
    const d = await shared('c' + t, 60 * MIN, async () => { const [a, ...b] = await Promise.all([CIK[t], ...(ALSO[t] || [])].map(c => sec(`/api/xbrl/companyfacts/CIK${String(c).padStart(10, '0')}.json`))); return build(t, merge(a, b)); }, d => v && d.src && d.src.acc !== v);
    return send({ ok: true, cik: CIK[t], ...d }, v && d.src && d.src.acc !== v ? 60 : 3600);
  } catch (e) {
    return send({ ok: false, why: 'source' }, 60);
  }
};
module.exports.CIK = CIK; module.exports.build = build; module.exports.merge = merge; module.exports.listFilings = listFilings;
