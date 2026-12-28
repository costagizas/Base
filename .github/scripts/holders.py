"""Finds the biggest fund holders of every company on the site and writes holders.json.

Source: the SEC's Form 13F data sets, one zip file of about 100 MB every three months. Funds with over $100 million in US
stocks must report what they own. SEC data may be copied and shared. The SEC wants every tool to give a contact address,
so SEC_CONTACT must be saved as a repository secret. It is only sent to the SEC and never printed.

Usage: python3 holders.py OLD.json NEW.json   (does nothing when OLD.json already comes from the newest file)
"""
import collections
import csv
import datetime as dt
import html
import io
import json
import os
import re
import sys
import tempfile
import urllib.request
import zipfile

PAGE = 'https://www.sec.gov/data-research/sec-markets-data/form-13f-data-sets'
TOP = 5
VERSION = '#2'  # raise this after a change here, so the same SEC file is read again
# How each company starts in the filings, without punctuation. The most valuable matching security is the common stock.
NAMES = {
    'MSFT': 'MICROSOFT', 'AAPL': 'APPLE INC', 'NVDA': 'NVIDIA', 'AVGO': 'BROADCOM', 'ORCL': 'ORACLE', 'CRM': 'SALESFORCE', 'AMD': 'ADVANCED MICRO DEV',
    'ADBE': 'ADOBE', 'CSCO': 'CISCO SYS', 'ACN': 'ACCENTURE', 'QCOM': 'QUALCOMM', 'TXN': 'TEXAS INSTR', 'INTU': 'INTUIT INC|INTUIT$', 'IBM': 'INTERNATIONAL BUSINESS MACH|INTL BUSINESS MACH',
    'NOW': 'SERVICENOW', 'AMAT': 'APPLIED MATL|APPLIED MATERIALS', 'MU': 'MICRON TECH', 'INTC': 'INTEL CORP', 'PANW': 'PALO ALTO', 'LRCX': 'LAM RES',
    'GOOGL': 'ALPHABET', 'META': 'META PLATFORMS', 'NFLX': 'NETFLIX', 'TMUS': 'T MOBILE US|TMOBILE US', 'DIS': 'DISNEY|WALT DISNEY', 'VZ': 'VERIZON', 'T': 'AT T INC|AT AND T|ATT INC|AT T$', 'CMCSA': 'COMCAST',
    'AMZN': 'AMAZON', 'TSLA': 'TESLA', 'HD': 'HOME DEPOT', 'MCD': 'MCDONALDS|MCDONALD S', 'BKNG': 'BOOKING HOLD', 'LOW': 'LOWES|LOWE S', 'TJX': 'TJX', 'SBUX': 'STARBUCKS', 'NKE': 'NIKE',
    'JPM': 'JPMORGAN CHASE|JP MORGAN CHASE', 'V': 'VISA INC|VISA$', 'MA': 'MASTERCARD', 'BAC': 'BANK AMERICA|BANK OF AMERICA|BANK AMER', 'WFC': 'WELLS FARGO', 'GS': 'GOLDMAN SACHS GROUP', 'MS': 'MORGAN STANLEY',
    'AXP': 'AMERICAN EXPRESS', 'SPGI': 'S P GLOBAL|S AND P GLOBAL|SP GLOBAL', 'BLK': 'BLACKROCK INC|BLACKROCK$', 'C': 'CITIGROUP', 'LLY': 'ELI LILLY|LILLY ELI', 'UNH': 'UNITEDHEALTH', 'JNJ': 'JOHNSON JOHNSON|JOHNSON AND JOHNSON',
    'ABBV': 'ABBVIE', 'MRK': 'MERCK', 'TMO': 'THERMO FISHER', 'ABT': 'ABBOTT', 'ISRG': 'INTUITIVE SURG', 'AMGN': 'AMGEN', 'PFE': 'PFIZER', 'DHR': 'DANAHER', 'GE': 'GE AEROSPACE|GENERAL ELECTRIC', 'CAT': 'CATERPILLAR',
    'RTX': 'RTX', 'UBER': 'UBER', 'HON': 'HONEYWELL', 'UNP': 'UNION PAC', 'BA': 'BOEING', 'LMT': 'LOCKHEED', 'DE': 'DEERE', 'UPS': 'UNITED PARCEL', 'WMT': 'WALMART|WAL MART', 'COST': 'COSTCO', 'PG': 'PROCTER',
    'KO': 'COCA COLA CO|COCACOLA CO|COCA COLA COMPANY', 'PEP': 'PEPSICO', 'PM': 'PHILIP MORRIS', 'MDLZ': 'MONDELEZ', 'XOM': 'EXXON', 'CVX': 'CHEVRON', 'COP': 'CONOCOPHILLIPS', 'EOG': 'EOG', 'SLB': 'SLB|SCHLUMBERGER',
    'NEE': 'NEXTERA ENERGY INC|NEXTERA ENERGY$', 'SO': 'SOUTHERN CO$|SOUTHERN COMPANY|SOUTHERN CO ', 'DUK': 'DUKE ENERGY', 'CEG': 'CONSTELLATION ENERGY', 'PLD': 'PROLOGIS', 'AMT': 'AMERICAN TOWER', 'EQIX': 'EQUINIX', 'WELL': 'WELLTOWER',
    'LIN': 'LINDE', 'SHW': 'SHERWIN', 'APD': 'AIR PRODS|AIR PRODUCTS', 'FCX': 'FREEPORT',
}  # Berkshire is left out: its A and B shares count differently, so a percentage would mislead
# Shares of all classes count together, because the site compares them with the total number of shares
BOTH = {'GOOGL'}
# Families that report through several companies are added together under one name
SHORT = [(r'^(THE )?VANGUARD', 'Vanguard'), (r'^CAPITAL (RESEARCH|WORLD|INTERNATIONAL)', 'Capital Group'), (r'^BLACKROCK', 'BlackRock'), (r'^STATE STREET', 'State Street'), (r'^FMR LLC', 'Fidelity (FMR)'),
         (r'^GEODE', 'Geode Capital'), (r'^JPMORGAN', 'JPMorgan'), (r'^MORGAN STANLEY', 'Morgan Stanley'), (r'^PRICE T ROWE|^T\.? ROWE', 'T. Rowe Price'),
         (r'^BERKSHIRE', 'Berkshire Hathaway'), (r'^NORGES', 'Norges Bank (Norway)'), (r'^NORTHERN TRUST', 'Northern Trust'), (r'^BANK OF AMERICA', 'Bank of America'), (r'^UBS', 'UBS')]


def get(url, contact, into=None):
    req = urllib.request.Request(url, headers={'User-Agent': 'ZentraMarkets ' + contact})
    with urllib.request.urlopen(req, timeout=120) as r:
        if into is None:
            return r.read().decode('utf-8', 'replace')
        while chunk := r.read(1 << 20):
            into.write(chunk)


def newest(page):
    """The link of the data set that ends last, from names like 01sep2026-30nov2026_form13f.zip"""
    best = None
    for link in re.findall(r'href="([^"]+_form13f\.zip)"', page, re.I):
        m = re.search(r'-(\d\d[a-z]{3}\d{4})_form13f\.zip$', link, re.I)
        if m:
            end = dt.datetime.strptime(m.group(1).title(), '%d%b%Y').date()
            if not best or end > best[0]:
                best = (end, link if link.startswith('http') else 'https://www.sec.gov' + link)
    if not best:
        raise SystemExit('no 13F data set found on the SEC page')
    return best[1]


def rows(z, name):
    path = next(n for n in z.namelist() if n.upper().endswith(name))
    return csv.DictReader(io.TextIOWrapper(z.open(path), 'utf-8', 'replace'), delimiter='\t', quoting=csv.QUOTE_NONE)


def fund(name):
    name = html.unescape(name).strip()
    for pat, nice in SHORT:
        if re.search(pat, name, re.I):
            return nice
    name = re.sub(r',?\s+(LLC|L\.L\.C\.|INC\.?|LP|L\.P\.|LTD\.?|CORP\.?|/.*/?)$', '', name, flags=re.I)
    return name.title() if name.isupper() else name


def collect(z):
    subs = {r['ACCESSION_NUMBER']: r for r in rows(z, 'SUBMISSION.TSV') if r['SUBMISSIONTYPE'].startswith('13F-HR')}
    period = collections.Counter(r['PERIODOFREPORT'] for r in subs.values()).most_common(1)[0][0]
    cover = {r['ACCESSION_NUMBER']: r for r in rows(z, 'COVERPAGE.TSV')}
    day = lambda s: dt.datetime.strptime(s.title(), '%d-%b-%Y').date()
    # A corrected report replaces the earlier one; one that adds holdings is counted on top
    keep = {}
    for acc, r in sorted(subs.items(), key=lambda x: (day(x[1]['FILING_DATE']), x[0])):
        if r['PERIODOFREPORT'] != period:
            continue
        adds = 'NEW HOLDINGS' in (cover.get(acc, {}).get('AMENDMENTTYPE') or '').upper()
        keep.setdefault(r['CIK'], [])
        keep[r['CIK']] = keep[r['CIK']] + [acc] if adds else [acc]
    owner = {acc: cik for cik, L in keep.items() for acc in L}
    names = {cik: cover.get(L[0], {}).get('FILINGMANAGER_NAME', '') for cik, L in keep.items()}
    pats = [(t, re.compile('(?:' + '|'.join(p if p.endswith('$') else p for p in v.split('|')) + ')')) for t, v in NAMES.items()]

    def stock():
        for r in rows(z, 'INFOTABLE.TSV'):
            cik = owner.get(r['ACCESSION_NUMBER'])
            if cik and not r['PUTCALL'] and r['SSHPRNAMTTYPE'] == 'SH':
                yield r, cik, r['CUSIP'].upper().strip().zfill(9)

    # First find each company's security number by name, then add up every report of that number, however the name is spelled
    known, value, filers = {}, collections.Counter(), collections.defaultdict(set)
    for r, cik, cusip in stock():
        raw = r['NAMEOFISSUER']
        if raw not in known:
            n = re.sub(r'^THE ', '', re.sub(r'[^A-Z0-9]+', ' ', html.unescape(raw).upper()).strip())
            known[raw] = [t for t, p in pats if p.match(n)]
        for t in known[raw]:
            value[t, cusip] += int(float(r['VALUE'] or 0))
            filers[t, cusip].add(cik)
    by, pick, shares = {}, {}, collections.defaultdict(collections.Counter)
    for t in NAMES:
        # the common stock is held by the most funds; one fund's typing mistake can't win that
        L = [c for (x, c), f in sorted(filers.items(), key=lambda y: (-len(y[1]), -value[y[0]])) if x == t]
        pick[t] = L[:2] if t in BOTH else L[:1]
    want = {c for L in pick.values() for c in L}
    for r, cik, cusip in stock():
        if cusip in want:
            shares[cusip][fund(names[cik])] += int(float(r['SSHPRNAMT'] or 0))
    for t in NAMES:
        L = pick[t]
        if not L:
            print('no holders found for', t)
            continue
        total = collections.Counter()
        for c in L:
            total.update(shares[c])
        by[t] = {'top': [[f, n] for f, n in total.most_common(TOP)]}
        print(t, L, by[t]['top'][:3])
    return {'d': day(period).isoformat(), 'by': by}


def main(old, new):
    contact = os.environ.get('SEC_CONTACT', '').strip()
    if not contact:
        print('::notice::SEC_CONTACT is not saved as a repository secret, so the biggest holders are skipped')
        return
    link = newest(get(PAGE, contact))
    try:
        if json.load(open(old))['src'] == link + VERSION:
            print('already have the newest file')
            return
    except (OSError, ValueError, KeyError):
        pass
    with tempfile.TemporaryFile() as f:
        get(link, contact, f)
        out = collect(zipfile.ZipFile(f))
    if len(out['by']) < 80:
        raise SystemExit('too few companies matched')
    out['src'] = link + VERSION
    json.dump(out, open(new, 'w'))


if __name__ == '__main__':
    main(*sys.argv[1:3])
