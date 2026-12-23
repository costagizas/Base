# ZentraMarkets

All-in-one trading workstation prototype. Crypto prices, candles, order book, trades, funding and open interest are live from the public Hyperliquid API; funding also covers Binance, Bybit and Lighter; funding history and futures premium go back 7 days; spot vs perp CVD counts real Hyperliquid trades from page open; liquidations are live from Lighter only; crypto market totals (total market cap, altcoins, dominance, stablecoins) are live from CoinMarketCap; everything else is sample data and tagged as such.

The site is one file, index.html. `api/totals.js` is a small Vercel function that fetches the market totals and shares one cached answer with every visitor. It needs a CoinMarketCap API key in the Vercel environment variable `CMC_API_KEY`. Without it, the totals stay on sample data.
