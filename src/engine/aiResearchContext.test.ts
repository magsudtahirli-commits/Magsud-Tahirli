import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCompactLiveFeedContext,
  buildCompactWholeMarketContext,
  extractNewsSearchTopic,
  extractWholeMarketQueryIntent,
  isBreakingNewsReactionPrompt,
  isFundamentalNewsQuestion,
  isLiveNewsOrMarketQuestion,
  isTechnicalAnalysisQuestion,
  resolveSymbolFromText,
  resolveSymbolsFromText,
} from './aiResearchContext';
import {
  decodeXmlEntities,
  parseRssXmlItems,
  sanitizeHttpUrl,
} from './liveNewsFeed';
import {
  computeWholeMarketStats,
  ensureWholeUniverseLoaded,
  filterUniverseByIndustry,
  findUniverseItem,
  queryWholeMarketUniverse,
  searchUniverseByQuery,
  StockUniverseItem,
} from './universe';

test('identifies company fundamentals and news questions for context retrieval', () => {
  assert.equal(isFundamentalNewsQuestion("Explain Apple's latest earnings"), true);
  assert.equal(isFundamentalNewsQuestion('What does this SEC filing mean for AAPL?'), true);
  assert.equal(isFundamentalNewsQuestion('How do I reverse a linked list?'), false);
});

test('identifies app technical-analysis questions independently from news questions', () => {
  assert.equal(isTechnicalAnalysisQuestion('Explain AAPL RSI, MACD, and support levels'), true);
  assert.equal(isTechnicalAnalysisQuestion('What are the latest AAPL headlines?'), false);
  assert.equal(
    isFundamentalNewsQuestion('Explain the latest AAPL news and technical signal'),
    true
  );
  assert.equal(
    isTechnicalAnalysisQuestion('Explain the latest AAPL news and technical signal'),
    true
  );
});

test('detects broad live market, macro, and breaking news queries', () => {
  assert.equal(isLiveNewsOrMarketQuestion("What's moving the stock market today?"), true);
  assert.equal(isLiveNewsOrMarketQuestion('Any breaking news about the Fed and interest rates?'), true);
  assert.equal(isLiveNewsOrMarketQuestion('Why is Tesla up right now?'), true);
  assert.equal(isBreakingNewsReactionPrompt('React to this news: TSLA just recalled 200k cars'), true);
  assert.equal(isBreakingNewsReactionPrompt('How would a guidance cut change NVDA?'), true);
  assert.equal(isLiveNewsOrMarketQuestion('React to this headline on CoreWeave'), true);
  assert.equal(isBreakingNewsReactionPrompt('Write a TypeScript binary search function'), false);
  assert.equal(isLiveNewsOrMarketQuestion('Write a TypeScript binary search function'), false);
});

test('resolves company names and $TICKER mentions without false positives on uppercase stopwords', () => {
  const known = new Set(['AAPL', 'NVDA', 'TSLA', 'NOW', 'FOR', 'IS', 'COST']);
  const lookup = (sym: string) => (known.has(sym) ? { Symbol: sym } : undefined);

  assert.equal(resolveSymbolFromText("Explain Apple's latest earnings", lookup), 'AAPL');
  assert.equal(resolveSymbolFromText('What is happening with Nvidia right now?', lookup), 'NVDA');
  assert.equal(resolveSymbolFromText('Give me news and signal on CoreWeave', lookup), 'CRWV');
  assert.equal(resolveSymbolFromText('Check $CRWV and $NOW catalysts', lookup), 'CRWV');
  assert.equal(resolveSymbolFromText('How does CRWV stock look today?', lookup), 'CRWV');
  assert.equal(resolveSymbolFromText('What CPU and GPU does AWS use in SDK UI?', lookup), '');
  assert.equal(resolveSymbolFromText('WHAT IS HAPPENING NOW FOR THE MARKET', lookup), '');
});

test('resolves whole-universe company names & multi-ticker comparisons across ~15,600+ stocks without false positives', async () => {
  const loaded = await ensureWholeUniverseLoaded(400);
  assert.ok(loaded.stocks.length > 5000, `Expected full US universe loaded, got ${loaded.stocks.length}`);

  const lookup = (sym: string) => findUniverseItem(sym, loaded.stocks);

  assert.deepEqual(
    resolveSymbolsFromText('Compare NVDA vs AMD vs AVGO setups and targets', lookup, loaded.stocks, 4),
    ['NVDA', 'AMD', 'AVGO']
  );
  assert.deepEqual(
    resolveSymbolsFromText('Give me the signal, fundamentals, and live news on Duolingo', lookup, loaded.stocks, 4),
    ['DUOL']
  );
  assert.deepEqual(
    resolveSymbolsFromText('Analyze Carvana and Hims & Hers stock', lookup, loaded.stocks, 4),
    ['CVNA', 'HIMS']
  );
  assert.deepEqual(
    resolveSymbolsFromText('Find top Strong Buy semiconductor stocks under $150', lookup, loaded.stocks, 4),
    []
  );
  assert.deepEqual(
    resolveSymbolsFromText('Write a TypeScript binary search function', lookup, loaded.stocks, 4),
    []
  );

  const duolSearch = searchUniverseByQuery('Duolingo', loaded.stocks, 5);
  assert.equal(duolSearch[0]?.Symbol, 'DUOL');
});

test('parses whole-market screening discovery intents accurately', () => {
  const semi = extractWholeMarketQueryIntent('Find top Strong Buy semiconductor stocks under $150 right now');
  assert.equal(semi.isDiscoveryQuery, true);
  assert.equal(semi.sector, 'Semiconductors');
  assert.equal(semi.maxPrice, 150);
  assert.equal(semi.signalChoice, '1');

  const upside = extractWholeMarketQueryIntent('Scan the whole market for stocks under $50 with 10%+ upside');
  assert.equal(upside.isDiscoveryQuery, true);
  assert.equal(upside.sector, 'ALL');
  assert.equal(upside.maxPrice, 50);
  assert.equal(upside.targetProfitPct, 10);
  assert.equal(upside.signalChoice, '2');

  const bearEnergy = extractWholeMarketQueryIntent(
    'Which bearish energy stocks between $10 and $80 look weakest for a swing trade?'
  );
  assert.equal(bearEnergy.isDiscoveryQuery, true);
  assert.equal(bearEnergy.sector, 'Energy');
  assert.equal(bearEnergy.minPrice, 10);
  assert.equal(bearEnergy.maxPrice, 80);
  assert.equal(bearEnergy.signalChoice, '3');
  assert.equal(bearEnergy.holdDays, 7);

  const nonMarket = extractWholeMarketQueryIntent('Explain how HTTP keep-alive works');
  assert.equal(nonMarket.isDiscoveryQuery, false);
});

test('extracts concise news search topic from natural language queries', () => {
  assert.equal(
    extractNewsSearchTopic("What's the latest breaking news about Federal Reserve rate cuts?"),
    'Federal Reserve rate cuts'
  );
  assert.equal(extractNewsSearchTopic('What is the latest market news today?'), null);
});

test('parses RSS XML cleanly and rejects non-HTTP links', () => {
  assert.equal(sanitizeHttpUrl('https://finance.yahoo.com/news/test'), 'https://finance.yahoo.com/news/test');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(decodeXmlEntities('Nvidia&#x2019;s Q4 &amp; AI guidance'), "Nvidia's Q4 & AI guidance");

  const sampleXml = `
    <rss><channel>
      <item>
        <title>Fed holds rates steady - CNBC</title>
        <link>https://www.cnbc.com/2026/12/17/fed-rates.html</link>
        <pubDate>Thu, 17 Dec 2026 12:00:00 GMT</pubDate>
        <source>CNBC</source>
        <description><![CDATA[Officials signaled patience on inflation &amp; growth.]]></description>
      </item>
      <item>
        <title>Unsafe link item</title>
        <link>javascript:alert(1)</link>
        <pubDate>Thu, 17 Dec 2026 11:00:00 GMT</pubDate>
      </item>
    </channel></rss>
  `;

  const parsed = parseRssXmlItems(sampleXml, 'Fallback', 'Test Feed', 5, Date.UTC(2026, 11, 17, 12, 30, 0));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'Fed holds rates steady');
  assert.equal(parsed[0].publisher, 'CNBC');
  assert.equal(parsed[0].link, 'https://www.cnbc.com/2026/12/17/fed-rates.html');
  assert.equal(parsed[0].ageLabel, '30m ago');
  assert.equal(parsed[1].link, '');

  const compact = JSON.parse(
    buildCompactLiveFeedContext({
      marketPulse: {
        fetchedAtEt: '2026-12-17 07:30:00 ET',
        marketSession: 'PRE_MARKET',
        regime: 'RISK_ON',
        indices: [],
        isHistoricalAsOf: false,
      },
      newsFeed: {
        fetchedAtEt: '2026-12-17 07:30:00 ET',
        topicQuery: null,
        headlines: parsed,
        sourcesUsed: ['CNBC'],
      },
    })
  );
  assert.equal(compact.liveHeadlines.length, 2);
  assert.equal(compact.marketSession, 'PRE_MARKET');
});

test('fixes sector synonyms and supports full-universe querying and stats', () => {
  const sample: StockUniverseItem[] = [
    { Symbol: 'JPM', Name: 'JPMorgan Chase', Sector: 'Finance', Industry: 'Banks', Price: 240, Volume: 10_000_000, MarketCap: 680_000_000_000, ChangePct: 1.8 },
    { Symbol: 'BAC', Name: 'Bank of America', Sector: 'Finance', Industry: 'Banks', Price: 46, Volume: 35_000_000, MarketCap: 350_000_000_000, ChangePct: -0.9 },
    { Symbol: 'NEM', Name: 'Newmont Corporation', Sector: 'Basic Materials', Industry: 'Gold', Price: 45, Volume: 8_000_000, MarketCap: 51_000_000_000, ChangePct: 3.4 },
    { Symbol: 'VZ', Name: 'Verizon Communications', Sector: 'Telecommunications', Industry: 'Telecom Services', Price: 42, Volume: 16_000_000, MarketCap: 175_000_000_000, ChangePct: -0.2 },
    { Symbol: 'IONQ', Name: 'IonQ Inc.', Sector: 'Technology', Industry: 'Computer Hardware', Price: 32, Volume: 18_000_000, MarketCap: 7_000_000_000, ChangePct: 9.5 },
    { Symbol: 'SPY', Name: 'SPDR S&P 500 ETF Trust', Sector: 'ETFs', Industry: 'Broad Market ETF', Price: 595, Volume: 55_000_000, IsEtf: true, ChangePct: 0.6 },
  ];

  // Sector synonyms resolve Nasdaq/snapshot names cleanly
  assert.deepEqual(filterUniverseByIndustry(sample, 'Financials').map((s) => s.Symbol), ['JPM', 'BAC']);
  assert.deepEqual(filterUniverseByIndustry(sample, 'Materials').map((s) => s.Symbol), ['NEM']);
  assert.deepEqual(filterUniverseByIndustry(sample, 'Communication Services').map((s) => s.Symbol), ['VZ']);
  assert.deepEqual(filterUniverseByIndustry(sample, 'ETFs').map((s) => s.Symbol), ['SPY']);

  // Query by gainers, ETFs, market cap, and theme keyword
  const gainers = queryWholeMarketUniverse(sample, { assetType: 'stocks', sortBy: 'gainers', limit: 3 });
  assert.equal(gainers.items[0].Symbol, 'IONQ');
  assert.equal(gainers.items[1].Symbol, 'NEM');
  assert.equal(gainers.totalMatches, 5);

  const etfs = queryWholeMarketUniverse(sample, { assetType: 'etfs' });
  assert.equal(etfs.totalMatches, 1);
  assert.equal(etfs.items[0].Symbol, 'SPY');

  const megaBanks = queryWholeMarketUniverse(sample, {
    sector: 'Financials',
    minMarketCap: 200_000_000_000,
    maxPrice: 100,
  });
  assert.deepEqual(megaBanks.items.map((s) => s.Symbol), ['BAC']);

  const quantum = queryWholeMarketUniverse(sample, { keywords: ['quantum', 'ionq'] });
  assert.deepEqual(quantum.items.map((s) => s.Symbol), ['IONQ']);

  // Stats computation
  const stats = computeWholeMarketStats(sample);
  assert.equal(stats.totalSecurities, 6);
  assert.equal(stats.stocksCount, 5);
  assert.equal(stats.etfsCount, 1);
  assert.equal(stats.advancers, 4);
  assert.equal(stats.decliners, 2);
  assert.equal(stats.marketCapTiers.megaOver200B, 2);
  assert.equal(stats.topByMarketCap[0].Symbol, 'JPM');
  assert.equal(stats.topByVolume[0].Symbol, 'SPY');
});

test('parses expanded whole-market movers, ETF, market-cap, theme, and deeper-scan intents', async () => {
  const moversIntent = extractWholeMarketQueryIntent(
    'What are the top gainers, losers, and most active stocks in the US market right now?'
  );
  assert.equal(moversIntent.isDiscoveryQuery, true);
  assert.equal(moversIntent.wantsMovers, true);
  assert.equal(moversIntent.wantsGainers, true);
  assert.equal(moversIntent.wantsLosers, true);
  assert.equal(moversIntent.wantsMostActive, true);

  const bankIntent = extractWholeMarketQueryIntent('Find large-cap bank stocks over $20B market cap');
  assert.equal(bankIntent.sector, 'Finance');
  assert.equal(bankIntent.minMarketCap, 20_000_000_000);
  assert.equal(bankIntent.maxPrice, Infinity);

  const etfIntent = extractWholeMarketQueryIntent('How many ETFs exist and what are the largest ETFs?');
  assert.equal(etfIntent.isDiscoveryQuery, true);
  assert.equal(etfIntent.assetType, 'etfs');
  assert.equal(etfIntent.wantsMarketStats, true);
  assert.equal(etfIntent.sortBy, 'market_cap');

  const themeIntent = extractWholeMarketQueryIntent('Run a deeper scan on quantum computing stocks under $50');
  assert.equal(themeIntent.isDiscoveryQuery, true);
  assert.equal(themeIntent.wantsDeeperScan, true);
  assert.equal(themeIntent.themeLabel, 'Quantum Computing');
  assert.equal(themeIntent.maxPrice, 50);

  const prefixIntent = extractWholeMarketQueryIntent('List tickers starting with NV');
  assert.equal(prefixIntent.tickerPrefix, 'NV');

  const loaded = await ensureWholeUniverseLoaded(400);
  const lookup = (sym: string) => findUniverseItem(sym, loaded.stocks);
  assert.equal(
    resolveSymbolsFromText('Compare NVDA vs AMD vs AVGO vs TSM vs INTC vs QCOM', lookup, loaded.stocks, 6).length,
    6
  );

  // Verify real snapshot Finance/Basic Materials/Telecommunications counts are non-zero & large
  assert.ok(filterUniverseByIndustry(loaded.stocks, 'Financials').length > 1000);
  assert.ok(filterUniverseByIndustry(loaded.stocks, 'Materials').length > 100);
  assert.ok(filterUniverseByIndustry(loaded.stocks, 'Communication Services').length > 80);

  const contextJson = JSON.parse(
    buildCompactWholeMarketContext({
      summary: { source: 'whole_market_merged', totalStocks: 15617, activeStocks: 6075, sectors: [] },
      intent: themeIntent,
      matchingUniverseCount: 12,
      topUniverseMatches: [],
      screenedSetups: [],
      screenerCoverage: { analyzedCount: 140, candidatePoolCount: 500, totalMatchesReturned: 8 },
    })
  );
  assert.equal(contextJson.screenerCoverage.analyzedChartsCount, 140);
  assert.equal(contextJson.screenerCoverage.candidatePoolCount, 500);
  assert.equal(contextJson.screenerCoverage.isPartialSample, true);
});

