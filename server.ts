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
import { resolveHoldingDuration } from './src/engine/precisionFilter.ts';
import { MarketType, Timeframe, TradeStyle, ScreenerFilterOptions, DeskSummary, WatchlistItem, WatchlistNotification, EvaluationResult } from './src/types/market.ts';
import { FundamentalScreenerFilters, FundamentalThesis, FundamentalVerdict } from './src/types/fundamental.ts';
import { analyzeCompanyFundamentals, runFundamentalScreener } from './src/engine/fundamentalScreener.ts';
import { PreMarketNewsFilters } from './src/types/premarketNews.ts';
import { runPreMarketNewsScreener } from './src/engine/preMarketNews.ts';
import { evaluateWatchlistTransition, normalizeWatchlistTriggerMode } from './src/engine/watchlistLogic.ts';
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

  const rawChunkMs = body?.chunkMs;
  const chunkMs =
    rawChunkMs !== undefined && rawChunkMs !== null && isFinite(Number(rawChunkMs)) && Number(rawChunkMs) > 0
      ? Math.max(4000, Math.min(45000, Math.round(Number(rawChunkMs))))
      : undefined;

  return {
    universeScope: body?.universeScope === 'active_market' ? 'active_market' : 'whole_market',
    markets: ['stocks'],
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
    minAvgVolume: Number(body?.minAvgVolume ?? 0) || 0,
    minConfidence: Number(body?.minConfidence ?? 0) || 0,
    minWinRate:
      body?.minWinRate !== undefined && body?.minWinRate !== null && isFinite(Number(body.minWinRate))
        ? Math.max(0, Number(body.minWinRate))
        : 0,
    precisionMode: 'standard',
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
    const market: MarketType = 'stocks';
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

  // API Route: Watchlist live signal check & change detection
  app.post('/api/watchlist/check', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        return res.json({ items: [], notifications: [] });
      }

      const items: WatchlistItem[] = rawItems.slice(0, 50).map((it: any) => ({
        id: String(it.id || ''),
        symbol: String(it.symbol || '').trim().toUpperCase(),
        market: 'stocks',
        holdDays: resolveHoldingDuration(Number(it.holdDays ?? 14)).holdDays,
        triggerMode: normalizeWatchlistTriggerMode(it.triggerMode),
        paused: Boolean(it.paused),
        lastSignal: it.lastSignal ?? null,
        lastPrice: typeof it.lastPrice === 'number' && isFinite(it.lastPrice) ? it.lastPrice : null,
        lastOrderType: it.lastOrderType,
        lastOrderInstruction: typeof it.lastOrderInstruction === 'string' ? it.lastOrderInstruction : undefined,
        lastCheckedAt: typeof it.lastCheckedAt === 'string' ? it.lastCheckedAt : null,
        createdAt: typeof it.createdAt === 'string' ? it.createdAt : new Date().toISOString(),
        lastNotifiedAt: typeof it.lastNotifiedAt === 'string' ? it.lastNotifiedAt : null,
        lastNotifiedSignal: it.lastNotifiedSignal ?? null,
      }));

      const nowIso = new Date().toISOString();
      const updatedItems: WatchlistItem[] = new Array(items.length);
      const notifications: WatchlistNotification[] = [];

      const CONCURRENCY = 4;
      let cursor = 0;

      const worker = async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          const item = items[idx];
          if (!item.symbol || item.paused) {
            updatedItems[idx] = item;
            continue;
          }
          try {
            const evaluation = await evaluateAssetCached(item.symbol, item.market, item.holdDays);
            if (!evaluation) {
              updatedItems[idx] = { ...item, lastCheckedAt: nowIso };
              continue;
            }
            const { updatedItem, notification } = evaluateWatchlistTransition(item, evaluation, nowIso);
            updatedItems[idx] = updatedItem;
            if (notification) {
              notifications.push(notification);
            }
          } catch {
            updatedItems[idx] = { ...item, lastCheckedAt: nowIso };
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => worker())
      );

      return res.json({ items: updatedItems, notifications });
    } catch (err: any) {
      console.error('Error in /api/watchlist/check:', err);
      return res.status(500).json({ error: err.message || 'Failed to check watchlist signals' });
    }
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
      const {
        forwardOutcome: _ignoredForward,
        ActualReturnPct: _ignoredRet,
        ActualPeakPct: _ignoredPeak,
        ActualPeakPrice: _ignoredPeakPrice,
        ActualHit: _ignoredHit,
        ...safeMetrics
      } = m;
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
      const market: MarketType = 'stocks';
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

  function parseFundamentalScreenerBody(body: any): FundamentalScreenerFilters {
    const numOrNullField = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const qualityRaw = String(body?.qualityFilter || 'good').toLowerCase();
    const qualityFilter =
      qualityRaw === 'bad' || qualityRaw === 'all' ? qualityRaw : 'good';

    const mcRaw = String(body?.marketCap || 'all').toLowerCase();
    const marketCap =
      mcRaw === 'mega' || mcRaw === 'large' || mcRaw === 'mid' || mcRaw === 'small' || mcRaw === 'micro'
        ? mcRaw
        : 'all';

    const sortRaw = String(body?.sortBy || '').toLowerCase();
    const sortBy =
      sortRaw === 'lowest_score' ||
      sortRaw === 'highest_growth' ||
      sortRaw === 'best_valuation' ||
      sortRaw === 'best_profitability' ||
      sortRaw === 'lowest_risk' ||
      sortRaw === 'highest_score'
        ? sortRaw
        : qualityFilter === 'bad'
        ? 'lowest_score'
        : 'highest_score';

    const minScoreRaw = numOrNullField(body?.minScore);
    const maxScoreRaw = numOrNullField(body?.maxScore);
    const minScore = minScoreRaw !== null ? Math.max(0, Math.min(100, minScoreRaw)) : 0;
    const maxScore = maxScoreRaw !== null ? Math.max(minScore, Math.min(100, maxScoreRaw)) : 100;

    const customTickers = Array.isArray(body?.customTickers)
      ? body.customTickers.map((t: unknown) => String(t || '').trim().toUpperCase()).filter(Boolean)
      : typeof body?.tickers === 'string' && body.tickers.trim()
      ? body.tickers.split(/[\s,;]+/).map((t: string) => t.trim().toUpperCase()).filter(Boolean)
      : undefined;

    const rawChunkMs = body?.chunkMs;
    const chunkMs =
      rawChunkMs !== undefined && rawChunkMs !== null && isFinite(Number(rawChunkMs)) && Number(rawChunkMs) > 0
        ? Math.max(4000, Math.min(45000, Math.round(Number(rawChunkMs))))
        : undefined;

    const rawMaxAnalyze = numOrNullField(body?.maxAnalyze);
    const maxAnalyze = rawMaxAnalyze !== null && rawMaxAnalyze > 0 ? Math.round(rawMaxAnalyze) : undefined;
    const startOffset = body?.startOffset ? Math.max(0, Math.floor(Number(body.startOffset) || 0)) : undefined;

    return {
      qualityFilter,
      marketCap,
      industry: String(body?.industry || 'ALL'),
      country: String(body?.country || 'ALL'),
      minScore,
      maxScore,
      minRevenueGrowthPct: numOrNullField(body?.minRevenueGrowthPct),
      minEpsGrowthPct: numOrNullField(body?.minEpsGrowthPct),
      maxPe: numOrNullField(body?.maxPe),
      maxForwardPe: numOrNullField(body?.maxForwardPe),
      maxPeg: numOrNullField(body?.maxPeg),
      minRoicPct: numOrNullField(body?.minRoicPct),
      maxDebtToEbitda: numOrNullField(body?.maxDebtToEbitda),
      sortBy,
      universeScope: body?.universeScope === 'benchmark' ? 'benchmark' : 'whole_market',
      customTickers,
      maxAnalyze,
      startOffset,
      chunkMs,
    };
  }

  // API Route: Fundamental Analyzer (Mode B)
  app.get('/api/fundamental/analyze', async (req, res) => {
    try {
      const symbol = String(req.query.symbol || 'AAPL').trim().toUpperCase();
      const analysis = await analyzeCompanyFundamentals(symbol, { includePeers: true, includeSec: true });
      if (!analysis) {
        return res.status(404).json({ error: `Fundamental financial data is not available for ${symbol}` });
      }
      return res.json({ analysis, aiConfigured: isGeminiConfigured() });
    } catch (err: any) {
      console.error('Error in GET /api/fundamental/analyze:', err);
      return res.status(500).json({ error: err.message || 'Failed to analyze company fundamentals' });
    }
  });

  app.post('/api/fundamental/analyze', async (req, res) => {
    try {
      const symbol = String(req.body?.symbol || 'AAPL').trim().toUpperCase();
      const analysis = await analyzeCompanyFundamentals(symbol, { includePeers: true, includeSec: true });
      if (!analysis) {
        return res.status(404).json({ error: `Fundamental financial data is not available for ${symbol}` });
      }
      return res.json({ analysis, aiConfigured: isGeminiConfigured() });
    } catch (err: any) {
      console.error('Error in POST /api/fundamental/analyze:', err);
      return res.status(500).json({ error: err.message || 'Failed to analyze company fundamentals' });
    }
  });

  // API Route: Optional Gemini Fundamental Equity Research Thesis
  app.post('/api/fundamental/ai-thesis', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      return res.json({ thesis: null });
    }
    try {
      const a = req.body?.analysis;
      if (!a || !a.symbol) {
        return res.status(400).json({ error: 'Missing fundamental analysis payload' });
      }
      const snapshot = {
        symbol: a.symbol,
        companyName: a.companyName,
        sector: a.sector,
        industry: a.industry,
        overallScore: a.overallScore,
        classification: a.classification,
        categories: a.categories,
        raw: {
          price: a.raw?.price,
          marketCap: a.raw?.marketCap,
          roePct: a.raw?.roePct,
          roicPct: a.raw?.roicPct,
          grossMarginPct: a.raw?.grossMarginPct,
          operatingMarginPct: a.raw?.operatingMarginPct,
          netMarginPct: a.raw?.netMarginPct,
          revenueGrowthYoYPct: a.raw?.revenueGrowthYoYPct,
          revenueCagr5YPct: a.raw?.revenueCagr5YPct,
          epsGrowthYoYPct: a.raw?.epsGrowthYoYPct,
          forwardEpsGrowthPct: a.raw?.forwardEpsGrowthPct,
          debtToEquity: a.raw?.debtToEquity,
          debtToEbitda: a.raw?.debtToEbitda,
          currentRatio: a.raw?.currentRatio,
          freeCashFlowTTM: a.raw?.freeCashFlowTTM,
          peRatio: a.raw?.peRatio,
          forwardPe: a.raw?.forwardPe,
          pegRatio: a.raw?.pegRatio,
          evToEbitda: a.raw?.evToEbitda,
          shareDilutionYoYPct: a.raw?.shareDilutionYoYPct,
        },
      };

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Write an institutional fundamental equity research thesis strictly grounded in the audited metrics below. Do not invent any numbers.\n${JSON.stringify(snapshot)}`,
        config: {
          systemInstruction:
            'You are a senior institutional fundamental equity analyst. Be crisp, objective, and grounded strictly in provided financial metrics.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              verdict: { type: Type.STRING, description: 'One of: STRONG BUY CANDIDATE, BUY CANDIDATE, NEUTRAL, WEAK, AVOID' },
              headline: { type: Type.STRING },
              biggestStrengths: { type: Type.ARRAY, items: { type: Type.STRING } },
              biggestWeaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
              financialHealthAssessment: { type: Type.STRING },
              earningsSustainability: { type: Type.STRING },
              valuationVerdict: { type: Type.STRING },
              competitiveAdvantage: { type: Type.STRING },
              keyRisks: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: [
              'verdict',
              'headline',
              'biggestStrengths',
              'biggestWeaknesses',
              'financialHealthAssessment',
              'earningsSustainability',
              'valuationVerdict',
              'competitiveAdvantage',
              'keyRisks',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const allowedVerdicts = new Set<FundamentalVerdict>([
        'STRONG BUY CANDIDATE',
        'BUY CANDIDATE',
        'NEUTRAL',
        'WEAK',
        'AVOID',
      ]);
      const verdict: FundamentalVerdict = allowedVerdicts.has(parsed.verdict) ? parsed.verdict : a.verdict;
      const thesis: FundamentalThesis = {
        verdict,
        headline: String(parsed.headline || a.thesis?.headline || ''),
        biggestStrengths: Array.isArray(parsed.biggestStrengths) ? parsed.biggestStrengths.map(String).slice(0, 4) : [],
        biggestWeaknesses: Array.isArray(parsed.biggestWeaknesses) ? parsed.biggestWeaknesses.map(String).slice(0, 4) : [],
        financialHealthAssessment: String(parsed.financialHealthAssessment || ''),
        earningsSustainability: String(parsed.earningsSustainability || ''),
        valuationVerdict: String(parsed.valuationVerdict || ''),
        competitiveAdvantage: String(parsed.competitiveAdvantage || ''),
        keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks.map(String).slice(0, 4) : [],
        source: 'gemini-ai',
      };
      return res.json({ thesis });
    } catch {
      return res.json({ thesis: null });
    }
  });

  // API Route: Fundamental Screener (Mode A JSON & Streaming NDJSON)
  app.post('/api/fundamental/screener', async (req, res) => {
    try {
      const filters = parseFundamentalScreenerBody(req.body);
      const result = await runFundamentalScreener(filters);
      return res.json(result);
    } catch (err: any) {
      console.error('Error in /api/fundamental/screener:', err);
      return res.status(500).json({ error: err.message || 'Fundamental screener failed' });
    }
  });

  app.post('/api/fundamental/screener/stream', async (req, res) => {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        abortController.abort();
      }
    });

    let lastWriteAt = Date.now();
    let latestAnalyzed = 0;
    let latestTotal = 0;
    let latestMatches = 0;

    const writeLine = (payload: unknown) => {
      if (closed || res.writableEnded) return;
      lastWriteAt = Date.now();
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const heartbeatTimer = setInterval(() => {
      if (closed || res.writableEnded) return;
      if (Date.now() - lastWriteAt >= 1400) {
        writeLine({
          type: 'heartbeat',
          analyzed: latestAnalyzed,
          total: latestTotal,
          matches: latestMatches,
        });
      }
    }, 1500);

    try {
      const filters = parseFundamentalScreenerBody(req.body);
      const omitDoneRows = Boolean(req.body?.omitDoneRows);
      let initSent = false;

      writeLine({
        type: 'heartbeat',
        analyzed: filters.startOffset ?? 0,
        total: 0,
        matches: 0,
      });

      const result = await runFundamentalScreener(
        filters,
        (a, t, m, newRows, universeSource) => {
          latestAnalyzed = a;
          latestTotal = t;
          latestMatches = m;
          if (!initSent) {
            initSent = true;
            writeLine({
              type: 'init',
              analyzed: a,
              total: t,
              universeSource: universeSource || 'fallback',
            });
          }
          if (a > 0 || (newRows && newRows.length > 0)) {
            writeLine({
              type: 'progress',
              analyzed: a,
              total: t,
              matches: m,
              newRows: newRows || [],
            });
          }
        },
        abortController.signal
      );

      writeLine({
        type: 'done',
        rows: omitDoneRows ? [] : result.rows,
        analyzed: result.analyzed,
        total: result.total,
        nextOffset: result.nextOffset,
        hasMore: result.hasMore,
        aborted: abortController.signal.aborted,
        universeSource: result.universeSource,
      });
    } catch (err: any) {
      writeLine({ type: 'error', error: err.message || 'Fundamental screener failed' });
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) res.end();
    }
  });

  // API Route: Pre-Market News & Catalyst Screener
  app.post('/api/premarket-news/screener', async (req, res) => {
    try {
      const body = req.body || {};
      const sessionRaw = String(body.sessionFilter || 'before_open');
      const sessionFilter: PreMarketNewsFilters['sessionFilter'] =
        sessionRaw === 'strict_premarket' || sessionRaw === 'all_recent' ? sessionRaw : 'before_open';

      const sortRaw = String(body.sortBy || 'latest_time');
      const sortBy: PreMarketNewsFilters['sortBy'] =
        sortRaw === 'highest_impact' || sortRaw === 'biggest_move' ? sortRaw : 'latest_time';

      const customTickers = Array.isArray(body.customTickers)
        ? body.customTickers.map((t: unknown) => String(t || '').trim().toUpperCase()).filter(Boolean)
        : typeof body.tickers === 'string' && body.tickers.trim()
        ? body.tickers.split(/[\s,;]+/).map((t: string) => t.trim().toUpperCase()).filter(Boolean)
        : undefined;

      const minMoveRaw = body.minAbsMovePct;
      const minAbsMovePct =
        minMoveRaw !== null && minMoveRaw !== undefined && minMoveRaw !== '' && isFinite(Number(minMoveRaw))
          ? Number(minMoveRaw)
          : null;

      const result = await runPreMarketNewsScreener({
        sessionFilter,
        catalystType: body.catalystType || 'ALL',
        sentiment: body.sentiment || 'ALL',
        sector: body.sector || 'ALL',
        keyword: String(body.keyword || ''),
        customTickers,
        minAbsMovePct,
        sortBy,
        lookbackHours: body.lookbackHours ? Number(body.lookbackHours) : 72,
      });
      return res.json(result);
    } catch (err: any) {
      console.error('Error in /api/premarket-news/screener:', err);
      return res.status(500).json({ error: err.message || 'Failed to screen pre-market news' });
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
