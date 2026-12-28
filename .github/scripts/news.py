"""Collects real headlines for the site and writes news.json.

Source: the GDELT Project (https://www.gdeltproject.org/), a free index of world news that is refreshed every
15 minutes. GDELT allows any use, commercial included, as long as it is credited with a link, which the site does.
Only the headline, publisher, time and link are kept. Articles are never copied: the site links to them.

Usage: python3 news.py OLD.json NEW.json   (OLD.json may be missing: the script then goes back DAYS days)
"""
import concurrent.futures
import datetime as dt
import html
import io
import json
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile

BASE = 'https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/'  # GDELT's own public bucket
DAYS = 12
PER_SYMBOL = 40
UTC = dt.timezone.utc

# Publishers we show. FINANCE ones cover companies and markets all day; GENERAL ones only count when the headline is about business.
FINANCE = {
    'fool.com': 'The Motley Fool', 'cnbc.com': 'CNBC', 'marketwatch.com': 'MarketWatch', 'barrons.com': "Barron's",
    'wsj.com': 'The Wall Street Journal', 'ft.com': 'Financial Times', 'bloomberg.com': 'Bloomberg', 'reuters.com': 'Reuters',
    'investors.com': "Investor's Business Daily", 'seekingalpha.com': 'Seeking Alpha', 'benzinga.com': 'Benzinga',
    'finance.yahoo.com': 'Yahoo Finance', 'businessinsider.com': 'Business Insider', 'fortune.com': 'Fortune', 'forbes.com': 'Forbes',
    'foxbusiness.com': 'Fox Business', 'morningstar.com': 'Morningstar', 'nasdaq.com': 'Nasdaq', 'zacks.com': 'Zacks',
    '247wallst.com': '24/7 Wall St.', 'insidermonkey.com': 'Insider Monkey', 'rttnews.com': 'RTTNews', 'investing.com': 'Investing.com',
    'investinglive.com': 'investingLive', 'thestreet.com': 'TheStreet', 'investopedia.com': 'Investopedia', 'kiplinger.com': 'Kiplinger',
    'prnewswire.com': 'PR Newswire', 'globenewswire.com': 'GlobeNewswire', 'businesswire.com': 'Business Wire',
    'financialpost.com': 'Financial Post', 'bnnbloomberg.ca': 'BNN Bloomberg', 'kitco.com': 'Kitco', 'oilprice.com': 'OilPrice.com',
    'pymnts.com': 'PYMNTS', 'americanbanker.com': 'American Banker', 'econotimes.com': 'EconoTimes', 'marketplace.org': 'Marketplace',
    'cointelegraph.com': 'Cointelegraph', 'coindesk.com': 'CoinDesk', 'decrypt.co': 'Decrypt', 'theblock.co': 'The Block', 'newsbtc.com': 'NewsBTC',
    'fiercepharma.com': 'Fierce Pharma', 'biopharmadive.com': 'BioPharma Dive', 'utilitydive.com': 'Utility Dive', 'retaildive.com': 'Retail Dive',
}
GENERAL = {
    'aol.com': 'AOL', 'yahoo.com': 'Yahoo', 'apnews.com': 'AP News', 'cnn.com': 'CNN', 'cbsnews.com': 'CBS News', 'nbcnews.com': 'NBC News',
    'abcnews.com': 'ABC News', 'abcnews.go.com': 'ABC News', 'npr.org': 'NPR', 'bbc.com': 'BBC', 'bbc.co.uk': 'BBC', 'theguardian.com': 'The Guardian',
    'nytimes.com': 'The New York Times', 'washingtonpost.com': 'The Washington Post', 'latimes.com': 'Los Angeles Times', 'usatoday.com': 'USA Today',
    'nypost.com': 'New York Post', 'foxnews.com': 'Fox News', 'newsweek.com': 'Newsweek', 'time.com': 'TIME', 'aljazeera.com': 'Al Jazeera',
    'euronews.com': 'Euronews', 'axios.com': 'Axios', 'techcrunch.com': 'TechCrunch', 'theverge.com': 'The Verge', 'wired.com': 'WIRED',
    'arstechnica.com': 'Ars Technica', 'engadget.com': 'Engadget', 'zdnet.com': 'ZDNET', 'cnet.com': 'CNET', 'tomshardware.com': "Tom's Hardware",
    '9to5mac.com': '9to5Mac', 'theregister.com': 'The Register', 'insideevs.com': 'InsideEVs', 'variety.com': 'Variety', 'deadline.com': 'Deadline',
    'hollywoodreporter.com': 'The Hollywood Reporter', 'ibtimes.com': 'International Business Times',
}
PRESS = {'prnewswire.com', 'globenewswire.com', 'businesswire.com'}
CRYPTO_PRESS = {'cointelegraph.com', 'coindesk.com', 'decrypt.co', 'theblock.co', 'newsbtc.com'}

# How each stock is named in headlines. Matching is case-sensitive, so "Visa" the company needs extra words around it.
NAMES = {
    'MSFT': r'Microsoft', 'AAPL': r'Apple(?! (?:Pie|pie|Cider|cider|Valley|Watch Not))', 'NVDA': r'N(?:vidia|VIDIA)', 'AVGO': r'Broadcom',
    'ORCL': r'Oracle(?! of )', 'CRM': r'Salesforce', 'AMD': r'AMD|Advanced Micro Devices', 'ADBE': r'Adobe', 'CSCO': r'Cisco', 'ACN': r'Accenture',
    'QCOM': r'Qualcomm|QUALCOMM', 'TXN': r'Texas Instruments', 'INTU': r'Intuit', 'IBM': r'IBM', 'NOW': r'ServiceNow', 'AMAT': r'Applied Materials',
    'MU': r'Micron', 'INTC': r'(?<!House )(?<!Senate )(?<!US )(?<!U\.S\. )Intel(?! (?:Committee|committee|agenc|official|report|chief|Chief))', 'PANW': r'Palo Alto Networks', 'LRCX': r'Lam Research',
    'GOOGL': r'Alphabet|Google', 'META': r'Meta(?! ?-?(?:[Aa]nalysis))|Facebook', 'NFLX': r'Netflix', 'TMUS': r'T-Mobile', 'DIS': r'Disney', 'VZ': r'Verizon',
    'T': r'AT&T', 'CMCSA': r'Comcast', 'AMZN': r'Amazon(?! (?:[Rr]ainforest|[Rr]iver|[Bb]asin|[Jj]ungle|[Ff]orest|[Rr]egion))', 'TSLA': r'Tesla', 'HD': r'Home Depot',
    'BKNG': r'Booking Holdings|Booking\.com', 'TJX': r'TJX|T\.?J\.? ?Maxx', 'SBUX': r'Starbucks', 'NKE': r'Nike', 'BRK.B': r'Berkshire Hathaway|Berkshire(?=\'s)', 'JPM': r'JP ?Morgan(?: Chase)?',
    'V': r'Visa (?:Inc|[Ss]tock|[Ss]hares|and Mastercard|& Mastercard)|(?:Mastercard|MasterCard)(?: and|,| &) Visa', 'MA': r'Master[Cc]ard', 'BAC': r'Bank of America|BofA', 'WFC': r'Wells Fargo',
    'GS': r'Goldman(?: Sachs)?', 'MS': r'Morgan Stanley', 'AXP': r'American Express|Amex(?! )', 'SPGI': r'S&P Global', 'BLK': r'BlackRock|Blackrock', 'C': r'Citigroup|Citi',
    'LLY': r'Eli Lilly|Lilly(?=\'s| (?:[Ss]tock|[Ss]hares|to |drug|obesity))', 'UNH': r'United ?[Hh]ealth(?:care|Care)?', 'JNJ': r'Johnson & Johnson|J&J', 'ABBV': r'AbbVie|Abbvie', 'MRK': r'Merck(?! KGaA)',
    'TMO': r'Thermo Fisher', 'ABT': r'Abbott(?= (?:Lab|[Ss]tock|[Ss]hares|[Ww]ins|[Rr]ecalls|[Rr]eports|to [Aa]cquire))', 'ISRG': r'Intuitive Surgical', 'AMGN': r'Amgen', 'PFE': r'Pfizer', 'DHR': r'Danaher',
    'GE': r'GE Aerospace', 'CAT': r'Caterpillar(?!s)', 'RTX': r'RTX (?:Corp|[Ss]tock|[Ss]hares|wins)|RTX(?=\'s)|Raytheon', 'UBER': r'Uber', 'HON': r'Honeywell', 'UNP': r'Union Pacific',
    'BA': r'Boeing', 'LMT': r'Lockheed(?: Martin)?', 'DE': r'(?:John )?Deere', 'UPS': r'UPS|United Parcel Service', 'WMT': r'Walmart', 'COST': r'Costco',
    'PG': r'Procter (?:&|and) Gamble|P&G', 'KO': r'Coca-Cola|Coca Cola', 'PEP': r'Pepsi(?:Co)?', 'PM': r'Philip Morris', 'MDLZ': r'Mondel[eē]z', 'XOM': r'Exxon(?: ?Mobil)?',
    'CVX': r'Chevron', 'COP': r'ConocoPhillips', 'EOG': r'EOG Resources', 'SLB': r'SLB|Schlumberger', 'NEE': r'NextEra', 'SO': r'Southern Co(?:mpany|\.)?(?= |$|,|\')',
    'DUK': r'Duke Energy', 'CEG': r'Constellation Energy', 'PLD': r'Prologis', 'AMT': r'American Tower', 'EQIX': r'Equinix', 'WELL': r'Welltower', 'LIN': r'Linde',
    'SHW': r'Sherwin-Williams', 'APD': r'Air Products', 'FCX': r'Freeport-McMoRan|Freeport McMoRan',
    # coins
    'BTC': r'[Bb]itcoin|BTC', 'ETH': r'[Ee]thereum|Ether|ETH', 'SOL': r'Solana', 'XRP': r'XRP|Ripple(?= |\')', 'DOGE': r'Dogecoin', 'BNB': r'BNB', 'ADA': r'Cardano',
    'AVAX': r'Avalanche(?= (?:AVAX|blockchain|crypto|token|price))', 'LINK': r'Chainlink', 'LTC': r'Litecoin', 'HYPE': r'Hyperliquid', 'SHIB': r'Shiba Inu',
    # commodities
    'CL': r'(?:[Cc]rude|[Oo]il)(?= (?:[Pp]rice|[Ff]uture|[Rr]all|[Jj]ump|[Ss]lide|[Ff]all|[Rr]ise|[Ss]lip|[Gg]ain|[Ss]teadi|[Hh]old|[Mm]arket|[Ss]ettle|[Ii]nventor|[Ss]tock))|OPEC\+?|WTI|Brent(?! [A-Z][a-z])',
    'GC': r'[Gg]old(?= (?:[Pp]rice|[Ff]uture|[Rr]all|[Jj]ump|[Ss]lide|[Ff]all|[Rr]ise|[Ss]lip|[Gg]ain|[Ss]teadi|[Hh]old|[Hh]its|[Mm]arket|[Tt]rade))|XAU',
    'SI': r'[Ss]ilver(?= (?:[Pp]rice|[Ff]uture|[Rr]all|[Jj]ump|[Ss]lide|[Ff]all|[Rr]ise|[Ss]lip|[Gg]ain|[Mm]arket))',
}
COINS = {'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'AVAX', 'LINK', 'LTC', 'HYPE', 'SHIB'}
FUTURES = {'CL', 'GC', 'SI'}
BANKS = {'GS', 'MS', 'JPM', 'BAC', 'C', 'WFC'}
STOCKS = [k for k in NAMES if k not in COINS and k not in FUTURES]
RX = {k: re.compile(r"(?<![\w$&-])(?:%s)(?![\w-])" % v) for k, v in NAMES.items()}
# A longer name that belongs to somebody else
NOT = re.compile(r'Apple Hospitality|Micron Solutions|Google Doodle|Uber Boat|Oracle Park|Oracle Red Bull|Citi Field|Citi Open|Citi Bike|Merck KGaA|Wells Fargo Center|Disney princess|'
                 r'FIBRA Prologis|Coca-Cola (?:Europacific|HBC|FEMSA|Consolidated|Bottling)|(?:Johnson & Johnson|J&J) heir\b|'
                 r'\b(?:in|across|of|through) the Amazon(?= (?:tests?|is|are|and|as|faces|amid|has)\b|[.,;:?!]|$)|'
                 r'\b(?:former|ex-) ?[\w&]+(?: \w+)? (?:engineer|employee|tester|worker|manager|scientist|staffer)s?\b|Mangione.*', re.I)
# "Not Nvidia. This is the stock to buy", "Forget Tesla", "worth more than Meta": the company is only the comparison
ASIDE = re.compile(r"(?:(?:^|[.!?:,] )(?:Not|Forget|Beyond)(?: [\w&' ]+ (?:and|or|&))?|\b(?:[Mm]ore|[Bb]igger|[Bb]etter|[Ff]aster|[Cc]heaper)(?: \w+){0,2} [Tt]han) $")
# A bank's name in a headline is mostly the bank talking about something else, so it only counts when the story is about the bank
BANK_TALK = re.compile(r"\b(?:says?|said|sees|thinks|warns?|expects?|projects?|forecasts?|estimates?|finds|calls|names|picks|singled|sticks|stays|cuts?|raises|resets|rethinks|flags|predicts|recommend\w*|survey|strategists?|economists?|analysts?|list|listed|top|favou?rite|attractive|surprises|research|nod|looking toward|disagree|view|per|outlook|risks?)\b|:|\bETF\b", re.I)
EXCHANGE = re.compile(r'\((?:NASDAQ|NYSE|Nasdaq|NYSEARCA)[^):]*:\s*([A-Z.]{1,5})\)|\(([A-Z]{2,5})\)|\$([A-Z]{1,5})\b')

ANALYST = re.compile(r'price targets?|upgrade[sd]?|downgrade[sd]?|\banalysts?\b|\brating\b|overweight|underweight|outperform|initiates?|reiterat|\b(?:buy|sell|hold) rating', re.I)
BUSINESS = re.compile(r'\b(?:stocks?|shares?|earnings|revenue|profits?|sales|ceo|cfo|billion|million|trillion|deals?|acqui\w+|merger|buyout|antitrust|lawsuit|sues?|sued|settle\w*|layoffs?|cuts?|jobs|invest\w*|ipo|chips?|ai|data cent\w+|tariffs?|market|forecast|guidance|outlook|regulat\w+|fda|approv\w+|recalls?|strike|union|supply|suppliers?|contracts?|orders?|factory|plants?|prices?|subscribers?|economy|bank|fine[sd]?|probe|investigat\w+|workers|expan\w+|wall street|dividend|buyback)\b', re.I)
MACRO = re.compile(r"\b(?:Fed|Federal Reserve|FOMC|Powell|Warsh|Hassett|rate (?:cuts?|hikes?)|[Ii]nterest rates?|[Ii]nflation|CPI|PCE|GDP|[Jj]obs report|[Pp]ayrolls|[Jj]obless claims|[Uu]nemployment|Treasury yields?|[Tt]reasur(?:y|ies)|S&P 500|Nasdaq|Dow(?: Jones)?|[Ss]tock [Mm]arket|[Ss]tock [Ff]utures|US [Ss]tocks|U\.S\. [Ss]tocks|[Bb]ond [Mm]arket|[Dd]ollar (?:falls|rises|slips|gains|index)|VIX|[Rr]ecession|[Tt]ariffs?|[Cc]onsumer [Cc]onfidence|[Rr]etail [Ss]ales)\b")
# Shopping posts, law-firm notices, puzzles and other headlines that are not news about the company
JUNK = re.compile(r"class action|shareholder alert|investor alert|law (?:firm|offices)|\bLLP\b|securities law|lead (?:role|plaintiff)|(?:opportunity|chance|deadline) to lead|investor notices?|class period|fiduciary dut\w+|real[ -]?time .*chart|live spot rate|historical chart|latest .* news today|credit card review|, contributor$|^deals?:|weekend deals|trade-in deal|best amazon deal|save up to|thanks to this deal|channel deals|lost money|losses? (?:in excess|exceed)|securities fraud|deadline (?:alert|reminder)|rosen|pomerantz|levi & korsinsky|\bcoupons?\b|promo codes?|best deals|deals? (?:of the day|under|on )|gift guide|gift cards?|% off|on sale|lowest price|how to watch|where to watch|(?:movies?|shows?|series) (?:to|on)|wordle|crossword|horoscope|recipe|review:|hands-on|obituar|best (?:laptops|phones|tvs|headphones|mattress)|photos?:|prime day|black friday deal|(?:cyber monday|boxing day).*deals?|best .*deals|live charts|stocks? to buy (?:with|if|that|and hold)|if you'd invested|if you invested|millionaire|\bmailbag\b|podcast|transcript|^dow jones .*headlines", re.I)


# Good or bad news, read from plain direction words in the headline. A question or a headline with both kinds stays neutral.
GOOD = re.compile(r"\b(?:beats?|tops?|topped|soars?|soared|surg(?:e|es|ed|ing)|jump(?:s|ed)?|rall(?:y|ies|ied)|climb(?:s|ed)?|gains?|gained|ris(?:e|es|ing)|rose|record (?:high|revenue|profit|sales|quarter)|raises? (?:guidance|outlook|forecast|dividend)|upgrade[sd]?|wins?|approv(?:es|ed|al)|outperform(?:s|ed)?|higher|rebounds?|breakthrough|boosts?)\b", re.I)
BAD = re.compile(r"\b(?:miss(?:es|ed)?|falls?|fell|drop(?:s|ped)?|plung(?:e|es|ed)|sinks?|sank|slump(?:s|ed)?|slid(?:e|es)?|tumbl(?:e|es|ed)|slips?|slipped|crash(?:es|ed)?|sell-?off|cuts? (?:guidance|outlook|forecast|dividend|jobs)|downgrade[sd]?|lawsuit|sue[sd]?|probe|investigat\w+|recalls?|layoffs?|lower|worst|dip(?:s|ped)?|slides?|fine[sd]|ban(?:s|ned)?|delay(?:s|ed)?|fails?|failed|halt(?:s|ed)?|below expectations|hack(?:ed)?|bankruptcy|decline[sd]?)\b", re.I)


CLAUSE = re.compile(r"[;:,.—–]\s|\b(?:as|despite|after|amid|while|but|and|because|since|when|if|than|for|from|on|of|in|with|to|by|at|before)\b", re.I)
SUBJECT_END = re.compile(r"\b(?:stocks?|shares?|prices?|futures|coin|token|investors?|inc|corp(?:oration)?|company|platforms|sachs|martin)\b\.?|\([A-Z.]+\)|'s|’s", re.I)
LEGAL = re.compile(r"\b(?:sues?|sued|bans?|banned|fined|probes?|lawsuit against|investigates?)\b", re.I)


MARKET = re.compile(r"S&P 500|Nasdaq|Dow(?: Jones)?(?! Jones)|(?:US |U\.S\. )?[Ss]tock (?:[Mm]arket|[Ff]utures)|(?:US|U\.S\.) [Ss]tocks|Wall Street")


def lean(title, syms, macro=False):
    """1 good, -1 bad, 0 not clear. The direction word must belong to the company itself: "Surgery Partners gains as
    UnitedHealth raises its offer" says nothing about UnitedHealth. A headline with no company is read for the US stock market."""
    if '?' in title or len(syms) > 1 or not (syms or macro):
        return 0
    s = syms[0] if syms else ''
    if s == 'CL' and re.search(r'inventor|stockpile|stocks', title, re.I):  # more oil in storage is not good news for oil
        return 0
    if s in COINS and re.search(r'upgrade|security|transactions|open interest|volume', title, re.I):  # software and activity, not the price
        return 0
    for m in (RX[s] if s else MARKET).finditer(title):
        before, rest = title[:m.start()], title[m.end():]
        cut = CLAUSE.search(SUBJECT_END.sub(lambda x: ' ' * len(x[0]), rest))
        part = rest[:cut.start()] if cut else rest
        if re.search(r'\b(?:[Ff]alling|[Ll]ower) $', before):
            return -1
        if re.search(r'\bdown \d', part):
            return -1
        good, bad = bool(GOOD.search(part)), bool(BAD.search(part))
        if s and not good and not bad and LEGAL.search(before[-45:]):
            return -1
        if good == bad or not s and re.match(r"(?:'s|’s) ", part):
            continue
        if re.search(r'\b(?:couldn|could|may|might|will|would|can|if|snaps?|price drops)\b|prediction|history says', part, re.I) or re.search(r'\bdespite\b', rest, re.I) or re.search(r'\b(?:[Ii]f|[Ww]hen|[Pp]rediction:?)(?: the| a)? $', before):
            return 0
        return 1 if good else -1
    return 0


def fetch(url, tries=3):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=40) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if i == tries - 1:
                raise
        except OSError:
            if i == tries - 1:
                raise


def publisher(domain):
    d = domain.lower()
    for p in ('www.', 'edition.', 'm.', 'amp.', 'us.'):
        if d.startswith(p):
            d = d[len(p):]
    if d in FINANCE:
        return FINANCE[d], True, d
    if d in GENERAL:
        return GENERAL[d], False, d
    return None


def clean_title(t, name):
    t = re.sub(r'\s+', ' ', html.unescape(html.unescape(t))).strip()
    # "Headline | The Motley Fool" and "Headline - CNBC"
    if t.lower().startswith(name.lower() + ' | '):  # "PYMNTS | Headline"
        t = t[len(name) + 3:]
    m = re.match(r'^(.{25,}?)\s+[|–—-]\s+([^|]{2,40})$', t)
    if m and (name.lower().replace('the ', '') in m[2].lower() or m[2].lower().replace(' ', '') in name.lower().replace(' ', '') or '|' in t[len(m[1]):len(m[1]) + 3]):
        t = m[1].strip()
    return t


def tag(title, finance, domain):
    """Which symbols a headline is about, and whether it is market-wide news."""
    t = NOT.sub(' ', title)
    syms = [k for k, r in RX.items() if any(not ASIDE.search(t[:m.start()]) for m in r.finditer(t))]
    for m in EXCHANGE.finditer(title):
        s = m[1] or m[2] or m[3]
        if s in NAMES and s not in syms and s not in FUTURES and not RX[s].search(title) and (m[1] or len(s) > 2):
            syms.append(s)
    # "Goldman raises Nvidia target" is about Nvidia, not Goldman
    others = [s for s in syms if s not in BANKS]
    if others:
        syms = others
    elif syms:
        m = min((RX[s].search(t) for s in syms if RX[s].search(t)), key=lambda x: x.start(), default=None)
        rest = t[m.end():] if m else ''
        about = m and (re.match(r"(?:'s|’s)? (?:[Ss]tock|[Ss]hares|[Ee]arnings|[Dd]ividend|[Pp]rofit)", rest)
                       or re.search(r'\b(?:[Dd]umped|[Ss]ues?|[Bb]uys?|[Ss]ells?|[Ff]ine[sd]?|[Aa]gainst|surcharges for|\$[\d,]+ in) $', t[:m.start()])
                       or not re.sub(r'\W|exclusive|why|how|the', '', t[:m.start()], flags=re.I) and not BANK_TALK.search(rest) and not ANALYST.search(rest))
        if not about or re.search(r'\([A-Z]{2,5}\)', rest):  # "What Morgan Stanley sees in CDW (CDW)"
            syms = []
    if not finance and syms and not BUSINESS.search(re.sub(r'(?:Bank of America|Morgan Stanley)', '', title)):
        syms = []
    if any(s in COINS for s in syms) and domain in PRESS:
        syms = [s for s in syms if s not in COINS]
    syms.sort(key=lambda s: RX[s].search(t).start() if RX[s].search(t) else 999)
    macro = bool(MACRO.search(title)) and (finance or bool(BUSINESS.search(title))) and domain not in PRESS
    crypto = domain in CRYPTO_PRESS or bool(re.search(r'\bcrypto|stablecoin|blockchain', title, re.I)) and domain not in PRESS and (finance or bool(BUSINESS.search(title)))
    return syms[:6], macro, crypto


def read(stamp):
    raw = fetch(BASE + stamp + '.gkg.csv.zip')
    if raw is None:
        return stamp, []
    out, z = [], zipfile.ZipFile(io.BytesIO(raw))
    seen = dt.datetime.strptime(stamp, '%Y%m%d%H%M%S').replace(tzinfo=UTC).timestamp()
    for line in z.read(z.namelist()[0]).decode('utf-8', 'replace').split('\n'):
        f = line.split('\t')
        if len(f) < 27:
            continue
        pub = publisher(f[3])
        if not pub or not re.match(r'https?://[^\s"<>]+$', f[4]):
            continue
        m = re.search(r'<PAGE_TITLE>(.*?)</PAGE_TITLE>', f[26])
        if not m:
            continue
        name, finance, domain = pub
        title = clean_title(m[1], name)
        if not 20 <= len(title) <= 220 or JUNK.search(title):
            continue
        at = seen
        p = re.search(r'<PAGE_PRECISEPUBTIMESTAMP>(\d{14})<', f[26])
        if p:
            try:
                at = dt.datetime.strptime(p[1], '%Y%m%d%H%M%S').replace(tzinfo=UTC).timestamp()
            except ValueError:
                pass
            if at < seen - 2 * 86400:  # an old page that was only found again
                continue
        at = min(at, seen, time.time())  # never a time that has not come yet
        syms, macro, crypto = tag(title, finance, domain)
        if not (syms or macro or crypto):
            continue
        v = lean(title, syms, macro)
        out.append({'t': int(at), 'd': domain, 'p': name, 'h': title, 'u': f[4], 's': syms,
                    **({'v': v} if v else {}),
                    **({'m': 1} if macro else {}), **({'c': 1} if crypto else {}), **({'a': 1} if ANALYST.search(title) else {}),
                    **({'w': 1} if domain in PRESS else {})})
    return stamp, out


def key(title):
    return re.sub(r'[^a-z0-9]+', '', title.lower())[:70]


def trim(items):
    """Newest first, one copy of each story, and a cap per symbol so busy names don't push out quiet ones."""
    items.sort(key=lambda x: -x['t'])
    best, order = {}, []
    for x in items:
        k = key(x['h'])
        if k not in best:
            best[k] = x
            order.append(k)
        elif x['d'] in FINANCE and best[k]['d'] not in FINANCE:  # keep the original over a reprint
            best[k] = x
    count, out, used = {}, [], set()
    for k in order:
        x = best[k]
        if x['u'] in used:
            continue
        groups = x['s'] + (['#m'] if x.get('m') else []) + (['#c'] if x.get('c') else [])
        if all(count.get(g, 0) >= (120 if g[0] == '#' else PER_SYMBOL) for g in groups):
            continue
        for g in groups:
            count[g] = count.get(g, 0) + 1
        used.add(x['u'])
        out.append(x)
    return sorted(out, key=lambda x: -x['t']), count


def main(old_path, new_path):
    try:
        with open(old_path, encoding='utf-8') as f:
            old = json.load(f)
        done, items = old['last'], old['items']
    except (OSError, ValueError, KeyError):
        done, items = '', []
    last = fetch(BASE + 'lastupdate.txt').decode()
    newest = re.search(r'/(\d{14})\.gkg\.csv\.zip', last)[1]
    top = dt.datetime.strptime(newest, '%Y%m%d%H%M%S')
    floor = (top - dt.timedelta(days=DAYS)).strftime('%Y%m%d%H%M%S')
    stamps, at = [], top
    while (s := at.strftime('%Y%m%d%H%M%S')) > max(done, floor):
        stamps.append(s)
        at -= dt.timedelta(minutes=15)
    failed = 0
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for job in [pool.submit(read, s) for s in stamps]:
            try:
                items += job.result()[1]
            except Exception as e:  # one bad file must not lose the rest
                failed += 1
                print('skipped a file:', e, file=sys.stderr)
    if stamps and failed == len(stamps):
        sys.exit('no file could be read')
    oldest = top.replace(tzinfo=UTC).timestamp() - DAYS * 86400
    items, count = trim([x for x in items if x['t'] > oldest and x['d'] in {**FINANCE, **GENERAL}])
    with open(new_path, 'w', encoding='utf-8') as f:
        json.dump({'last': newest, 'items': items}, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(stamps)} new files, {failed} skipped, {len(items)} headlines, newest file {newest}')
    print('stocks without a headline:', ' '.join(s for s in STOCKS if not count.get(s)) or 'none')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
