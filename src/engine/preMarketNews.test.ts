import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCatalystType,
  classifyEtMarketSession,
  classifyNewsSentiment,
  computeCatalystScore,
  filterAndSortPreMarketNews,
  isGenericSyndicatedListicle,
} from './preMarketNews';
import { zonedToEpochMs } from './timeTravel';
import { PreMarketNewsItem } from '../types/premarketNews';

test('classifyEtMarketSession distinguishes PRE_MARKET, OVERNIGHT_BEFORE_OPEN, and REGULAR_HOURS down to the second', () => {
  const preStart = zonedToEpochMs('2026-10-15', '04:00:00', 'America/New_York');
  const preMid = zonedToEpochMs('2026-10-15', '08:17:43', 'America/New_York');
  const preLastSec = zonedToEpochMs('2026-10-15', '09:29:59', 'America/New_York');
  const openSec = zonedToEpochMs('2026-10-15', '09:30:00', 'America/New_York');
  const overnightSec = zonedToEpochMs('2026-10-14', '21:05:33', 'America/New_York');

  const r1 = classifyEtMarketSession(preStart);
  assert.equal(r1.session, 'PRE_MARKET');
  assert.equal(r1.releasedBeforeOpen, true);
  assert.equal(r1.etTimeOnly, '04:00:00');

  const r2 = classifyEtMarketSession(preMid);
  assert.equal(r2.session, 'PRE_MARKET');
  assert.equal(r2.publishedAtEt, '2026-10-15 08:17:43 ET');

  const r3 = classifyEtMarketSession(preLastSec);
  assert.equal(r3.session, 'PRE_MARKET');
  assert.equal(r3.releasedBeforeOpen, true);

  const r4 = classifyEtMarketSession(openSec);
  assert.equal(r4.session, 'REGULAR_HOURS');
  assert.equal(r4.releasedBeforeOpen, false);

  const r5 = classifyEtMarketSession(overnightSec);
  assert.equal(r5.session, 'OVERNIGHT_BEFORE_OPEN');
  assert.equal(r5.releasedBeforeOpen, true);
  assert.equal(r5.etTimeOnly, '21:05:33');
});

test('classifyCatalystType, sentiment, and scoring accurately rank pre-market catalysts', () => {
  assert.equal(
    classifyCatalystType('NVDA beats Q3 earnings and raises Q4 guidance above Wall Street estimates'),
    'GUIDANCE'
  );
  assert.equal(
    classifyCatalystType('Biotech wins FDA approval after strong Phase 3 clinical trial results'),
    'FDA / CLINICAL'
  );
  assert.equal(classifyNewsSentiment('Stock surges after record earnings beat and upgrade'), 'BULLISH');
  assert.equal(classifyNewsSentiment('Shares plunge as company cuts forecast and warns of recall'), 'BEARISH');
  assert.equal(
    classifyNewsSentiment('CRWV price target adjusted to $85 from $105 at Roth Capital'),
    'BEARISH'
  );
  assert.equal(
    classifyNewsSentiment('CRWV price target raised to $130 from $95 at Barclays'),
    'BULLISH'
  );
  assert.equal(
    classifyNewsSentiment('Analyst trims fair value estimate on high debt load'),
    'BEARISH'
  );
  assert.equal(
    isGenericSyndicatedListicle(
      'Global AI Cloud Market Forecast to Grow from $12B Profiling CoreWeave'
    ),
    true
  );
  assert.equal(isGenericSyndicatedListicle('CoreWeave Signs $4B AI Infrastructure Lease'), false);

  const preScore = computeCatalystScore({
    catalystType: 'FDA / CLINICAL',
    session: 'PRE_MARKET',
    preMarketChangePct: 14.2,
    sentiment: 'BULLISH',
    ageHours: 1.5,
  });
  const regScore = computeCatalystScore({
    catalystType: 'GENERAL',
    session: 'REGULAR_HOURS',
    preMarketChangePct: 0.2,
    sentiment: 'NEUTRAL',
    ageHours: 30,
  });
  assert.ok(preScore > regScore + 30);
});

test('filterAndSortPreMarketNews enforces strict pre-market vs before-open filtering and sort order', () => {
  const items: PreMarketNewsItem[] = [
    {
      id: '1',
      symbol: 'NVDA',
      companyName: 'NVIDIA Corp',
      sector: 'Technology',
      title: 'NVDA pre-market breakout on guidance raise',
      summary: 'Strong AI demand',
      publisher: 'Reuters',
      sourceFeed: 'Yahoo News',
      link: 'https://example.com/1',
      publishedMs: zonedToEpochMs('2026-10-15', '07:45:12', 'America/New_York'),
      publishedAtEt: '2026-10-15 07:45:12 ET',
      etTimeOnly: '07:45:12',
      session: 'PRE_MARKET',
      releasedBeforeOpen: true,
      catalystType: 'GUIDANCE',
      sentiment: 'BULLISH',
      catalystScore: 92,
      price: 140,
      preMarketPrice: 149.8,
      preMarketChangePct: 7.0,
      preMarketVolume: 1_200_000,
    },
    {
      id: '2',
      symbol: 'AAPL',
      companyName: 'Apple Inc.',
      sector: 'Technology',
      title: 'AAPL overnight supplier filing',
      summary: 'SEC 8-K item 2.02',
      publisher: 'SEC EDGAR',
      sourceFeed: 'SEC EDGAR 8-K',
      link: 'https://example.com/2',
      publishedMs: zonedToEpochMs('2026-10-14', '20:10:05', 'America/New_York'),
      publishedAtEt: '2026-10-14 20:10:05 ET',
      etTimeOnly: '20:10:05',
      session: 'OVERNIGHT_BEFORE_OPEN',
      releasedBeforeOpen: true,
      catalystType: 'SEC FILING',
      sentiment: 'NEUTRAL',
      catalystScore: 68,
      price: 225,
      preMarketPrice: 226.1,
      preMarketChangePct: 0.49,
      preMarketVolume: 150_000,
    },
    {
      id: '3',
      symbol: 'TSLA',
      companyName: 'Tesla Inc.',
      sector: 'Consumer Discretionary',
      title: 'TSLA midday commentary',
      summary: 'Regular session trade',
      publisher: 'Yahoo',
      sourceFeed: 'Yahoo RSS',
      link: 'https://example.com/3',
      publishedMs: zonedToEpochMs('2026-10-15', '11:30:00', 'America/New_York'),
      publishedAtEt: '2026-10-15 11:30:00 ET',
      etTimeOnly: '11:30:00',
      session: 'REGULAR_HOURS',
      releasedBeforeOpen: false,
      catalystType: 'GENERAL',
      sentiment: 'NEUTRAL',
      catalystScore: 45,
      price: 320,
      preMarketPrice: null,
      preMarketChangePct: null,
      preMarketVolume: null,
    },
  ];

  const beforeOpen = filterAndSortPreMarketNews(items, {
    sessionFilter: 'before_open',
    catalystType: 'ALL',
    sentiment: 'ALL',
    sector: 'ALL',
    keyword: '',
    sortBy: 'highest_impact',
  });
  assert.equal(beforeOpen.length, 2);
  assert.equal(beforeOpen[0].symbol, 'NVDA');

  const strictPre = filterAndSortPreMarketNews(items, {
    sessionFilter: 'strict_premarket',
    catalystType: 'ALL',
    sentiment: 'ALL',
    sector: 'ALL',
    keyword: '',
    sortBy: 'latest_time',
  });
  assert.equal(strictPre.length, 1);
  assert.equal(strictPre[0].symbol, 'NVDA');
});

test('recognizes breaking regulatory, offering, layoffs, and contract deal reaction phrases', () => {
  assert.equal(
    classifyCatalystType('Biotech jumps after FDA clears rare disease drug therapy'),
    'FDA / CLINICAL'
  );
  assert.equal(
    classifyNewsSentiment('Biotech jumps after FDA clears rare disease drug therapy'),
    'BULLISH'
  );
  assert.equal(
    classifyNewsSentiment('Company announces secondary offering and layoffs; shares tumble'),
    'BEARISH'
  );
  assert.equal(
    classifyCatalystType('CRWV secures multi-year deal with hyperscaler'),
    'CONTRACT / PRODUCT'
  );
  assert.equal(
    classifyNewsSentiment('CRWV secures multi-year deal with hyperscaler'),
    'BULLISH'
  );
});
