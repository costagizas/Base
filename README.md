# ZentraMarkets

All-in-one trading workstation prototype. Crypto prices, candles, order book, trades, funding and open interest are live from the public Hyperliquid API; funding also covers Binance, Bybit and Lighter; funding history and futures premium go back 7 days; spot vs perp CVD counts real Hyperliquid trades from page open; liquidations are live from Lighter only; crypto market totals (total market cap, altcoins, dominance, stablecoins) are live from CoinMarketCap; company financials and filings on the Research page come from the SEC; US report dates and results come from the Bureau of Labor Statistics and 10-year and 2-year yields are daily closes from the US Treasury; everything else is sample data and tagged as such.

The site is one file, index.html. `api/totals.js` is a small Vercel function that fetches the market totals and shares one cached answer with every visitor. It needs a CoinMarketCap API key in the Vercel environment variable `CMC_API_KEY`. Without it, the totals stay on sample data.

`api/company.js` fetches company financials and filings from the SEC's free EDGAR data. The SEC asks automated tools for a contact address, so set `SEC_CONTACT` in Vercel's environment variables. Without it, the Research page stays on sample data.

`api/macro.js` serves the report results and the yields. It needs no key, but BLS allows only 25 calls a day without one, shared with anyone on the same server address. A free BLS key saved in Vercel as `BLS_API_KEY` raises that to 500. The report dates are listed in the file through December 2027 and need a yearly update.

`api/calendar.js` adds the rest of the US calendar from free official sources: BEA (GDP, PCE), Census Bureau (retail sales, housing, durable goods, trade), Federal Reserve (decisions, speeches, industrial production), EIA (oil and gas stocks) and TreasuryDirect (note and bond auctions). BEA, Fed speech and auction dates are read live; Census, Fed meeting and EIA holiday dates are listed in the file through 2027. Jobless claims numbers need a free FRED key saved in Vercel as `FRED_API_KEY`; FRED's terms require its notice, shown in the menu footer and the event pop-up.
