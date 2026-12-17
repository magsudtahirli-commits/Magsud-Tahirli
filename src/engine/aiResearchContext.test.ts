import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCompactLiveFeedContext,
  extractNewsSearchTopic,
  isBreakingNewsReactionPrompt,
  isFundamentalNewsQuestion,
  isLiveNewsOrMarketQuestion,
  isTechnicalAnalysisQuestion,
  resolveSymbolFromText,
} from './aiResearchContext';
import {
  decodeXmlEntities,
  parseRssXmlItems,
  sanitizeHttpUrl,
} from './liveNewsFeed';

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
