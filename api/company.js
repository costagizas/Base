/* Company financials and filings from the SEC's free EDGAR data (data.sec.gov), for the Research page.
     ?t=NVDA                 12 quarters of income, cash flow and balance sheet numbers
     ?t=NVDA&part=filings    the latest filings, with links to the real documents
     ?t=NVDA&part=own        insider trades of the last 90 days (SEC Form 4), short interest (FINRA) and biggest holders (SEC 13F)
     ?t=NVDA&part=reports    when each quarter's results came out (8-K, item 2.02), for the "Company data" workflow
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
async function sec(path, api = API) {
  const now = Date.now(), at = slot = Math.max(now, slot + 130);
  if (at > now) await new Promise(r => setTimeout(r, at - now));
  const r = await fetch(api + path, {
    headers: { 'User-Agent': `ZentraMarkets ${CONTACT}`, Accept: api === API ? 'application/json' : 'application/xml' },
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error(`SEC ${r.status} for ${path}`);
  return api === API ? r.json() : r.text();
}
const subs = c => sec(`/submissions/CIK${String(c).padStart(10, '0')}.json`);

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

/* What the company itself calls each quarter, such as "Q1 2027" for Micron's quarter that ended in December 2026.
   Now and then a filing carries the wrong year, so the name most of the last 12 quarters agree on wins. */
function quarterNames(g, ends) {
  const by = new Map(), last = ends[ends.length - 1], back = e => Math.round(days(e, last) / 91.3), votes = {};
  for (const tag of TAGS.ni) for (const f of (g[tag] && g[tag].units.USD) || []) {
    if (!f.start || !f.fy || !/^10-[QK]/.test(f.form) || !/^(Q[1-3]|FY)$/.test(f.fp)) continue;
    const o = by.get(f.end); if (!o || f.filed < o.filed) by.set(f.end, f);
  }
  for (const e of ends) { const f = by.get(e); if (f) { const n = f.fy * 4 + (f.fp === 'FY' ? 4 : +f.fp[1]) - 1 + back(e); votes[n] = (votes[n] || 0) + 1; } }
  const top = Object.keys(votes).sort((a, b) => votes[b] - votes[a] || b - a)[0];
  return e => { if (!top) return null; const n = top - back(e); return `Q${n % 4 + 1} ${Math.floor(n / 4)}`; };
}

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
  const ends = [...new Set(M.ni.flatMap(m => [...m.keys()]))].sort().slice(-12), name = quarterNames(g, ends);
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
      e, fq: name(e), rv, cor: rv != null && gp != null ? rv - gp : null, gp, oi: first(M.oi, e), pre: first(M.pre, e), ni, eps: ep == null ? null : Math.round(ep * 1000) / 1000, sh: s,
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

/* When each quarter's results came out. Companies file an 8-K with item 2.02 the moment they publish them. */
function listReports(j) {
  const r = j.filings.recent, out = [];
  for (let i = 0; i < r.form.length; i++) if (r.form[i] === '8-K' && /2\.02/.test(r.items[i])) out.push(r.acceptanceDateTime[i]);
  return out;
}

/* ---------- insider trades (Form 4) ---------- */
const tag = (x, k) => { const m = x.match(new RegExp(`<${k}>\\s*(?:<value>)?\\s*([^<]*)`)); return m ? m[1].trim() : ''; };
const all = (x, k) => x.match(new RegExp(`<${k}>[\\s\\S]*?</${k}>`, 'g')) || [];
const yes = v => /^(1|true)$/i.test(v);
const plain = v => v.replace(/&(amp|lt|gt|quot|apos|#39);/g, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"' }[k] || "'"));
/* The SEC writes people as LAST FIRST MIDDLE */
function person(raw) {
  const cap = w => (/^(LLC|LP|L\.P\.|LLP|II|III|IV)$/i.test(w) ? w.toUpperCase() : /[a-z]/.test(w) ? w : w.toLowerCase().replace(/(^|[-'’.])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/^Mc([a-z])/, (m, b) => 'Mc' + b.toUpperCase()));
  const w = plain(raw).replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length < 2 || w.length > 6 || /\b(LLC|L\.?P\.?|LLP|INC|CORP|TRUST|FUND|PARTNERS|HOLDINGS|CO|COMPANY|FOUNDATION|LTD|GROUP)\b/i.test(raw)) return w.map(cap).join(' ');
  let n = 1;
  while (n < w.length - 1 && /^(van|von|de|del|della|di|da|la|le|st\.?|der|den|el|al)$/i.test(w[n - 1])) n++;
  const suf = w.filter((x, i) => i >= n && /^(jr|sr|ii|iii|iv)\.?$/i.test(x)), first = w.slice(n).filter(x => !suf.includes(x));
  return [...first, ...w.slice(0, n), ...suf].map(cap).join(' ');
}
function role(x) {
  let t = plain(tag(x, 'officerTitle'));
  if (!/[a-z]/.test(t)) t = t.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(Evp|Svp|Vp|Ceo|Cfo|Coo|Cto|Gc|Hr|Us)\b/g, m => m.toUpperCase()).replace(/ (And|Of|The) /g, m => m.toLowerCase());
  /* only the head of the whole company is "CEO": big companies also have a CEO of one region or division */
  const T = t.toLowerCase().replace(/[^a-z]+/g, ' ').replace(/\b(chair(man|person|woman)?|of|the|board|vice|president|director|evp|svp|executive vice|senior|sr|and|founder|co founder)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(chief executive officer|ceo|chief executive)$/.test(T)) return 'CEO';
  if (/^(chief financial officer|cfo)$/.test(T)) return 'CFO';
  if (/^(chief operating officer|coo)$/.test(T)) return 'COO';
  if (yes(tag(x, 'isOfficer'))) return t && !/see remarks/i.test(t) ? t.slice(0, 48) : 'executive';
  if (yes(tag(x, 'isDirector'))) return 'director';
  if (yes(tag(x, 'isTenPercentOwner'))) return 'owner of more than 10%';
  return 'insider';
}
/* Only P (bought) and S (sold) are trades in the market. Stock awards, option exercises, tax withholding and gifts are not. */
function form4(x, ciks) {
  if (ciks && !ciks.includes(+tag(x, 'issuerCik'))) return null; /* the company reporting its own stake in another company */
  const o = all(x, 'reportingOwner'), out = { who: person(tag(o[0] || '', 'rptOwnerName')), role: role(o[0] || ''), plan: yes(tag(x, 'aff10b5One')) || undefined };
  const add = (code, list) => {
    const n = list.reduce((s, y) => s + y.n, 0), priced = list.filter(y => y.p > 0), m = priced.reduce((s, y) => s + y.n, 0);
    if (n) out[code] = { n, p: m ? Math.round(priced.reduce((s, y) => s + y.n * y.p, 0) / m * 100) / 100 : null, d: list.map(y => y.d).sort().pop() };
  };
  const T = all(x, 'nonDerivativeTransaction').map(y => ({ c: tag(y, 'transactionCode'), n: +tag(y, 'transactionShares') || 0, p: +tag(y, 'transactionPricePerShare') || 0, d: tag(y, 'transactionDate').slice(0, 10) }));
  add('buy', T.filter(y => y.c === 'P')); add('sell', T.filter(y => y.c === 'S'));
  return out;
}
const OWN_DAYS = 90, OWN_MAX = 40, f4 = new Map();
async function insiders(t) {
  const cik = CIK[t], ids = [cik, ...(ALSO[t] || [])], r = (await subs(cik)).filings.recent, since = new Date(Date.now() - OWN_DAYS * DAY).toISOString().slice(0, 10), L = [];
  let more = false;
  for (let i = 0; i < r.form.length && r.filingDate[i] >= since; i++) {
    if (r.form[i] !== '4') continue;
    if (L.length === OWN_MAX) { more = true; break; }
    L.push({ acc: r.accessionNumber[i], date: r.filingDate[i], doc: r.primaryDocument[i].replace(/^xsl[^/]*\//, '') });
  }
  let bad = 0;
  const out = await Promise.all(L.map(async x => {
    if (!f4.has(x.acc)) {
      try { f4.set(x.acc, form4(await sec(`/Archives/edgar/data/${cik}/${x.acc.replace(/-/g, '')}/${x.doc}`, 'https://www.sec.gov'), ids)); }
      catch (e) { bad++; console.error('form 4', t, e.message); return null; }
    }
    const d = f4.get(x.acc);
    return d && { acc: x.acc, date: x.date, ...d };
  }));
  if (f4.size > 4000) f4.clear();
  if (L.length && bad > L.length / 2) throw new Error('form 4s did not load');
  /* two owners of the same shares each file the same trade: keep one */
  const seen = new Set(), list = out.filter(Boolean).map(x => {
    const k = [x.buy, x.sell].map(y => (y ? [y.n, y.p, y.d].join() : '')).join('|');
    if (k !== '|' && seen.has(k)) x.dup = 1;
    seen.add(k); return x;
  });
  return { since: more ? L[L.length - 1].date : since, more: more || undefined, bad: bad || undefined, list };
}

/* ---------- short interest (FINRA, twice a month) ----------
   FINRA must be named as the source, and the data is for noncommercial use: check its terms before charging users. */
async function shorts(t) {
  const day = n => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
  const r = await fetch('https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ limit: 20, compareFilters: [{ compareType: 'EQUAL', fieldName: 'symbolCode', fieldValue: t.replace('.', '') }], dateRangeFilters: [{ fieldName: 'settlementDate', startDate: day(75), endDate: day(0) }] })
  });
  if (!r.ok) throw new Error('FINRA ' + r.status);
  const L = await r.json(), x = Array.isArray(L) && L.sort((a, b) => (a.settlementDate < b.settlementDate ? 1 : -1))[0];
  if (!x || !(x.currentShortPositionQuantity >= 0)) throw new Error('FINRA has no short interest for ' + t);
  return { n: x.currentShortPositionQuantity, was: x.previousShortPositionQuantity, dtc: x.daysToCoverQuantity, d: x.settlementDate };
}

/* ---------- biggest holders (SEC 13F, every three months) ----------
   Collected by the "Company data" workflow, because the SEC's file is over 100 MB. */
async function holders() {
  const r = await fetch('https://github.com/costagizas/base/releases/download/data/holders.json', { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('holders file HTTP ' + r.status);
  return r.json();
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
  const p = new URL(req.url, 'http://x').searchParams, t = String(p.get('t') || '').toUpperCase(), part = p.get('part'), fil = part === 'filings', v = p.get('v');
  const send = (body, seconds) => {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 200; /* failures are cached too, so they can't flood the SEC */
    res.end(JSON.stringify(body));
  };
  if (!Object.hasOwn(CIK, t)) return send({ ok: false, why: 'unknown company' }, 86400);
  if (!CONTACT) return send({ ok: false, why: 'no contact' }, 30);
  try {
    if (part === 'reports') return send({ ok: true, at: await shared('r' + t, 10 * MIN, async () => (await Promise.all([CIK[t], ...(t === 'XOM' ? ALSO.XOM : [])].map(subs))).flatMap(listReports)) }, 600);
    if (part === 'own') {
      const ok = q => q.catch(e => { console.error('own', t, e.message); return null; });
      const [ins, short, H] = await Promise.all([ok(shared('i' + t, 10 * MIN, () => insiders(t))), ok(shared('s' + t, 180 * MIN, () => shorts(t))), ok(shared('holders', 180 * MIN, holders))]);
      return send({ ok: true, ins, short, hold: H && H.by[t] ? { d: H.d, ...H.by[t] } : null }, ins && short ? 600 : 60);
    }
    if (fil) return send({ ok: true, cik: CIK[t], ...await shared('f' + t, 50e3, async () => {
      const get = c => subs(c).then(j => listFilings(c, j)), a = await get(CIK[t]);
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
module.exports.CIK = CIK; module.exports.build = build; module.exports.merge = merge; module.exports.listFilings = listFilings; module.exports.form4 = form4; module.exports.person = person;
