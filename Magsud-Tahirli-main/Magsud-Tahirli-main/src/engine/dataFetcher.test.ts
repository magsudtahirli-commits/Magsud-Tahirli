import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAlphaVantageCandles } from './dataFetcher';

test('fetchAlphaVantageCandles parses TIME_SERIES_DAILY JSON and orders ascending', async () => {
  const origKey = process.env.ALPHAVANTAGE_API_KEY;
  const origFetch = globalThis.fetch;

  process.env.ALPHAVANTAGE_API_KEY = 'TEST_AV_KEY';
  let capturedUrl = '';

  globalThis.fetch = (async (input: string | URL | Request) => {
    capturedUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const series: Record<string, Record<string, string>> = {};
    // Build 95 descending daily bars
    const startDate = new Date('2025-01-02T00:00:00Z');
    for (let i = 0; i < 95; i++) {
      const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
      const iso = d.toISOString().slice(0, 10);
      const base = 180 + i * 0.5;
      series[iso] = {
        '1. open': base.toFixed(2),
        '2. high': (base + 2.1).toFixed(2),
        '3. low': (base - 1.4).toFixed(2),
        '4. close': (base + 0.8).toFixed(2),
        '5. volume': String(40_000_000 + i * 100_000),
      };
    }
    return new Response(
      JSON.stringify({
        'Meta Data': { '2. Symbol': 'AAPL' },
        'Time Series (Daily)': series,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const candles = await fetchAlphaVantageCandles('AAPL', 'stocks', '1d', 90);
    assert.ok(candles !== null, 'Expected valid candles from Alpha Vantage mock');
    assert.ok(candles.length >= 90, `Expected >= 90 bars, got ${candles.length}`);
    assert.match(capturedUrl, /function=TIME_SERIES_DAILY/);
    assert.match(capturedUrl, /symbol=AAPL/);
    assert.match(capturedUrl, /outputsize=compact/);
    assert.match(capturedUrl, /apikey=TEST_AV_KEY/);
    for (let i = 1; i < candles.length; i++) {
      assert.ok(candles[i].time > candles[i - 1].time, 'Candles must be sorted ascending by timestamp');
    }
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) {
      delete process.env.ALPHAVANTAGE_API_KEY;
    } else {
      process.env.ALPHAVANTAGE_API_KEY = origKey;
    }
  }
});

test('fetchAlphaVantageCandles returns null cleanly when daily quota Information message is received', async () => {
  const origKey = process.env.ALPHAVANTAGE_API_KEY;
  const origFetch = globalThis.fetch;

  process.env.ALPHAVANTAGE_API_KEY = 'TEST_AV_KEY';
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        Information: 'Thank you for using Alpha Vantage! Our standard API rate limit is 25 requests per day.',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const candles = await fetchAlphaVantageCandles('MSFT', 'stocks', '1d', 90);
    assert.equal(candles, null);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) {
      delete process.env.ALPHAVANTAGE_API_KEY;
    } else {
      process.env.ALPHAVANTAGE_API_KEY = origKey;
    }
  }
});
