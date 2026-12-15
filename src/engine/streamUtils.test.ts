import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isHtmlContentType,
  looksLikeHtmlPayload,
  parseStreamingDeskSummary,
  safeParseNdjsonLine,
  safeReadJsonResponse,
} from './streamUtils.ts';
import { getUniverseCandidates, loadBundledWholeUniverseSnapshot, loadWholeUSStockUniverse } from './universe.ts';

test('isHtmlContentType and looksLikeHtmlPayload identify HTML fallback responses cleanly', () => {
  assert.equal(isHtmlContentType('text/html; charset=utf-8'), true);
  assert.equal(isHtmlContentType('application/xhtml+xml'), true);
  assert.equal(isHtmlContentType('application/x-ndjson; charset=utf-8'), false);
  assert.equal(isHtmlContentType('application/json'), false);
  assert.equal(isHtmlContentType(null), false);

  assert.equal(looksLikeHtmlPayload('<!doctype html><html></html>'), true);
  assert.equal(looksLikeHtmlPayload('   <!DOCTYPE HTML>'), true);
  assert.equal(looksLikeHtmlPayload('<html><body>502 Bad Gateway</body></html>'), true);
  assert.equal(looksLikeHtmlPayload('{"type":"init","total":100}'), false);
});

test('safeParseNdjsonLine parses valid NDJSON lines and rejects HTML without throwing SyntaxError', () => {
  const htmlRes = safeParseNdjsonLine('<!doctype html>');
  assert.deepEqual(htmlRes, { ok: false, isHtml: true });

  const blankRes = safeParseNdjsonLine('   ');
  assert.deepEqual(blankRes, { ok: false, isHtml: false });

  const validRes = safeParseNdjsonLine('{"type":"progress","analyzed":120,"total":500,"matches":2}');
  assert.equal(validRes.ok, true);
  if (validRes.ok) {
    assert.equal(validRes.data.type, 'progress');
    assert.equal(validRes.data.analyzed, 120);
  }
});

test('safeReadJsonResponse returns null for HTML 200 OK fallback responses instead of crashing JSON.parse', async () => {
  const htmlResponse = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  assert.equal(await safeReadJsonResponse(htmlResponse), null);

  const mislabeledHtml = new Response('<!doctype html>', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(await safeReadJsonResponse(mislabeledHtml), null);

  const jsonResponse = new Response(JSON.stringify({ totalStocks: 15597, activeStocks: 6094 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  assert.deepEqual(await safeReadJsonResponse(jsonResponse), {
    totalStocks: 15597,
    activeStocks: 6094,
  });
});

test('getUniverseCandidates activeExchangeOnly filters out unpriced SEC-only entries while retaining active stocks and ETFs', () => {
  const pool = [
    { Symbol: 'NVDA', Name: 'NVIDIA', Sector: 'Technology', Industry: 'Semis', Price: 140, Volume: 200_000_000 },
    { Symbol: 'SHELL1', Name: 'Inactive OTC', Sector: 'SEC Registered', Industry: 'US Public Equity' },
    { Symbol: 'ETF1', Name: 'Active ETF', Sector: 'ETFs', Industry: 'Broad ETF', Price: 95 },
  ];

  const full = getUniverseCandidates(['stocks'], 'ALL', 0, Infinity, pool, 0, false, false);
  assert.ok(full.some((s) => s.Symbol === 'SHELL1'));

  const activeOnly = getUniverseCandidates(['stocks'], 'ALL', 0, Infinity, pool, 0, false, true);
  assert.equal(activeOnly.some((s) => s.Symbol === 'SHELL1'), false);
  assert.equal(activeOnly.some((s) => s.Symbol === 'NVDA'), true);
  assert.equal(activeOnly.some((s) => s.Symbol === 'ETF1'), true);
});

test('parseStreamingDeskSummary extracts incremental VERDICT, EXECUTION_PLAN, and RISK_WARNING sections', () => {
  const partial = 'VERDICT: Bullish continuation supported by rising EMA alignment.';
  const p1 = parseStreamingDeskSummary(partial);
  assert.equal(p1.source, 'gemini-ai');
  assert.equal(p1.verdict, 'Bullish continuation supported by rising EMA alignment.');
  assert.equal(p1.executionPlan, '');
  assert.equal(p1.riskWarning, '');

  const full = [
    '**VERDICT:** Strong upside momentum with institutional accumulation.',
    '**EXECUTION_PLAN:** Enter Limit near $182.50 with +6.5% target and stop at $174.00.',
    '- RISK_WARNING: Break below 21 EMA invalidates trend thesis.',
  ].join('\n');
  const p2 = parseStreamingDeskSummary(full);
  assert.equal(p2.verdict, 'Strong upside momentum with institutional accumulation.');
  assert.equal(p2.executionPlan, 'Enter Limit near $182.50 with +6.5% target and stop at $174.00.');
  assert.equal(p2.riskWarning, 'Break below 21 EMA invalidates trend thesis.');
});

test('loadBundledWholeUniverseSnapshot supplies 10,000+ US tickers even when live directories are blocked', async () => {
  const snapshot = await loadBundledWholeUniverseSnapshot();
  assert.ok(snapshot.length >= 10000, `Expected >= 10,000 snapshot stocks, got ${snapshot.length}`);
  const symbols = new Set(snapshot.map((s) => s.Symbol));
  assert.equal(symbols.has('AAPL'), true);
  assert.equal(symbols.has('NVDA'), true);
  assert.equal(symbols.has('SPY'), true);
});

test('loadWholeUSStockUniverse still loads 10,000+ tickers when external network endpoints fail', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('Simulated datacenter block');
  }) as typeof fetch;

  try {
    const res = await loadWholeUSStockUniverse(true);
    assert.ok(res.stocks.length >= 10000, `Expected >= 10,000 stocks offline, got ${res.stocks.length}`);
    assert.equal(res.source, 'whole_market_merged');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

