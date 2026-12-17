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
import { MarketType, Timeframe, TradeStyle, ScreenerFilterOptions, DeskSummary, EvaluationResult } from './src/types/market.ts';
import { FundamentalScreenerFilters, FundamentalThesis, FundamentalVerdict } from './src/types/fundamental.ts';
import { analyzeCompanyFundamentals, runFundamentalScreener } from './src/engine/fundamentalScreener.ts';
import { PreMarketNewsFilters } from './src/types/premarketNews.ts';
import { runPreMarketNewsScreener } from './src/engine/preMarketNews.ts';
import {
  buildCompactFundamentalNewsContext,
  isFundamentalNewsQuestion,
  isTechnicalAnalysisQuestion,
} from './src/engine/aiResearchContext.ts';
import {
  formatXplGatewayError,
  shouldRetryXplGatewayRequest,
} from './src/engine/xplGateway.ts';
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

const XPL_CHAT_COMPLETIONS_URL = 'https://api.experientiallabs.ai/v1/chat/completions';
const XPL_DEFAULT_MODELS = ['gemma-4-31b-it'] as const;

function getXplApiKey(): string {
  return process.env.XPL_API_KEY?.trim() || '';
}

function isXplConfigured(): boolean {
  const key = getXplApiKey();
  return key.length >= 12 && !key.includes('MY_XPL_API_KEY');
}

function getXplCandidateModels(): string[] {
  const envModel = process.env.XPL_MODEL?.trim();
  const list = envModel ? [envModel, ...XPL_DEFAULT_MODELS] : [...XPL_DEFAULT_MODELS];
  return Array.from(new Set(list));
}

function sanitizeGatewayErrorText(text: string): string {
  return text.replace(/xpl_[A-Za-z0-9_-]+/g, 'xpl_[REDACTED]').slice(0, 320);
}

const XPL_RETRY_DELAYS_MS = [500, 1500] as const;

async function waitForXplRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw signal.reason || new DOMException('The operation was aborted.', 'AbortError');
  }

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchXplChatCompletion(
  body: Record<string, unknown>,
  apiKey: string,
  signal: AbortSignal
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(XPL_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      body: JSON.stringify(body),
    });

    if (response.ok) return response;

    const responseText = await response.clone().text().catch(() => '');
    let errorMessage = responseText;
    try {
      const parsed = JSON.parse(responseText);
      errorMessage = String(parsed?.error?.message || responseText);
    } catch {
      // Keep the gateway's plain-text error for retry classification.
    }

    if (
      attempt >= XPL_RETRY_DELAYS_MS.length ||
      !shouldRetryXplGatewayRequest(response.status, errorMessage)
    ) {
      return response;
    }

    await waitForXplRetry(XPL_RETRY_DELAYS_MS[attempt], signal);
  }
}

function buildCompactEvaluationContext(ev: EvaluationResult, holdDays?: number): Record<string, unknown> {
  const latestInd = ev.indicators?.[ev.indicators.length - 1];
  return {
    symbol: ev.symbol,
    name: ev.name,
    sector: ev.sector,
    industry: ev.industry,
    dataSource: ev.dataSource,
    holdDays: holdDays ?? null,
    timeframe: ev.timeframe,
    tradeStyle: ev.tradeStyle,
    asOfLabel: ev.asOfLabel ?? null,
    price: ev.price,
    signal: ev.signal,
    score: ev.score,
    rawScore: ev.rawScore,
    confidence: ev.confidence,
    grade: ev.grade,
    setupType: ev.setupType,
    regime: ev.regime,
    detailedRegime: ev.detailedRegime,
    adx: ev.adx,
    htfBias: ev.htfBias,
    htfAligned: ev.htfAligned,
    rsi: Number.isFinite(ev.rsi) ? Number(ev.rsi.toFixed(2)) : ev.rsi,
    atr: ev.atr,
    relVol: ev.relVol,
    vwap: ev.vwap,
    buyerVwap: ev.buyerVwap,
    sellerVwap: ev.sellerVwap,
    buyVolPct: ev.buyVolPct,
    emaMid: ev.emaMid,
    bbSqueeze: ev.bbSqueeze,
    divergence: ev.divergence,
    volatilityRating: ev.volatilityRating ?? ev.regimeAnalysis?.volatilityRating,
    volatilityLabel: ev.volatilityLabel ?? ev.regimeAnalysis?.volatilityLabel,
    entryZone: ev.entryZone,
    takeProfit: ev.takeProfit,
    takeProfit2: ev.takeProfit2,
    tpPct: ev.tpPct,
    tp2Pct: ev.tp2Pct,
    stopLoss: ev.stopLoss,
    slPct: ev.slPct,
    riskReward: ev.riskReward,
    estHigh: ev.estHigh,
    entryConfluence: ev.entryConfluence,
    inFib: ev.inFib,
    inVa: ev.inVa,
    fib: ev.fib ? { high: ev.fib.high, low: ev.fib.low, upswing: ev.fib.upswing, levels: ev.fib.levels } : null,
    vp: ev.vp ? { POC: ev.vp.POC, VAH: ev.vp.VAH, VAL: ev.vp.VAL } : null,
    probabilities: ev.probabilities
      ? {
          buyProbability: ev.probabilities.buyProbability,
          sellProbability: ev.probabilities.sellProbability,
          noTradeProbability: ev.probabilities.noTradeProbability,
          predictedDirection: ev.probabilities.predictedDirection,
          expectedMovePct: ev.probabilities.expectedMovePct,
          projectedPricePct: ev.probabilities.projectedPricePct,
          projectedTargetSource: ev.probabilities.projectedTargetSource,
          potentialMaxMovePct: ev.probabilities.potentialMaxMovePct,
          probabilityOfTargetPct: ev.probabilities.probabilityOfTargetPct,
          predictionMaePct: ev.probabilities.predictionMaePct,
          signalStrength: ev.probabilities.signalStrength,
          supportingEvidence: ev.probabilities.supportingEvidence?.slice(0, 6),
          conflictingEvidence: ev.probabilities.conflictingEvidence?.slice(0, 6),
        }
      : null,
    signalTally: ev.signalTally
      ? {
          bullishCount: ev.signalTally.bullishCount,
          bearishCount: ev.signalTally.bearishCount,
          neutralCount: ev.signalTally.neutralCount,
          winner: ev.signalTally.winner,
          bullishSignals: ev.signalTally.bullishSignals?.slice(0, 8),
          bearishSignals: ev.signalTally.bearishSignals?.slice(0, 8),
        }
      : null,
    framework: ev.framework
      ? {
          bullAlignedCount: ev.framework.bullAlignedCount,
          bearAlignedCount: ev.framework.bearAlignedCount,
          entry: ev.framework.entry?.summary,
          trend: ev.framework.trend?.summary,
          supportResistance: ev.framework.supportResistance?.summary,
          trendReversal: ev.framework.trendReversal?.summary,
        }
      : null,
    marketStructure: ev.marketStructure
      ? {
          swingTrend: ev.marketStructure.swingTrend,
          bos: ev.marketStructure.bos,
          choch: ev.marketStructure.choch,
          liquiditySweep: ev.marketStructure.liquiditySweep,
          falseBreakout: ev.marketStructure.falseBreakout,
          nearestSupport: ev.marketStructure.nearestSupport,
          nearestResistance: ev.marketStructure.nearestResistance,
          inDemandZone: ev.marketStructure.inDemandZone,
          inSupplyZone: ev.marketStructure.inSupplyZone,
          activeChartPattern: ev.marketStructure.activeChartPattern,
        }
      : null,
    mtf: ev.mtf
      ? {
          macroBias: ev.mtf.macroBias,
          agreementScore: ev.mtf.agreementScore,
          conflictDetected: ev.mtf.conflictDetected,
          summary: ev.mtf.summary,
          timeframes: ev.mtf.timeframes?.map((t) => `${t.timeframe}:${t.bias}(${t.trendStrength}%)`),
        }
      : null,
    falseSignalReport: ev.falseSignalReport
      ? {
          passed: ev.falseSignalReport.passed,
          entryQualityScore: ev.falseSignalReport.entryQualityScore,
          entryTimingLabel: ev.falseSignalReport.entryTimingLabel,
          rejectionReasons: ev.falseSignalReport.rejectionReasons?.slice(0, 5),
          cautionFlags: ev.falseSignalReport.cautionFlags?.slice(0, 5),
          netEdgePct: ev.falseSignalReport.netEdgePct,
        }
      : null,
    backtest: ev.backtest
      ? {
          tradesCount: ev.backtest.tradesCount,
          winRate: ev.backtest.winRate,
          profitFactor: ev.backtest.profitFactor,
          avgRR: ev.backtest.avgRR,
          expectancyPct: ev.backtest.expectancyPct,
          sharpeRatio: ev.backtest.sharpeRatio,
          maxDrawdown: ev.backtest.maxDrawdown,
          strategyReturn: ev.backtest.strategyReturn,
          buyHoldReturn: ev.backtest.buyHoldReturn,
        }
      : null,
    mlMetrics: ev.mlMetrics
      ? {
          enabled: ev.mlMetrics.enabled,
          oosAccuracy: ev.mlMetrics.oosAccuracy,
          overfitRisk: ev.mlMetrics.overfitRisk,
          topFeatures: ev.mlMetrics.topFeatures?.slice(0, 5),
        }
      : null,
    latestIndicators: latestInd
      ? {
          macd: latestInd.macd,
          macdSig: latestInd.macdSig,
          macdHist: latestInd.macdHist,
          supertrendBull: latestInd.supertrendBull,
          diPlus: latestInd.diPlus,
          diMinus: latestInd.diMinus,
          stochRsiK: latestInd.stochRsiK,
          bbZ: latestInd.bbZ,
        }
      : null,
    deskSummary: ev.deskSummary,
    reasons: ev.reasons?.slice(0, 14),
    warnings: ev.warnings?.slice(0, 10),
  };
}

function sanitizeClientSignalContext(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const {
    forwardOutcome: _f,
    ActualReturnPct: _ar,
    ActualPeakPct: _ap,
    ActualPeakPrice: _app,
    ActualHit: _ah,
    candles: _candles,
    indicators: _indicators,
    ...rest
  } = obj;
  try {
    const serialized = JSON.stringify(rest);
    if (!serialized || serialized.length > 14000) {
      return {
        symbol: typeof rest.symbol === 'string' ? rest.symbol : typeof rest.Ticker === 'string' ? rest.Ticker : undefined,
        price: rest.price ?? rest.Price,
        signal: rest.signal ?? rest.Signal,
        score: rest.score ?? rest.Score,
        confidence: rest.confidence ?? rest.Confidence,
        grade: rest.grade ?? rest.Grade,
        regime: rest.detailedRegime ?? rest.regime ?? rest.Regime,
        adx: rest.adx ?? rest.ADX,
        rsi: rest.rsi ?? rest.RSI,
        reasons: Array.isArray(rest.reasons) ? rest.reasons.slice(0, 10) : rest.Reasons,
        warnings: Array.isArray(rest.warnings) ? rest.warnings.slice(0, 8) : undefined,
      };
    }
    return rest;
  } catch {
    return null;
  }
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
      res.setHeader('Cache-Control', summary.totalStocks > 500 ? 'public, max-age=300' : 'no-store');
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
              executionPlan: { type: Type.STRING, description: '1-2 sentence entry, projected target price, projected % move, and risk execution plan.' },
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

  // API Route: Experiential AI Chat status, streaming & non-streaming chat
  app.get('/api/ai/status', (_req, res) => {
    return res.json({
      configured: isXplConfigured(),
      model: getXplCandidateModels()[0],
    });
  });

  async function prepareAiChatRequest(req: express.Request): Promise<{
    error?: { status: number; message: string };
    sanitizedMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
    systemPrompt?: string;
    contextObject?: Record<string, unknown> | null;
    contextEvaluation?: EvaluationResult | null;
  }> {
    if (!isXplConfigured()) {
      return {
        error: {
          status: 503,
          message:
            'AI chat is not configured on the server. Add XPL_API_KEY in Settings -> Secrets (or .env.local) and restart.',
        },
      };
    }

    const rawMessages = req.body?.messages;
    if (!Array.isArray(rawMessages) || rawMessages.length === 0 || rawMessages.length > 20) {
      return {
        error: { status: 400, message: 'Provide between 1 and 20 conversation messages.' },
      };
    }

    const sanitizedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let totalChars = 0;
    for (const item of rawMessages) {
      if (!item || typeof item !== 'object') {
        return { error: { status: 400, message: 'Invalid message format.' } };
      }
      const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : null;
      const content = typeof item.content === 'string' ? item.content.trim() : '';
      if (!role || !content) {
        return {
          error: {
            status: 400,
            message: 'Each message must have role "user" or "assistant" and non-empty text.',
          },
        };
      }
      if (content.length > 3500) {
        return {
          error: { status: 400, message: 'Individual messages cannot exceed 3,500 characters.' },
        };
      }
      totalChars += content.length;
      if (totalChars > 18000) {
        return {
          error: {
            status: 400,
            message: 'Conversation history is too long; start a new chat to continue.',
          },
        };
      }
      sanitizedMessages.push({ role, content });
    }

    if (!sanitizedMessages.some((m) => m.role === 'user')) {
      return { error: { status: 400, message: 'At least one user message is required.' } };
    }

    const parsedAsOf = parseAsOfInput(req.body?.asOf ?? req.body?.asOfMs, req.body?.asOfTimezone);
    if (parsedAsOf.error) {
      return { error: { status: 400, message: parsedAsOf.error } };
    }

    const rawSymbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
    let resolvedSymbol = /^[A-Z0-9.-]{1,16}$/.test(rawSymbol) ? rawSymbol : '';
    const rawHoldDays = req.body?.holdDays;
    const holdDays =
      rawHoldDays !== undefined && rawHoldDays !== null && rawHoldDays !== '' && isFinite(Number(rawHoldDays))
        ? Math.max(0, Math.min(365, Math.round(Number(rawHoldDays))))
        : 14;

    let contextObject = sanitizeClientSignalContext(req.body?.signalContext);
    let contextEvaluation: EvaluationResult | null = null;
    const userMessages = sanitizedMessages.filter((message) => message.role === 'user');
    const latestUserText = userMessages[userMessages.length - 1]?.content || '';
    const wantsFundamentalNews = userMessages.some((message) =>
      isFundamentalNewsQuestion(message.content)
    );
    const wantsTechnicalAnalysis = userMessages.some((message) =>
      isTechnicalAnalysisQuestion(message.content)
    );

    // Resolve only symbols explicitly attached or mentioned in the latest user message.
    if (!resolvedSymbol && typeof contextObject?.symbol === 'string') {
      const attachedSymbol = contextObject.symbol.trim().toUpperCase();
      if (/^[A-Z0-9.-]{1,16}$/.test(attachedSymbol) && findUniverseItem(attachedSymbol)) {
        resolvedSymbol = attachedSymbol;
      }
    }
    if (!resolvedSymbol && !contextObject) {
      const excludedTickerWords = new Set([
        'AI', 'CEO', 'CFO', 'CPI', 'EPS', 'ETF', 'FDA', 'FCF', 'GDP', 'IPO', 'PE', 'SEC', 'US',
      ]);
      const candidates = userMessages
        .slice()
        .reverse()
        .flatMap(({ content }) => [
          ...Array.from(content.matchAll(/\$([A-Za-z][A-Za-z0-9.-]{0,14})\b/g), (m) => m[1]),
          ...Array.from(content.matchAll(/\b[A-Z][A-Z0-9.-]{1,5}\b/g), (m) => m[0]).filter(
            (candidate) => !excludedTickerWords.has(candidate)
          ),
        ]);
      for (const candidate of candidates) {
        const cleanCandidate = candidate.toUpperCase();
        if (findUniverseItem(cleanCandidate)) {
          resolvedSymbol = cleanCandidate;
          break;
        }
      }
    }

    if (
      resolvedSymbol &&
      (!contextObject || req.body?.refreshContext === true || wantsTechnicalAnalysis)
    ) {
      try {
        contextEvaluation = await evaluateAssetCached(
          resolvedSymbol,
          'stocks',
          holdDays,
          undefined,
          undefined,
          parsedAsOf.asOfMs,
          parsedAsOf.asOfTimezone
        );
        if (contextEvaluation) {
          contextObject = buildCompactEvaluationContext(contextEvaluation, holdDays);
        }
      } catch {
        // Non-fatal: continue chatting normally even if telemetry lookup fails
      }
    }

    let fundamentalNewsText = '';
    if (resolvedSymbol && wantsFundamentalNews) {
      const [fundamentalsResult, newsResult] = await Promise.allSettled([
        analyzeCompanyFundamentals(resolvedSymbol, { includePeers: false, includeSec: true }),
        runPreMarketNewsScreener({
          sessionFilter: 'all_recent',
          catalystType: 'ALL',
          sentiment: 'ALL',
          sector: 'ALL',
          keyword: '',
          customTickers: [resolvedSymbol],
          minAbsMovePct: null,
          sortBy: 'latest_time',
          lookbackHours: 168,
        }),
      ]);
      const fundamentals =
        fundamentalsResult.status === 'fulfilled' ? fundamentalsResult.value : null;
      const newsItems = newsResult.status === 'fulfilled' ? newsResult.value.items : [];
      fundamentalNewsText = buildCompactFundamentalNewsContext(
        resolvedSymbol,
        fundamentals,
        newsItems
      );
    }

    // Keep attached context crisp & compact so the model answers fast without token bloat
    let compactTelemetryText = '';
    if (contextObject) {
      const compactPayload = {
        symbol: contextObject.symbol,
        name: contextObject.name,
        dataSource: contextObject.dataSource || 'Maqsud Trading AI technical-analysis engine',
        holdDays: contextObject.holdDays,
        timeframe: contextObject.timeframe,
        tradeStyle: contextObject.tradeStyle,
        asOfLabel: contextObject.asOfLabel,
        price: contextObject.price,
        signal: contextObject.signal,
        score: contextObject.score,
        confidence: contextObject.confidence,
        grade: contextObject.grade,
        regime: contextObject.detailedRegime || contextObject.regime,
        adx: contextObject.adx,
        rsi: contextObject.rsi,
        relVol: contextObject.relVol,
        htfBias: contextObject.htfBias,
        entryZone: contextObject.entryZone,
        takeProfit: contextObject.takeProfit,
        stopLoss: contextObject.stopLoss,
        riskReward: contextObject.riskReward,
        probabilities: contextObject.probabilities,
        marketStructure: contextObject.marketStructure,
        backtest: contextObject.backtest,
        reasons: Array.isArray(contextObject.reasons) ? contextObject.reasons.slice(0, 8) : undefined,
        warnings: Array.isArray(contextObject.warnings) ? contextObject.warnings.slice(0, 5) : undefined,
      };
      compactTelemetryText = JSON.stringify(compactPayload);
    }

    const asOfBlock = buildAsOfPromptBlock(parsedAsOf.asOfMs, parsedAsOf.asOfTimezone);
    const systemPromptParts = [
      asOfBlock ? asOfBlock.trim() : '',
      'You are Maqsud AI, a helpful, intelligent, general-purpose AI assistant (like ChatGPT).',
      'You can answer ANY question on ANY topic—coding, math, science, writing, history, business, everyday questions, or stocks and trading.',
      'Guidelines:',
      '1. Answer every user question directly, thoroughly, and naturally—never refuse general non-trading topics and never claim you only handle trading.',
      '2. Do not ask the user to fill out a ticker box or specify a holding period. If a company-specific fundamental or current-news question has no identifiable company/ticker or attached source context, ask which company they mean.',
      '3. When live Signal Telemetry JSON is attached below, ground any claims about that stock in those exact numbers without inventing prices or stats.',
      '4. Use the attached Maqsud Trading AI technical-analysis telemetry as the source of truth for technical indicators, prices, signals, levels, and setups. Do not substitute outside estimates or invent technical readings.',
      '5. For company news and fundamental data, use the attached public-source Yahoo Finance and SEC EDGAR results. Separate reported facts from interpretation and never invent results or current events.',
      '6. When recent news is attached, cite the headline publisher, publication time, and source URL. Treat sentiment labels as automated hints, not verified conclusions. Say clearly when no recent headlines or fundamentals are available.',
      '7. Match the length and formatting to the question: crisp and conversational for quick questions, clear Markdown headings/bullets/code blocks for deeper explanations.',
      compactTelemetryText ? `\nAttached Signal Telemetry:\n${compactTelemetryText}` : '',
      fundamentalNewsText ? `\nAttached Fundamental Analysis and Recent News:\n${fundamentalNewsText}` : '',
    ].filter(Boolean);

    return {
      sanitizedMessages,
      systemPrompt: systemPromptParts.join('\n'),
      contextObject,
      contextEvaluation,
    };
  }

  app.post('/api/ai/explain/stream', async (req, res) => {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let lastWriteAt = Date.now();
    const writeChunk = (obj: unknown) => {
      if (!res.writableEnded) {
        lastWriteAt = Date.now();
        res.write(`${JSON.stringify(obj)}\n`);
      }
    };

    const prepared = await prepareAiChatRequest(req);
    if (prepared.error || !prepared.sanitizedMessages || !prepared.systemPrompt) {
      res.status(prepared.error?.status || 400);
      writeChunk({ type: 'error', error: prepared.error?.message || 'Invalid AI chat request.' });
      return res.end();
    }

    const requestAbort = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      requestAbort.abort();
    }, 150_000);
    const onClientClose = () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    };
    res.on('close', onClientClose);

    // Immediately inform client & keep reverse proxies alive while upstream reasons
    writeChunk({ type: 'thinking' });
    const heartbeatTimer = setInterval(() => {
      if (!res.writableEnded && Date.now() - lastWriteAt >= 1600) {
        writeChunk({ type: 'thinking' });
      }
    }, 1800);

    try {
      const apiKey = getXplApiKey();
      const models = getXplCandidateModels();
      let lastErrMsg = 'Upstream AI gateway request failed.';

      for (const model of models) {
        const upstreamRes = await fetchXplChatCompletion(
          {
            model,
            stream: true,
            messages: [
              { role: 'system', content: prepared.systemPrompt },
              ...prepared.sanitizedMessages,
            ],
            max_tokens: 8192,
            temperature: 0.5,
          },
          apiKey,
          requestAbort.signal
        );

        if (!upstreamRes.ok || !upstreamRes.body) {
          const rawText = await upstreamRes.text().catch(() => '');
          let parsed: any = null;
          try {
            parsed = JSON.parse(rawText);
          } catch {
            parsed = null;
          }
          const upstreamMsg = parsed?.error?.message || rawText || `Gateway error (${upstreamRes.status})`;
          lastErrMsg = sanitizeGatewayErrorText(formatXplGatewayError(String(upstreamMsg)));
          const retryable =
            upstreamRes.status === 402 ||
            upstreamRes.status === 404 ||
            shouldRetryXplGatewayRequest(upstreamRes.status, String(upstreamMsg));
          if (!retryable) break;
          continue;
        }

        writeChunk({
          type: 'meta',
          model,
          contextLoaded: Boolean(prepared.contextObject),
          evaluation: req.body?.includeEvaluation ? prepared.contextEvaluation : undefined,
        });

        const reader = upstreamRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullContent = '';
        let resolvedModel = model;

        const processSseLine = (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed || !trimmed.startsWith('data:')) return;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') return;
          let parsedChunk: any = null;
          try {
            parsedChunk = JSON.parse(payload);
          } catch {
            return;
          }
          if (parsedChunk?.model) {
            resolvedModel = String(parsedChunk.model);
          }
          const choice = parsedChunk?.choices?.[0];
          const delta = choice?.delta;
          const textPiece =
            typeof delta?.content === 'string' && delta.content.length > 0
              ? delta.content
              : typeof choice?.message?.content === 'string' && choice.message.content.length > 0
              ? choice.message.content
              : '';
          if (textPiece) {
            fullContent += textPiece;
            writeChunk({ type: 'delta', content: textPiece });
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            processSseLine(line);
          }
        }

        if (buffer.trim()) {
          processSseLine(buffer);
        }

        // Fallback non-streaming retry if SSE completed with empty text
        if (!fullContent.trim()) {
          const fallbackRes = await fetchXplChatCompletion(
            {
              model,
              messages: [
                { role: 'system', content: prepared.systemPrompt },
                ...prepared.sanitizedMessages,
              ],
              max_tokens: 8192,
              temperature: 0.5,
            },
            apiKey,
            requestAbort.signal
          );
          if (fallbackRes.ok) {
            const fallbackJson: any = await fallbackRes.json().catch(() => null);
            const fallbackReply = String(fallbackJson?.choices?.[0]?.message?.content || '').trim();
            if (fallbackReply) {
              fullContent = fallbackReply;
              writeChunk({ type: 'delta', content: fallbackReply });
            }
          } else {
            const fallbackText = await fallbackRes.text().catch(() => '');
            let fallbackMessage = fallbackText;
            try {
              const parsedError = JSON.parse(fallbackText);
              fallbackMessage = String(parsedError?.error?.message || fallbackText);
            } catch {
              // Keep a plain-text gateway error.
            }
            if (fallbackMessage) {
              lastErrMsg = sanitizeGatewayErrorText(
                formatXplGatewayError(fallbackMessage)
              );
            }
          }
        }

        if (fullContent.trim()) {
          writeChunk({ type: 'done', model: resolvedModel, content: fullContent.trim() });
          return res.end();
        }
        lastErrMsg = 'AI model did not return text for that prompt. Please try again.';
      }

      writeChunk({ type: 'error', error: lastErrMsg });
      return res.end();
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        if (timedOut) {
          writeChunk({
            type: 'error',
            error: 'AI response timed out. Please try again.',
          });
        }
        return res.end();
      }
      writeChunk({ type: 'error', error: 'Failed to reach AI chat service.' });
      return res.end();
    } finally {
      clearInterval(heartbeatTimer);
      clearTimeout(timeoutId);
      res.off('close', onClientClose);
    }
  });

  app.post('/api/ai/explain', async (req, res) => {
    const prepared = await prepareAiChatRequest(req);
    if (prepared.error || !prepared.sanitizedMessages || !prepared.systemPrompt) {
      return res.status(prepared.error?.status || 400).json({
        error: prepared.error?.message || 'Invalid AI chat request.',
      });
    }

    const requestAbort = new AbortController();
    const timeoutId = setTimeout(() => requestAbort.abort(), 150_000);
    const onClientClose = () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    };
    res.on('close', onClientClose);

    try {
      const apiKey = getXplApiKey();
      const models = getXplCandidateModels();
      let lastStatus = 502;
      let lastErrMsg = 'Upstream AI gateway request failed.';

      for (let i = 0; i < models.length; i++) {
        const model = models[i];
        const upstreamRes = await fetchXplChatCompletion(
          {
            model,
            messages: [
              { role: 'system', content: prepared.systemPrompt },
              ...prepared.sanitizedMessages,
            ],
            max_tokens: 8192,
            temperature: 0.5,
          },
          apiKey,
          requestAbort.signal
        );

        const rawText = await upstreamRes.text();
        let parsed: any = null;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = null;
        }

        if (upstreamRes.ok) {
          const reply = String(parsed?.choices?.[0]?.message?.content || '').trim();
          if (reply) {
            return res.json({
              reply,
              model: String(parsed?.model || model),
              contextLoaded: Boolean(prepared.contextObject),
              evaluation: req.body?.includeEvaluation ? prepared.contextEvaluation : undefined,
            });
          }
          lastStatus = 502;
          lastErrMsg = 'AI model did not return text for that prompt. Please try again.';
        } else {
          lastStatus = upstreamRes.status === 401 || upstreamRes.status === 403 ? 502 : upstreamRes.status;
          const upstreamMsg = parsed?.error?.message || rawText || `Gateway error (${upstreamRes.status})`;
          lastErrMsg = sanitizeGatewayErrorText(formatXplGatewayError(String(upstreamMsg)));
          const retryable =
            upstreamRes.status === 402 ||
            upstreamRes.status === 404 ||
            shouldRetryXplGatewayRequest(upstreamRes.status, String(upstreamMsg));
          if (!retryable) {
            break;
          }
        }
      }

      return res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({
        error: lastErrMsg,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return res.status(504).json({ error: 'AI response timed out. Please try again.' });
      }
      return res.status(502).json({ error: 'Failed to reach AI chat service.' });
    } finally {
      clearTimeout(timeoutId);
      res.off('close', onClientClose);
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
    // Pre-warm the whole US stock market directory and SPY/^VIX benchmarks in the background
    void loadWholeUSStockUniverse().catch(() => {});
    void fetchMarketBenchmarkData({ timeoutMs: 3200 }).catch(() => {});
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 0;
}

startServer();
