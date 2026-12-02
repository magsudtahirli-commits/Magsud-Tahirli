import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import { getMarketCandlesWithMeta, fetchMultiTimeframeBundle } from './src/engine/dataFetcher.ts';
import { evaluateMarketData } from './src/engine/indicators.ts';
import { fetchMarketBenchmarkData } from './src/engine/marketContext.ts';
import { runMarketScreener } from './src/engine/screenerEngine.ts';
import { DEFAULT_MIN_WIN_RATE, resolveHoldingDuration } from './src/engine/precisionFilter.ts';
import {
  analyzeStockFundamentalsWithPeers,
  runFundamentalScreener,
  runFundamentalScreenerChunked,
} from './src/engine/fundamentalScreener.ts';
import { FundamentalScreenerFilters, FundamentalSortBy, MarketCapBucket } from './src/types/fundamental.ts';
import { CombinedScreenerFilters, CombinedSortBy } from './src/types/combined.ts';
import {
  runCombinedScreenerChunked,
  synthesizeCombinedAnalysis,
} from './src/engine/combinedEngine.ts';
import { MarketType, Timeframe, TradeStyle, ScreenerFilterOptions, DeskSummary, EvaluationResult } from './src/types/market.ts';
import {
  assertNoFuture,
  buildAsOfPromptBlock,
  computeForwardOutcome,
  formatAsOfTimestamp,
  sliceCandlesAsOf,
  sliceMtfBundleAsOf,
  synthesizeIntradayDailyBar,
} from './src/engine/timeTravel.ts';
import {
  normalizeSymbol,
  getUniverseSummary,
  loadWholeUSStockUniverse,
  getCachedUniverseIfReady,
  findUniverseItem,
  getAssetIndustry,
} from './src/engine/universe.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: [path.resolve(__dirname, '.env.local'), path.resolve(__dirname, '.env')], quiet: true });

const ANALYSIS_CACHE_TTL_MS = 45 * 1000;
const analysisCache = new Map<string, { timestamp: number; evaluation: any }>();

function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function getGeminiClient(): GoogleGenAI | null {
  if (!isGeminiConfigured()) return null;
  const key = process.env.GEMINI_API_KEY!.trim();
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseAsOfInput(rawAsOf: unknown, rawTimezone: unknown): {
  asOfMs: number | null;
  asOfTimezone: string;
  error?: string;
} {
  const asOfTimezone =
    typeof rawTimezone === 'string' && rawTimezone.trim() ? rawTimezone.trim() : 'America/New_York';
  if (rawAsOf === null || rawAsOf === undefined || rawAsOf === '') {
    return { asOfMs: null, asOfTimezone };
  }
  const num = Number(rawAsOf);
  if (!Number.isFinite(num) || num <= 0) {
    return { asOfMs: null, asOfTimezone, error: 'Invalid asOf timestamp' };
  }
  if (num > Date.now()) {
    return { asOfMs: null, asOfTimezone, error: 'Backtest as-of time cannot be in the future' };
  }
  return { asOfMs: num, asOfTimezone };
}

function parseScreenerBody(body: any): ScreenerFilterOptions {
  const rawMax = body?.maxPrice;
  const maxPrice =
    rawMax === null || rawMax === undefined || rawMax === '' || !isFinite(Number(rawMax))
      ? Infinity
      : Number(rawMax);

  const rawMin = body?.minPrice;
  const minPrice =
    rawMin === null || rawMin === undefined || rawMin === '' || isNaN(Number(rawMin))
      ? 0
      : Number(rawMin);

  const rawDays = body?.holdDays;
  const hasHoldDays = rawDays !== undefined && rawDays !== null && rawDays !== '' && isFinite(Number(rawDays));
  const resolved = hasHoldDays ? resolveHoldingDuration(Number(rawDays)) : null;

  const timeframe = resolved ? resolved.timeframe : ((body?.timeframe || '1d') as Timeframe);
  const rawStyle = String(body?.tradeStyle || '').toLowerCase();
  const tradeStyle: TradeStyle = resolved
    ? resolved.tradeStyle
    : rawStyle === 'daytrade' || rawStyle === 'swing'
    ? (rawStyle as TradeStyle)
    : timeframe === '15m' || timeframe === '1h'
    ? 'daytrade'
    : 'swing';

  const rawOrderType = String(body?.orderTypeFilter || 'all').toLowerCase();
  const orderTypeFilter =
    rawOrderType === 'market' || rawOrderType === 'limit' ? rawOrderType : 'all';

  const rawLimitPrice = body?.limitPrice;
  const parsedLimitPrice =
    rawLimitPrice !== null &&
    rawLimitPrice !== undefined &&
    rawLimitPrice !== '' &&
    isFinite(Number(rawLimitPrice)) &&
    Number(rawLimitPrice) > 0
      ? Number(rawLimitPrice)
      : null;

  const rawVolRatings = Array.isArray(body?.volatilityRatings) ? body.volatilityRatings : null;
  const parsedVolRatings: number[] | undefined = rawVolRatings
    ? Array.from(
        new Set<number>(
          rawVolRatings
            .map((v: unknown) => Number(v))
            .filter((n: number): n is number => Number.isFinite(n))
            .map((n: number) => Math.max(1, Math.min(10, Math.round(n))))
        )
      ).sort((a, b) => a - b)
    : undefined;
  const volatilityRatings = parsedVolRatings && parsedVolRatings.length > 0 ? parsedVolRatings : undefined;

  const rawMinVol = body?.minVolatility;
  const rawMaxVol = body?.maxVolatility;
  let minVolatility =
    rawMinVol !== null && rawMinVol !== undefined && rawMinVol !== '' && isFinite(Number(rawMinVol))
      ? Math.max(1, Math.min(10, Math.round(Number(rawMinVol))))
      : undefined;
  let maxVolatility =
    rawMaxVol !== null && rawMaxVol !== undefined && rawMaxVol !== '' && isFinite(Number(rawMaxVol))
      ? Math.max(1, Math.min(10, Math.round(Number(rawMaxVol))))
      : undefined;
  if (minVolatility !== undefined && maxVolatility !== undefined && minVolatility > maxVolatility) {
    [minVolatility, maxVolatility] = [maxVolatility, minVolatility];
  }

  const parsedAsOf = parseAsOfInput(body?.asOf ?? body?.asOfMs, body?.asOfTimezone);
  if (parsedAsOf.error) {
    throw new Error(parsedAsOf.error);
  }

  const precisionMode = body?.precisionMode === 'sniper' ? 'sniper' : 'standard';

  const rawChunkMs = body?.chunkMs;
  const chunkMs =
    rawChunkMs !== undefined && rawChunkMs !== null && isFinite(Number(rawChunkMs)) && Number(rawChunkMs) > 0
      ? Math.max(4000, Math.min(45000, Math.round(Number(rawChunkMs))))
      : undefined;

  return {
    universeScope: body?.universeScope === 'active_market' ? 'active_market' : 'whole_market',
    markets: Array.isArray(body?.markets) && body.markets.length > 0 ? body.markets : ['stocks'],
    timeframe,
    holdDays: resolved?.holdDays,
    tradeStyle,
    asOfMs: parsedAsOf.asOfMs,
    asOfLabel: parsedAsOf.asOfMs != null ? formatAsOfTimestamp(parsedAsOf.asOfMs, parsedAsOf.asOfTimezone) : undefined,
    priceFilterEnabled: Boolean(body?.priceFilterEnabled),
    minPrice,
    maxPrice,
    sector: body?.sector || 'ALL',
    signalChoice: body?.signalChoice || '2',
    orderTypeFilter,
    limitPrice: orderTypeFilter === 'limit' ? parsedLimitPrice : null,
    minAvgVolume: Number(body?.minAvgVolume ?? 0) || 0,
    minConfidence: Number(body?.minConfidence ?? 0) || 0,
    minWinRate:
      body?.minWinRate !== undefined && body?.minWinRate !== null && isFinite(Number(body.minWinRate))
        ? Math.max(0, Number(body.minWinRate))
        : precisionMode === 'sniper'
        ? DEFAULT_MIN_WIN_RATE
        : 0,
    precisionMode,
    targetProfitPct: Math.max(0, Number(body?.targetProfitPct ?? 0) || 0),
    maxRiskPct:
      body?.maxRiskPct !== undefined &&
      body?.maxRiskPct !== null &&
      body?.maxRiskPct !== '' &&
      isFinite(Number(body.maxRiskPct))
        ? Math.max(0, Number(body.maxRiskPct))
        : 0,
    volatilityRatings,
    minVolatility,
    maxVolatility,
    maxAnalyze: body?.maxAnalyze ? Number(body.maxAnalyze) : undefined,
    startOffset: body?.startOffset ? Math.max(0, Math.floor(Number(body.startOffset) || 0)) : undefined,
    chunkMs,
  };
}

function resolvePublicBaseUrl(req: express.Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    return envUrl.replace(/\/+$/, '');
  }
  const forwardedProto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'https';
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (host) {
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return 'https://ais-pre-y5435xpaaj6fmkwamvassk-660493457080.europe-west2.run.app';
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json());

  // SEO: Search engine crawl directives & dynamic XML sitemap
  app.get('/robots.txt', (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
    res.type('text/plain; charset=utf-8');
    res.send(`User-agent: *\nAllow: /\n\nSitemap: ${baseUrl}/sitemap.xml\n`);
  });

  app.get('/sitemap.xml', (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
    const lastmod = new Date().toISOString().split('T')[0];
    res.type('application/xml; charset=utf-8');
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        `  <url>\n` +
        `    <loc>${baseUrl}/</loc>\n` +
        `    <lastmod>${lastmod}</lastmod>\n` +
        `    <changefreq>daily</changefreq>\n` +
        `    <priority>1.0</priority>\n` +
        `  </url>\n` +
        `</urlset>\n`
    );
  });

  // Google Search Console HTML file verification
  app.get('/google8eb68007d09c89ca.html', (_req, res) => {
    res.type('text/html; charset=utf-8');
    res.send('google-site-verification: google8eb68007d09c89ca.html');
  });

  // API Route: Whole US Market Universe Summary
  app.get('/api/universe', async (_req, res) => {
    try {
      const summary = await getUniverseSummary();
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json(summary);
    } catch (err: any) {
      console.error('Error in /api/universe:', err);
      return res.status(500).json({ error: err.message || 'Failed to load universe' });
    }
  });

  async function evaluateAssetCached(
    rawSymbol: string,
    rawMarket: string,
    rawDays?: unknown,
    rawTimeframe?: string,
    rawStyle?: string,
    asOfMs?: number | null,
    asOfTimezone?: string
  ): Promise<EvaluationResult | null> {
    let market = (String(rawMarket || 'stocks').toLowerCase()) as MarketType;
    const hasDays = rawDays !== undefined && rawDays !== null && rawDays !== '' && isFinite(Number(rawDays));
    const resolved = hasDays ? resolveHoldingDuration(Number(rawDays)) : null;

    const timeframe = resolved ? resolved.timeframe : ((String(rawTimeframe || '1d')) as Timeframe);
    const styleStr = String(rawStyle || '').toLowerCase();
    const tradeStyle: TradeStyle = resolved
      ? resolved.tradeStyle
      : styleStr === 'daytrade' || styleStr === 'swing'
      ? (styleStr as TradeStyle)
      : timeframe === '15m' || timeframe === '1h'
      ? 'daytrade'
      : 'swing';

    const symbol = normalizeSymbol(rawSymbol, market);
    if (symbol.endsWith('-USD') || symbol.endsWith('-USDT')) {
      market = 'crypto';
    } else if (symbol.endsWith('=X')) {
      market = 'forex';
    }

    const holdDaysKey = resolved ? resolved.holdDays : timeframe;
    const cacheKey = `${symbol}:${market}:${timeframe}:${tradeStyle}:h${holdDaysKey}:${asOfMs ?? 'live'}:${asOfTimezone ?? ''}`;
    const cached = analysisCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < ANALYSIS_CACHE_TTL_MS) {
      return cached.evaluation as EvaluationResult;
    }

    const [{ candles: fullCandles, dataSource }, rawMtfBundle, benchmarkContext] = await Promise.all([
      getMarketCandlesWithMeta(symbol, market, timeframe, { asOfMs }),
      fetchMultiTimeframeBundle(symbol, market, timeframe, { asOfMs }),
      market === 'stocks'
        ? fetchMarketBenchmarkData({ asOfMs, timeoutMs: 2500 })
        : Promise.resolve(undefined),
    ]);

    if (!fullCandles || fullCandles.length < 30) {
      return null;
    }

    let evalCandles = fullCandles;
    let evalMtfBundle = rawMtfBundle;

    if (asOfMs != null) {
      evalMtfBundle = sliceMtfBundleAsOf(rawMtfBundle, asOfMs, market);
      evalCandles = sliceCandlesAsOf(fullCandles, asOfMs, timeframe, market);
      if (market === 'stocks' && timeframe === '1d') {
        evalCandles = synthesizeIntradayDailyBar(
          evalCandles,
          evalMtfBundle['15m'] || evalMtfBundle['1h'],
          asOfMs,
          market
        );
      }
      assertNoFuture(evalCandles, asOfMs);
      if (evalCandles.length < 30) {
        return null;
      }
    }

    const evaluation = evaluateMarketData(
      evalCandles,
      symbol,
      market,
      timeframe,
      dataSource,
      tradeStyle,
      evalMtfBundle,
      asOfMs ?? undefined,
      {
        ...(market === 'stocks' && benchmarkContext ? { benchmarkContext } : {}),
        ...(resolved ? { holdDays: resolved.holdDays } : {}),
      }
    );
    if (!evaluation) {
      return null;
    }

    if (asOfMs != null) {
      evaluation.asOfTime = asOfMs;
      evaluation.asOfLabel = formatAsOfTimestamp(asOfMs, asOfTimezone || 'America/New_York');
      evaluation.forwardOutcome =
        dataSource === 'live'
          ? computeForwardOutcome(
              fullCandles,
              asOfMs,
              evaluation.price,
              resolved?.holdDays ?? 14,
              evaluation.signal,
              timeframe,
              market
            )
          : null;
    }

    const loadedUniverse = market === 'stocks' ? getCachedUniverseIfReady() : null;
    const meta = findUniverseItem(symbol, loadedUniverse?.stocks);
    if (meta) {
      evaluation.name = meta.Name;
      evaluation.sector = meta.Sector;
      evaluation.industry = meta.Industry;
    } else {
      evaluation.industry = getAssetIndustry(symbol, market);
    }

    if (analysisCache.size >= 300) {
      const oldest = analysisCache.keys().next().value;
      if (oldest !== undefined) analysisCache.delete(oldest);
    }
    analysisCache.set(cacheKey, { timestamp: Date.now(), evaluation });

    return evaluation;
  }

  // API Route: Analyze single ticker (GET + POST for flexible client payloads)
  async function handleAnalyzeRequest(params: {
    symbol: string;
    market: string;
    days?: unknown;
    timeframe?: string;
    style?: string;
    asOf?: unknown;
    asOfTimezone?: unknown;
  }, res: express.Response) {
    try {
      const parsedAsOf = parseAsOfInput(params.asOf, params.asOfTimezone);
      if (parsedAsOf.error) {
        return res.status(400).json({ error: parsedAsOf.error });
      }

      const evaluation = await evaluateAssetCached(
        params.symbol,
        params.market,
        params.days,
        params.timeframe,
        params.style,
        parsedAsOf.asOfMs,
        parsedAsOf.asOfTimezone
      );
      const aiConfigured = isGeminiConfigured();

      if (!evaluation) {
        const asOfHint =
          parsedAsOf.asOfMs != null
            ? ` as of ${formatAsOfTimestamp(parsedAsOf.asOfMs, parsedAsOf.asOfTimezone)} (note: intraday 1m–30m Yahoo history is limited to 7–60 days; use 1h or >= 3 days hold for older dates)`
            : '';
        return res.status(404).json({ error: `Not enough market data for ${params.symbol}${asOfHint}` });
      }

      return res.json({ evaluation, aiConfigured });
    } catch (err: any) {
      console.error('Error in /api/analyze:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  }

  app.get('/api/analyze', async (req, res) => {
    return handleAnalyzeRequest(
      {
        symbol: String(req.query.symbol || 'AAPL'),
        market: String(req.query.market || 'stocks'),
        days: req.query.days,
        timeframe: req.query.timeframe ? String(req.query.timeframe) : undefined,
        style: req.query.style ? String(req.query.style) : undefined,
        asOf: req.query.asOf,
        asOfTimezone: req.query.asOfTimezone,
      },
      res
    );
  });

  app.post('/api/analyze', async (req, res) => {
    const body = req.body || {};
    const firstTicker = Array.isArray(body.tickers) ? body.tickers[0] : undefined;
    return handleAnalyzeRequest(
      {
        symbol: String(body.symbol || firstTicker || 'AAPL'),
        market: String(body.market || 'stocks'),
        days: body.days ?? body.holdDays,
        timeframe: body.timeframe || body.interval ? String(body.timeframe || body.interval) : undefined,
        style: body.style || body.tradeStyle ? String(body.style || body.tradeStyle) : undefined,
        asOf: body.asOf ?? body.asOfMs,
        asOfTimezone: body.asOfTimezone,
      },
      res
    );
  });

  // API Route: Optional Gemini AI Institutional Desk Synthesis over computed quantitative metrics
  app.post('/api/ai-thesis', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      return res.json({ deskSummary: null });
    }
    try {
      const m = req.body?.metrics;
      if (!m || !m.symbol) {
        return res.status(400).json({ error: 'Missing quantitative metrics payload' });
      }

      const parsedAsOf = parseAsOfInput(req.body?.asOf ?? m.asOfTime, req.body?.asOfTimezone);
      if (parsedAsOf.error) {
        return res.status(400).json({ error: parsedAsOf.error });
      }

      // Strip any forward-verification fields just in case
      const { forwardOutcome: _ignoredForward, ActualReturnPct: _ignoredRet, ...safeMetrics } = m;
      const asOfBlock = buildAsOfPromptBlock(parsedAsOf.asOfMs, parsedAsOf.asOfTimezone);
      const baseSystemInstruction =
        'You are a senior quantitative portfolio strategist. Be concise, objective, and strictly grounded in the provided telemetry numbers. Never invent prices or guaranteed returns.';
      const systemInstruction = asOfBlock ? `${asOfBlock}${baseSystemInstruction}` : baseSystemInstruction;
      const promptContents = `${asOfBlock}Analyze this quantitative market telemetry and provide a concise institutional desk verdict, optimal execution plan, and primary risk warning.\nTelemetry JSON:\n${JSON.stringify(safeMetrics)}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: promptContents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              verdict: { type: Type.STRING, description: '1-2 sentence institutional bias and conviction summary.' },
              executionPlan: { type: Type.STRING, description: '1-2 sentence entry, projected % move, and risk execution plan.' },
              riskWarning: { type: Type.STRING, description: '1 concise sentence identifying main invalidation or regime risk.' },
            },
            required: ['verdict', 'executionPlan', 'riskWarning'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      if (parsed?.verdict && parsed?.executionPlan && parsed?.riskWarning) {
        const deskSummary: DeskSummary = {
          verdict: String(parsed.verdict),
          executionPlan: String(parsed.executionPlan),
          riskWarning: String(parsed.riskWarning),
          source: 'gemini-ai',
        };
        return res.json({ deskSummary });
      }
      return res.json({ deskSummary: null });
    } catch {
      return res.json({ deskSummary: null });
    }
  });

  // API Route: Streaming Whole-Market Screener (NDJSON)
  app.post('/api/screener/stream', async (req, res) => {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;

    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    let lastWriteAt = Date.now();
    let latestAnalyzed = 0;
    let latestTotal = 0;
    let latestMatches = 0;

    const writeEvent = (payload: unknown) => {
      if (clientClosed || res.writableEnded) return;
      lastWriteAt = Date.now();
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const heartbeatTimer = setInterval(() => {
      if (clientClosed || res.writableEnded) return;
      if (Date.now() - lastWriteAt >= 1400) {
        writeEvent({
          type: 'heartbeat',
          analyzed: latestAnalyzed,
          total: latestTotal,
          matches: latestMatches,
        });
      }
    }, 1500);

    try {
      const options = parseScreenerBody(req.body);
      const omitDoneRows = Boolean(req.body?.omitDoneRows);
      let initSent = false;

      // Flush an immediate heartbeat frame so Cloud Run / Safari never idle-timeout during cold universe load
      writeEvent({
        type: 'heartbeat',
        analyzed: options.startOffset ?? 0,
        total: 0,
        matches: 0,
      });

      const results = await runMarketScreener(
        options,
        (analyzed, total, matches, newRows, universeSource) => {
          latestAnalyzed = analyzed;
          latestTotal = total;
          latestMatches = matches;
          if (!initSent) {
            initSent = true;
            writeEvent({
              type: 'init',
              analyzed,
              total,
              universeSource: universeSource || 'fallback',
            });
          }
          if (analyzed > 0 || (newRows && newRows.length > 0)) {
            writeEvent({
              type: 'progress',
              analyzed,
              total,
              matches,
              newRows: newRows || [],
            });
          }
        },
        abortController.signal
      );

      const hasMore =
        !abortController.signal.aborted &&
        latestTotal > 0 &&
        latestAnalyzed < latestTotal;

      writeEvent({
        type: 'done',
        results: omitDoneRows ? [] : results,
        count: results.length,
        analyzed: latestAnalyzed,
        total: latestTotal,
        nextOffset: latestAnalyzed,
        hasMore,
        aborted: abortController.signal.aborted,
      });
    } catch (err: any) {
      console.error('Error in /api/screener/stream:', err);
      writeEvent({ type: 'error', error: err.message || 'Internal server error' });
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // API Route: Standard Screener scan (JSON)
  app.post('/api/screener', async (req, res) => {
    try {
      const options = parseScreenerBody(req.body);
      const results = await runMarketScreener(options);
      return res.json({ results, count: results.length });
    } catch (err: any) {
      console.error('Error in /api/screener:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Route: Raw candles
  app.get('/api/candles', async (req, res) => {
    try {
      const rawSymbol = String(req.query.symbol || 'AAPL');
      const market = (String(req.query.market || 'stocks').toLowerCase()) as MarketType;
      const timeframe = (String(req.query.timeframe || '1d')) as Timeframe;
      const parsedAsOf = parseAsOfInput(req.query.asOf, req.query.asOfTimezone);
      if (parsedAsOf.error) {
        return res.status(400).json({ error: parsedAsOf.error });
      }

      const symbol = normalizeSymbol(rawSymbol, market);
      const { candles: rawCandles, dataSource } = await getMarketCandlesWithMeta(symbol, market, timeframe, {
        asOfMs: parsedAsOf.asOfMs,
      });
      const candles =
        parsedAsOf.asOfMs != null
          ? sliceCandlesAsOf(rawCandles, parsedAsOf.asOfMs, timeframe, market)
          : rawCandles;
      assertNoFuture(candles, parsedAsOf.asOfMs);
      return res.json({ symbol, market, timeframe, dataSource, asOf: parsedAsOf.asOfMs, candles });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Error fetching candles' });
    }
  });

  function parseFundamentalNumber(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function parseFundamentalFilters(body: any): FundamentalScreenerFilters {
    const qRaw = String(body?.qualityFilter || 'good').toLowerCase();
    const qualityFilter = qRaw === 'bad' || qRaw === 'all' ? qRaw : 'good';

    const mcRaw = String(body?.marketCap || 'ALL').toUpperCase();
    const marketCap: MarketCapBucket =
      mcRaw === 'MEGA' || mcRaw === 'LARGE' || mcRaw === 'MID' || mcRaw === 'SMALL'
        ? mcRaw
        : 'ALL';

    const sortRaw = String(body?.sortBy || 'score_desc');
    const validSorts: FundamentalSortBy[] = [
      'score_desc',
      'score_asc',
      'growth_desc',
      'valuation_desc',
      'profitability_desc',
      'health_desc',
    ];
    const sortBy: FundamentalSortBy = validSorts.includes(sortRaw as FundamentalSortBy)
      ? (sortRaw as FundamentalSortBy)
      : 'score_desc';

    const rawChunkMs = body?.chunkMs;
    const chunkMs =
      rawChunkMs !== undefined && rawChunkMs !== null && isFinite(Number(rawChunkMs)) && Number(rawChunkMs) > 0
        ? Math.max(4000, Math.min(45000, Math.round(Number(rawChunkMs))))
        : undefined;

    const rawMaxScan = parseFundamentalNumber(body?.maxScan);
    const maxScan = rawMaxScan !== null && rawMaxScan > 0 ? Math.round(rawMaxScan) : undefined;
    const startOffset = body?.startOffset ? Math.max(0, Math.floor(Number(body.startOffset) || 0)) : undefined;

    return {
      qualityFilter,
      marketCap,
      industry: typeof body?.industry === 'string' && body.industry.trim() ? body.industry.trim() : 'ALL',
      country: typeof body?.country === 'string' && body.country.trim() ? body.country.trim() : 'ALL',
      minScore: parseFundamentalNumber(body?.minScore),
      maxScore: parseFundamentalNumber(body?.maxScore),
      minRevenueGrowthPct: parseFundamentalNumber(body?.minRevenueGrowthPct),
      minEpsGrowthPct: parseFundamentalNumber(body?.minEpsGrowthPct),
      maxPE: parseFundamentalNumber(body?.maxPE),
      maxForwardPE: parseFundamentalNumber(body?.maxForwardPE),
      maxPEG: parseFundamentalNumber(body?.maxPEG),
      minROIC: parseFundamentalNumber(body?.minROIC),
      maxDebtToEbitda: parseFundamentalNumber(body?.maxDebtToEbitda),
      sortBy,
      universeScope: body?.universeScope === 'benchmark' ? 'benchmark' : 'whole_market',
      maxScan,
      startOffset,
      chunkMs,
    };
  }

  function sanitizeFundamentalSymbol(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const sym = raw.trim().toUpperCase();
    if (!/^[A-Z0-9.-]{1,12}$/.test(sym)) return null;
    return sym;
  }

  // API Route: Fundamental single-stock analysis (GET & POST)
  app.get('/api/fundamental/analyze', async (req, res) => {
    try {
      const symbol = sanitizeFundamentalSymbol(req.query.symbol || 'AAPL');
      if (!symbol) {
        return res.status(400).json({ error: 'Invalid ticker symbol format' });
      }
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const analysis = await analyzeStockFundamentalsWithPeers(symbol, { forceRefresh });
      if (!analysis) {
        return res.status(404).json({ error: `No fundamental financial data found for ${symbol}` });
      }
      return res.json({ analysis });
    } catch (err: any) {
      console.error('Error in /api/fundamental/analyze:', err);
      return res.status(500).json({ error: err.message || 'Failed to analyze stock fundamentals' });
    }
  });

  app.post('/api/fundamental/analyze', async (req, res) => {
    try {
      const symbol = sanitizeFundamentalSymbol(req.body?.symbol || 'AAPL');
      if (!symbol) {
        return res.status(400).json({ error: 'Invalid ticker symbol format' });
      }
      const forceRefresh = Boolean(req.body?.refresh);
      const analysis = await analyzeStockFundamentalsWithPeers(symbol, { forceRefresh });
      if (!analysis) {
        return res.status(404).json({ error: `No fundamental financial data found for ${symbol}` });
      }
      return res.json({ analysis });
    } catch (err: any) {
      console.error('Error in POST /api/fundamental/analyze:', err);
      return res.status(500).json({ error: err.message || 'Failed to analyze stock fundamentals' });
    }
  });

  // API Route: Fundamental Screener (JSON)
  app.post('/api/fundamental/screener', async (req, res) => {
    try {
      const filters = parseFundamentalFilters(req.body);
      const results = await runFundamentalScreener(filters);
      return res.json({ results, count: results.length });
    } catch (err: any) {
      console.error('Error in /api/fundamental/screener:', err);
      return res.status(500).json({ error: err.message || 'Failed to run fundamental screener' });
    }
  });

  // API Route: Fundamental Screener (Streaming NDJSON)
  app.post('/api/fundamental/screener/stream', async (req, res) => {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;

    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    let lastWriteAt = Date.now();
    let latestAnalyzed = 0;
    let latestTotal = 0;
    let latestMatches = 0;

    const writeEvent = (payload: unknown) => {
      if (clientClosed || res.writableEnded) return;
      lastWriteAt = Date.now();
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const heartbeatTimer = setInterval(() => {
      if (clientClosed || res.writableEnded) return;
      if (Date.now() - lastWriteAt >= 1400) {
        writeEvent({
          type: 'heartbeat',
          analyzed: latestAnalyzed,
          total: latestTotal,
          matches: latestMatches,
        });
      }
    }, 1500);

    try {
      const filters = parseFundamentalFilters(req.body);
      const omitDoneRows = Boolean(req.body?.omitDoneRows);
      writeEvent({ type: 'heartbeat', analyzed: filters.startOffset ?? 0, total: 0, matches: 0 });
      let initSent = false;

      const chunkRes = await runFundamentalScreenerChunked(
        filters,
        (analyzed, total, matches, newRows, universeSource) => {
          latestAnalyzed = analyzed;
          latestTotal = total;
          latestMatches = matches;
          if (!initSent) {
            initSent = true;
            writeEvent({
              type: 'init',
              analyzed,
              total,
              universeSource: universeSource || 'fallback',
            });
          }
          if (analyzed > 0 || newRows.length > 0) {
            writeEvent({
              type: 'progress',
              analyzed,
              total,
              matches,
              newRows,
            });
          }
        },
        abortController.signal
      );

      writeEvent({
        type: 'done',
        results: omitDoneRows ? [] : chunkRes.results,
        count: chunkRes.results.length,
        analyzed: chunkRes.analyzed,
        total: chunkRes.total,
        nextOffset: chunkRes.nextOffset,
        hasMore: chunkRes.hasMore,
        aborted: abortController.signal.aborted,
      });
    } catch (err: any) {
      console.error('Error in /api/fundamental/screener/stream:', err);
      writeEvent({ type: 'error', error: err.message || 'Internal server error' });
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  function parseCombinedFilters(body: any): CombinedScreenerFilters {
    const rawDays = body?.holdDays ?? body?.days;
    const holdDays =
      rawDays !== undefined && rawDays !== null && rawDays !== '' && isFinite(Number(rawDays))
        ? resolveHoldingDuration(Number(rawDays)).holdDays
        : 14;

    const rawMax = body?.maxPrice;
    const maxPrice =
      rawMax === null || rawMax === undefined || rawMax === '' || !isFinite(Number(rawMax))
        ? Infinity
        : Number(rawMax);
    const rawMin = body?.minPrice;
    const minPrice =
      rawMin === null || rawMin === undefined || rawMin === '' || isNaN(Number(rawMin))
        ? 0
        : Number(rawMin);

    const rawOrderType = String(body?.orderTypeFilter || 'all').toLowerCase();
    const orderTypeFilter =
      rawOrderType === 'market' || rawOrderType === 'limit' ? rawOrderType : 'all';
    const rawLimitPrice = body?.limitPrice;
    const limitPrice =
      orderTypeFilter === 'limit' &&
      rawLimitPrice !== null &&
      rawLimitPrice !== undefined &&
      rawLimitPrice !== '' &&
      isFinite(Number(rawLimitPrice)) &&
      Number(rawLimitPrice) > 0
        ? Number(rawLimitPrice)
        : null;

    const rawVolRatings = Array.isArray(body?.volatilityRatings) ? body.volatilityRatings : null;
    const parsedVolRatings: number[] | undefined = rawVolRatings
      ? Array.from(
          new Set<number>(
            rawVolRatings
              .map((v: unknown) => Number(v))
              .filter((n: number): n is number => Number.isFinite(n))
              .map((n: number) => Math.max(1, Math.min(10, Math.round(n))))
          )
        ).sort((a, b) => a - b)
      : undefined;

    const qRaw = String(body?.qualityFilter || 'good').toLowerCase();
    const qualityFilter = qRaw === 'bad' || qRaw === 'all' ? qRaw : 'good';

    const mcRaw = String(body?.marketCap || 'ALL').toUpperCase();
    const marketCap: MarketCapBucket =
      mcRaw === 'MEGA' || mcRaw === 'LARGE' || mcRaw === 'MID' || mcRaw === 'SMALL'
        ? mcRaw
        : 'ALL';

    const sortRaw = String(body?.sortBy || 'combined_desc');
    const validSorts: CombinedSortBy[] = [
      'combined_desc',
      'fundamental_desc',
      'technical_desc',
      'growth_desc',
      'valuation_desc',
      'profitability_desc',
    ];
    const sortBy: CombinedSortBy = validSorts.includes(sortRaw as CombinedSortBy)
      ? (sortRaw as CombinedSortBy)
      : 'combined_desc';

    const rawChunkMs = body?.chunkMs;
    const chunkMs =
      rawChunkMs !== undefined && rawChunkMs !== null && isFinite(Number(rawChunkMs)) && Number(rawChunkMs) > 0
        ? Math.max(4000, Math.min(45000, Math.round(Number(rawChunkMs))))
        : undefined;

    const rawMaxScan = parseFundamentalNumber(body?.maxScan);
    const maxScan = rawMaxScan !== null && rawMaxScan > 0 ? Math.round(rawMaxScan) : undefined;
    const startOffset = body?.startOffset ? Math.max(0, Math.floor(Number(body.startOffset) || 0)) : undefined;

    return {
      holdDays,
      priceFilterEnabled: Boolean(body?.priceFilterEnabled),
      minPrice,
      maxPrice,
      sector: typeof body?.sector === 'string' && body.sector.trim() ? body.sector.trim() : 'ALL',
      signalChoice:
        body?.signalChoice === '1' ||
        body?.signalChoice === '2' ||
        body?.signalChoice === '3' ||
        body?.signalChoice === '4' ||
        body?.signalChoice === '5' ||
        body?.signalChoice === '6' ||
        body?.signalChoice === '7'
          ? body.signalChoice
          : '2',
      orderTypeFilter,
      limitPrice,
      minAvgVolume: Number(body?.minAvgVolume ?? 0) || 0,
      targetProfitPct: Math.max(0, Number(body?.targetProfitPct ?? 0) || 0),
      volatilityRatings: parsedVolRatings && parsedVolRatings.length > 0 ? parsedVolRatings : undefined,
      qualityFilter,
      marketCap,
      minFundamentalScore: parseFundamentalNumber(body?.minFundamentalScore),
      maxFundamentalScore: parseFundamentalNumber(body?.maxFundamentalScore),
      minRevenueGrowthPct: parseFundamentalNumber(body?.minRevenueGrowthPct),
      maxPE: parseFundamentalNumber(body?.maxPE),
      minROIC: parseFundamentalNumber(body?.minROIC),
      maxDebtToEbitda: parseFundamentalNumber(body?.maxDebtToEbitda),
      sortBy,
      universeScope: body?.universeScope === 'benchmark' ? 'benchmark' : 'whole_market',
      maxScan,
      startOffset,
      chunkMs,
    };
  }

  async function handleCombinedAnalyzeRequest(
    params: {
      symbol: unknown;
      days?: unknown;
      asOf?: unknown;
      asOfTimezone?: unknown;
      refresh?: boolean;
    },
    res: express.Response
  ) {
    try {
      const symbol = sanitizeFundamentalSymbol(params.symbol || 'AAPL');
      if (!symbol) {
        return res.status(400).json({ error: 'Invalid stock ticker symbol format' });
      }
      const parsedAsOf = parseAsOfInput(params.asOf, params.asOfTimezone);
      if (parsedAsOf.error) {
        return res.status(400).json({ error: parsedAsOf.error });
      }

      const holdDays =
        params.days !== undefined && params.days !== null && params.days !== '' && isFinite(Number(params.days))
          ? resolveHoldingDuration(Number(params.days)).holdDays
          : 14;

      const [technical, fundamental] = await Promise.all([
        evaluateAssetCached(
          symbol,
          'stocks',
          holdDays,
          undefined,
          undefined,
          parsedAsOf.asOfMs,
          parsedAsOf.asOfTimezone
        ),
        analyzeStockFundamentalsWithPeers(symbol, { forceRefresh: Boolean(params.refresh) }),
      ]);

      if (!technical) {
        return res.status(404).json({ error: `Not enough market price data for ${symbol}` });
      }
      if (!fundamental) {
        return res.status(404).json({ error: `No corporate financial statement data found for ${symbol}` });
      }

      const combined = synthesizeCombinedAnalysis(technical, fundamental, holdDays);
      return res.json({ combined, aiConfigured: isGeminiConfigured() });
    } catch (err: any) {
      console.error('Error in /api/combined/analyze:', err);
      return res.status(500).json({ error: err.message || 'Failed to run combined analysis' });
    }
  }

  app.get('/api/combined/analyze', async (req, res) => {
    return handleCombinedAnalyzeRequest(
      {
        symbol: req.query.symbol || 'AAPL',
        days: req.query.days ?? req.query.holdDays,
        asOf: req.query.asOf,
        asOfTimezone: req.query.asOfTimezone,
        refresh: req.query.refresh === '1' || req.query.refresh === 'true',
      },
      res
    );
  });

  app.post('/api/combined/analyze', async (req, res) => {
    return handleCombinedAnalyzeRequest(
      {
        symbol: req.body?.symbol || 'AAPL',
        days: req.body?.days ?? req.body?.holdDays,
        asOf: req.body?.asOf ?? req.body?.asOfMs,
        asOfTimezone: req.body?.asOfTimezone,
        refresh: Boolean(req.body?.refresh),
      },
      res
    );
  });

  // API Route: Combined (Regular + Fundamental) Screener (Streaming NDJSON)
  app.post('/api/combined/screener/stream', async (req, res) => {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;

    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    let lastWriteAt = Date.now();
    let latestAnalyzed = 0;
    let latestTotal = 0;
    let latestMatches = 0;

    const writeEvent = (payload: unknown) => {
      if (clientClosed || res.writableEnded) return;
      lastWriteAt = Date.now();
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const heartbeatTimer = setInterval(() => {
      if (clientClosed || res.writableEnded) return;
      if (Date.now() - lastWriteAt >= 1400) {
        writeEvent({
          type: 'heartbeat',
          analyzed: latestAnalyzed,
          total: latestTotal,
          matches: latestMatches,
        });
      }
    }, 1500);

    try {
      const filters = parseCombinedFilters(req.body);
      const omitDoneRows = Boolean(req.body?.omitDoneRows);
      writeEvent({ type: 'heartbeat', analyzed: filters.startOffset ?? 0, total: 0, matches: 0 });
      let initSent = false;

      const chunkRes = await runCombinedScreenerChunked(
        filters,
        (analyzed, total, matches, newRows, universeSource) => {
          latestAnalyzed = analyzed;
          latestTotal = total;
          latestMatches = matches;
          if (!initSent) {
            initSent = true;
            writeEvent({
              type: 'init',
              analyzed,
              total,
              universeSource: universeSource || 'fallback',
            });
          }
          if (analyzed > 0 || newRows.length > 0) {
            writeEvent({
              type: 'progress',
              analyzed,
              total,
              matches,
              newRows,
            });
          }
        },
        abortController.signal
      );

      writeEvent({
        type: 'done',
        results: omitDoneRows ? [] : chunkRes.results,
        count: chunkRes.results.length,
        analyzed: chunkRes.analyzed,
        total: chunkRes.total,
        nextOffset: chunkRes.nextOffset,
        hasMore: chunkRes.hasMore,
        aborted: abortController.signal.aborted,
      });
    } catch (err: any) {
      console.error('Error in /api/combined/screener/stream:', err);
      writeEvent({ type: 'error', error: err.message || 'Internal server error' });
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Ensure unknown /api/* routes and API errors always return JSON, never index.html
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) {
      if (res.headersSent) {
        return res.end();
      }
      return res.status(err?.status || 500).json({ error: err?.message || 'Internal server error' });
    }
    return next(err);
  });

  // Vite middleware in dev or static files in production
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist/index.html'));
    });
  } else {
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript; charset=utf-8');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const data = {};
  return {
    data,
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Carbon Trading AI server listening on http://0.0.0.0:${PORT}`);
    // Pre-warm the whole US stock market directory immediately in the background
    void loadWholeUSStockUniverse().catch(() => {});
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 0;
}

startServer();
