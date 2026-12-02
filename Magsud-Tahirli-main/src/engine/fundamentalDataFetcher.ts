import {
  AnnualFinancialPoint,
  EarningsSurprisePoint,
  QuarterlyFinancialPoint,
  RawFundamentalData,
} from '../types/fundamental';

interface CrumbSession {
  cookie: string;
  crumb: string;
  fetchedAt: number;
}

interface FundamentalCacheEntry {
  fetchedAt: number;
  data: RawFundamentalData | null;
}

const CRUMB_TTL_MS = 25 * 60 * 1000;
const FUNDAMENTAL_CACHE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_FUNDAMENTAL_TTL_MS = 5 * 60 * 1000;
const SEC_TICKER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FUNDAMENTAL_CACHE = 15000;

let crumbSession: CrumbSession | null = null;
let inflightCrumb: Promise<CrumbSession | null> | null = null;

const fundamentalCache = new Map<string, FundamentalCacheEntry>();
const inflightFundamentals = new Map<string, Promise<RawFundamentalData | null>>();

let secCikMap: Map<string, string> | null = null;
let secCikFetchedAt = 0;
let inflightSecCikMap: Promise<Map<string, string> | null> | null = null;

function setFundamentalCache(key: string, data: RawFundamentalData | null) {
  if (fundamentalCache.size >= MAX_FUNDAMENTAL_CACHE && !fundamentalCache.has(key)) {
    const oldest = fundamentalCache.keys().next().value;
    if (oldest !== undefined) fundamentalCache.delete(oldest);
  }
  fundamentalCache.set(key, { fetchedAt: Date.now(), data });
}

export function peekFundamentalCache(rawSymbol: string): RawFundamentalData | null | 'miss' {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol) return null;
  for (const key of [`${symbol}:deep`, `${symbol}:fast`]) {
    const cached = fundamentalCache.get(key);
    if (cached) {
      const ttl = cached.data ? FUNDAMENTAL_CACHE_TTL_MS : NEGATIVE_FUNDAMENTAL_TTL_MS;
      if (Date.now() - cached.fetchedAt < ttl) {
        return cached.data;
      }
    }
  }
  return 'miss';
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEC_UA = 'MaqsudTradingAI FundamentalResearch/1.0 (research@maqsudtrading.local)';

function safeNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const raw = typeof v === 'object' && v !== null && 'raw' in (v as any) ? (v as any).raw : v;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function safeStr(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function toPct(ratio: number | null): number | null {
  return ratio === null ? null : ratio * 100;
}

async function getYahooCrumbSession(forceRefresh = false, signal?: AbortSignal): Promise<CrumbSession | null> {
  if (!forceRefresh && crumbSession && Date.now() - crumbSession.fetchedAt < CRUMB_TTL_MS) {
    return crumbSession;
  }
  if (!forceRefresh && inflightCrumb) {
    return inflightCrumb;
  }

  inflightCrumb = (async () => {
    try {
      const timeoutSig = AbortSignal.timeout(6000);
      const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      const cookieRes = await fetch('https://fc.yahoo.com', {
        headers: { 'User-Agent': BROWSER_UA },
        signal: combinedSig,
      });

      const getSetCookie = (cookieRes.headers as any).getSetCookie;
      const rawCookies: string[] =
        typeof getSetCookie === 'function'
          ? getSetCookie.call(cookieRes.headers)
          : [cookieRes.headers.get('set-cookie')].filter((c): c is string => Boolean(c));

      const cookieHeader = rawCookies
        .map((c) => String(c).split(';')[0].trim())
        .filter(Boolean)
        .join('; ');

      if (!cookieHeader) return null;

      const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
        headers: {
          'User-Agent': BROWSER_UA,
          Cookie: cookieHeader,
        },
        signal: combinedSig,
      });
      if (!crumbRes.ok) return null;
      const crumb = (await crumbRes.text()).trim();
      if (!crumb || crumb.includes('<html') || crumb.length > 64) return null;

      crumbSession = { cookie: cookieHeader, crumb, fetchedAt: Date.now() };
      return crumbSession;
    } catch {
      return null;
    } finally {
      inflightCrumb = null;
    }
  })();

  return inflightCrumb;
}

async function fetchYahooQuoteSummary(
  symbol: string,
  signal?: AbortSignal,
  timeoutMs = 7000
): Promise<any | null> {
  const modules = [
    'assetProfile',
    'price',
    'summaryDetail',
    'defaultKeyStatistics',
    'financialData',
    'earningsTrend',
    'earningsHistory',
    'majorHoldersBreakdown',
    'netSharePurchaseActivity',
  ].join(',');

  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return null;
    const session = await getYahooCrumbSession(attempt > 0, signal);
    if (!session) continue;

    try {
      const host = attempt === 0 ? 'query1.finance.yahoo.com' : 'query2.finance.yahoo.com';
      const url = `https://${host}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(session.crumb)}`;
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;

      const res = await fetch(url, {
        headers: {
          'User-Agent': BROWSER_UA,
          Cookie: session.cookie,
          Accept: 'application/json',
        },
        signal: combinedSig,
      });

      if (res.status === 401 || res.status === 403) {
        crumbSession = null;
        continue;
      }
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        if (res.status === 404) return null;
        continue;
      }

      const json = await res.json();
      const result = json?.quoteSummary?.result?.[0];
      if (result) return result;
    } catch {
      // retry next attempt
    }
  }
  return null;
}

const TIMESERIES_TYPES = [
  'annualTotalRevenue',
  'annualGrossProfit',
  'annualOperatingIncome',
  'annualEBIT',
  'annualEBITDA',
  'annualNetIncome',
  'annualDilutedEPS',
  'annualInterestExpense',
  'annualTaxProvision',
  'annualPretaxIncome',
  'annualOperatingCashFlow',
  'annualCapitalExpenditure',
  'annualFreeCashFlow',
  'annualRepurchaseOfCapitalStock',
  'annualTotalDebt',
  'annualCashAndCashEquivalents',
  'annualCashCashEquivalentsAndShortTermInvestments',
  'annualStockholdersEquity',
  'annualInvestedCapital',
  'annualCurrentAssets',
  'annualCurrentLiabilities',
  'annualInventory',
  'annualTotalAssets',
  'annualBasicAverageShares',
  'annualDilutedAverageShares',
  'annualDepreciationAndAmortization',
  'quarterlyTotalRevenue',
  'quarterlyGrossProfit',
  'quarterlyOperatingIncome',
  'quarterlyNetIncome',
  'quarterlyDilutedEPS',
  'quarterlyOperatingCashFlow',
  'quarterlyFreeCashFlow',
  'quarterlyDilutedAverageShares',
];

async function fetchYahooTimeseries(
  symbol: string,
  signal?: AbortSignal,
  timeoutMs = 7000
): Promise<Map<string, { date: string; value: number }[]>> {
  const seriesMap = new Map<string, { date: string; value: number }[]>();
  const period2 = Math.floor(Date.now() / 1000);
  const period1 = period2 - 6 * 365 * 86400;

  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    if (signal?.aborted) return seriesMap;
    try {
      const url = `https://${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=${TIMESERIES_TYPES.join(',')}&period1=${period1}&period2=${period2}`;
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;

      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
        signal: combinedSig,
      });
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      if (!res.ok) continue;

      const json = await res.json();
      const results = json?.timeseries?.result;
      if (!Array.isArray(results)) continue;

      for (const item of results) {
        const key = item?.meta?.type?.[0];
        if (!key || !Array.isArray(item[key])) continue;
        const pts: { date: string; value: number }[] = [];
        for (const p of item[key]) {
          const val = safeNum(p?.reportedValue);
          const date = safeStr(p?.asOfDate);
          if (date && val !== null) {
            pts.push({ date, value: val });
          }
        }
        pts.sort((a, b) => a.date.localeCompare(b.date));
        if (pts.length > 0) {
          seriesMap.set(key, pts);
        }
      }
      return seriesMap;
    } catch {
      // try alternate host
    }
  }
  return seriesMap;
}

async function getSecCikMap(signal?: AbortSignal): Promise<Map<string, string> | null> {
  if (secCikMap && Date.now() - secCikFetchedAt < SEC_TICKER_TTL_MS) {
    return secCikMap;
  }
  if (inflightSecCikMap) return inflightSecCikMap;

  inflightSecCikMap = (async () => {
    try {
      const timeoutSig = AbortSignal.timeout(4000);
      const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      const res = await fetch('https://www.sec.gov/files/company_tickers.json', {
        headers: { 'User-Agent': SEC_UA, Accept: 'application/json' },
        signal: combinedSig,
      });
      if (!res.ok) return null;
      const json = await res.json();
      const map = new Map<string, string>();
      for (const entry of Object.values(json) as any[]) {
        const ticker = safeStr(entry?.ticker)?.toUpperCase();
        const cikNum = safeNum(entry?.cik_str);
        if (ticker && cikNum !== null) {
          map.set(ticker, String(Math.round(cikNum)).padStart(10, '0'));
        }
      }
      secCikMap = map;
      secCikFetchedAt = Date.now();
      return map;
    } catch {
      return null;
    } finally {
      inflightSecCikMap = null;
    }
  })();

  return inflightSecCikMap;
}

interface SecHistoricalSeries {
  revenuesByYear: Map<number, { date: string; value: number }>;
  netIncomeByYear: Map<number, { date: string; value: number }>;
  epsByYear: Map<number, { date: string; value: number }>;
  daByYear: Map<number, { date: string; value: number }>;
}

function extractSecAnnualFact(
  usGaap: Record<string, any>,
  tagNames: string[],
  expectedUnit: 'USD' | 'USD/shares'
): Map<number, { date: string; value: number }> {
  const byYear = new Map<number, { date: string; value: number }>();

  for (const tag of tagNames) {
    const entries = usGaap?.[tag]?.units?.[expectedUnit];
    if (!Array.isArray(entries)) continue;

    for (const item of entries) {
      if (item?.form !== '10-K') continue;
      const end = safeStr(item?.end);
      const start = safeStr(item?.start);
      const val = safeNum(item?.val);
      if (!end || val === null) continue;

      // Require full-year duration (~340-385 days) or explicit annual CY frame
      const frame = safeStr(item?.frame);
      let isAnnual = Boolean(frame && /^CY\d{4}$/.test(frame));
      if (!isAnnual && start) {
        const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
        if (days >= 340 && days <= 385) {
          isAnnual = true;
        }
      }
      if (!isAnnual) continue;

      const year = frame && /^CY(\d{4})$/.test(frame)
        ? Number(frame.slice(2))
        : Number(end.slice(0, 4));
      if (!Number.isFinite(year) || year < 2010) continue;

      const existing = byYear.get(year);
      if (!existing || end >= existing.date) {
        byYear.set(year, { date: end, value: val });
      }
    }
    if (byYear.size >= 5) break;
  }

  return byYear;
}

async function fetchSecHistoricalFacts(
  symbol: string,
  signal?: AbortSignal
): Promise<SecHistoricalSeries | null> {
  try {
    const map = await getSecCikMap(signal);
    const cleanSym = symbol.trim().toUpperCase().replace('-', '.');
    const cik = map?.get(cleanSym) ?? map?.get(symbol.trim().toUpperCase());
    if (!cik) return null;

    const timeoutSig = AbortSignal.timeout(4500);
    const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const res = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, {
      headers: { 'User-Agent': SEC_UA, Accept: 'application/json' },
      signal: combinedSig,
    });
    if (!res.ok) return null;

    const json = await res.json();
    const usGaap = json?.facts?.['us-gaap'];
    if (!usGaap || typeof usGaap !== 'object') return null;

    const revenuesByYear = extractSecAnnualFact(
      usGaap,
      [
        'RevenueFromContractWithCustomerExcludingAssessedTax',
        'Revenues',
        'SalesRevenueNet',
        'RevenueFromContractWithCustomerIncludingAssessedTax',
        'InterestAndDividendIncomeOperating',
      ],
      'USD'
    );
    const netIncomeByYear = extractSecAnnualFact(
      usGaap,
      ['NetIncomeLoss', 'ProfitLoss'],
      'USD'
    );
    const epsByYear = extractSecAnnualFact(
      usGaap,
      ['EarningsPerShareDiluted', 'EarningsPerShareBasic'],
      'USD/shares'
    );
    const daByYear = extractSecAnnualFact(
      usGaap,
      ['DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'Depreciation'],
      'USD'
    );

    if (revenuesByYear.size === 0 && netIncomeByYear.size === 0 && epsByYear.size === 0) {
      return null;
    }

    return { revenuesByYear, netIncomeByYear, epsByYear, daByYear };
  } catch {
    return null;
  }
}

function buildValueLookup(
  seriesMap: Map<string, { date: string; value: number }[]>,
  key: string
): Map<string, number> {
  const m = new Map<string, number>();
  for (const pt of seriesMap.get(key) || []) {
    m.set(pt.date, pt.value);
  }
  return m;
}

function computeCagr(startVal: number | null, endVal: number | null, years: number): number | null {
  if (startVal === null || endVal === null || years <= 0) return null;
  if (startVal <= 0 || endVal <= 0) return null;
  const ratio = endVal / startVal;
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const cagr = (Math.pow(ratio, 1 / years) - 1) * 100;
  return Number.isFinite(cagr) ? cagr : null;
}

function computeRoicPct(params: {
  ebit: number | null;
  taxProvision: number | null;
  pretaxIncome: number | null;
  investedCapital: number | null;
  totalDebt: number | null;
  stockholdersEquity: number | null;
  totalCash: number | null;
}): number | null {
  const { ebit, taxProvision, pretaxIncome, investedCapital, totalDebt, stockholdersEquity, totalCash } = params;
  if (ebit === null) return null;

  let effTax = 0.21;
  if (taxProvision !== null && pretaxIncome !== null && pretaxIncome > 0) {
    effTax = clamp(taxProvision / pretaxIncome, 0, 0.35);
  }
  const nopat = ebit * (1 - effTax);

  let ic = investedCapital;
  if (ic === null && totalDebt !== null && stockholdersEquity !== null) {
    ic = totalDebt + stockholdersEquity - (totalCash ?? 0);
  }
  if (ic === null || ic <= 0) return null;

  const roic = (nopat / ic) * 100;
  return Number.isFinite(roic) ? roic : null;
}

export async function fetchFundamentalData(
  rawSymbol: string,
  options: { includeSecEdgar?: boolean; signal?: AbortSignal; forceRefresh?: boolean } = {}
): Promise<RawFundamentalData | null> {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol) return null;

  const includeSecEdgar = options.includeSecEdgar ?? true;
  const cacheKey = `${symbol}:${includeSecEdgar ? 'deep' : 'fast'}`;

  if (!options.forceRefresh) {
    const cached = fundamentalCache.get(cacheKey);
    if (cached) {
      const ttl = cached.data ? FUNDAMENTAL_CACHE_TTL_MS : NEGATIVE_FUNDAMENTAL_TTL_MS;
      if (Date.now() - cached.fetchedAt < ttl) {
        return cached.data;
      }
    }
    // If deep analysis is already cached, fast mode can reuse it directly
    if (!includeSecEdgar) {
      const deepCached = fundamentalCache.get(`${symbol}:deep`);
      if (deepCached?.data && Date.now() - deepCached.fetchedAt < FUNDAMENTAL_CACHE_TTL_MS) {
        return deepCached.data;
      }
    }
    const inflight = inflightFundamentals.get(cacheKey);
    if (inflight) return inflight;
  }

  const task = (async (): Promise<RawFundamentalData | null> => {
    try {
      const yahooTimeoutMs = includeSecEdgar ? 7000 : 4500;
      const [summary, tsMap, secFacts] = await Promise.all([
        fetchYahooQuoteSummary(symbol, options.signal, yahooTimeoutMs),
        fetchYahooTimeseries(symbol, options.signal, yahooTimeoutMs),
        includeSecEdgar ? fetchSecHistoricalFacts(symbol, options.signal) : Promise.resolve(null),
      ]);

      if (!summary && tsMap.size === 0) {
        setFundamentalCache(cacheKey, null);
        return null;
      }

      const assetProfile = summary?.assetProfile || {};
      const priceObj = summary?.price || {};
      const summaryDetail = summary?.summaryDetail || {};
      const keyStats = summary?.defaultKeyStatistics || {};
      const finData = summary?.financialData || {};
      const earningsTrend = Array.isArray(summary?.earningsTrend?.trend) ? summary.earningsTrend.trend : [];
      const earningsHist = Array.isArray(summary?.earningsHistory?.history) ? summary.earningsHistory.history : [];
      const holders = summary?.majorHoldersBreakdown || {};
      const netShareActivity = summary?.netSharePurchaseActivity || {};

      const sources: string[] = [];
      if (summary) sources.push('Yahoo Finance QuoteSummary');
      if (tsMap.size > 0) sources.push('Yahoo Finance Fundamentals Timeseries');
      if (secFacts) sources.push('SEC EDGAR XBRL (10-K)');

      // Build annual history from Yahoo timeseries first
      const annualDateSet = new Set<string>();
      for (const [k, pts] of tsMap.entries()) {
        if (k.startsWith('annual')) {
          for (const p of pts) annualDateSet.add(p.date);
        }
      }
      const annualDates = Array.from(annualDateSet).sort();

      const annRev = buildValueLookup(tsMap, 'annualTotalRevenue');
      const annGp = buildValueLookup(tsMap, 'annualGrossProfit');
      const annOpInc = buildValueLookup(tsMap, 'annualOperatingIncome');
      const annEbit = buildValueLookup(tsMap, 'annualEBIT');
      const annEbitda = buildValueLookup(tsMap, 'annualEBITDA');
      const annNet = buildValueLookup(tsMap, 'annualNetIncome');
      const annEps = buildValueLookup(tsMap, 'annualDilutedEPS');
      const annInt = buildValueLookup(tsMap, 'annualInterestExpense');
      const annTax = buildValueLookup(tsMap, 'annualTaxProvision');
      const annPretax = buildValueLookup(tsMap, 'annualPretaxIncome');
      const annOcf = buildValueLookup(tsMap, 'annualOperatingCashFlow');
      const annCapex = buildValueLookup(tsMap, 'annualCapitalExpenditure');
      const annFcf = buildValueLookup(tsMap, 'annualFreeCashFlow');
      const annBuyback = buildValueLookup(tsMap, 'annualRepurchaseOfCapitalStock');
      const annDebt = buildValueLookup(tsMap, 'annualTotalDebt');
      const annCash = buildValueLookup(tsMap, 'annualCashAndCashEquivalents');
      const annCashSt = buildValueLookup(tsMap, 'annualCashCashEquivalentsAndShortTermInvestments');
      const annEq = buildValueLookup(tsMap, 'annualStockholdersEquity');
      const annIc = buildValueLookup(tsMap, 'annualInvestedCapital');
      const annCurrAssets = buildValueLookup(tsMap, 'annualCurrentAssets');
      const annCurrLiab = buildValueLookup(tsMap, 'annualCurrentLiabilities');
      const annInv = buildValueLookup(tsMap, 'annualInventory');
      const annAssets = buildValueLookup(tsMap, 'annualTotalAssets');
      const annBasicShares = buildValueLookup(tsMap, 'annualBasicAverageShares');
      const annDilutedShares = buildValueLookup(tsMap, 'annualDilutedAverageShares');
      const annDa = buildValueLookup(tsMap, 'annualDepreciationAndAmortization');

      const annualHistory: AnnualFinancialPoint[] = annualDates.map((date) => {
        const rev = annRev.get(date) ?? null;
        const gp = annGp.get(date) ?? null;
        const opInc = annOpInc.get(date) ?? null;
        const ebit = annEbit.get(date) ?? opInc;
        const ebitda = annEbitda.get(date) ?? null;
        const net = annNet.get(date) ?? null;
        const eps = annEps.get(date) ?? null;
        const ocf = annOcf.get(date) ?? null;
        const capex = annCapex.get(date) ?? null;
        const fcf =
          annFcf.get(date) ??
          (ocf !== null && capex !== null ? ocf - Math.abs(capex) : null);
        const da = annDa.get(date) ?? null;
        const ffo = net !== null && da !== null ? net + Math.abs(da) : null;
        const debt = annDebt.get(date) ?? null;
        const cash = annCashSt.get(date) ?? annCash.get(date) ?? null;
        const assets = annAssets.get(date) ?? null;
        const eq = annEq.get(date) ?? null;
        const ic = annIc.get(date) ?? null;
        const shares = annDilutedShares.get(date) ?? annBasicShares.get(date) ?? null;
        const repurchases = annBuyback.get(date) ?? null;

        const grossMarginPct = rev && rev > 0 && gp !== null ? (gp / rev) * 100 : null;
        const operatingMarginPct = rev && rev > 0 && opInc !== null ? (opInc / rev) * 100 : null;
        const netMarginPct = rev && rev > 0 && net !== null ? (net / rev) * 100 : null;
        const roicPct = computeRoicPct({
          ebit,
          taxProvision: annTax.get(date) ?? null,
          pretaxIncome: annPretax.get(date) ?? null,
          investedCapital: ic,
          totalDebt: debt,
          stockholdersEquity: eq,
          totalCash: cash,
        });

        return {
          period: date,
          fiscalYear: Number(date.slice(0, 4)),
          revenue: rev,
          grossProfit: gp,
          operatingIncome: opInc,
          ebit,
          ebitda,
          netIncome: net,
          eps,
          operatingCashFlow: ocf,
          capex,
          freeCashFlow: fcf,
          depreciationAmortization: da,
          ffo,
          totalDebt: debt,
          totalCash: cash,
          totalAssets: assets,
          stockholdersEquity: eq,
          investedCapital: ic,
          sharesDiluted: shares,
          shareRepurchases: repurchases,
          grossMarginPct,
          operatingMarginPct,
          netMarginPct,
          roicPct,
          source: 'yahoo',
        };
      });

      // Merge earlier SEC EDGAR 10-K years (beyond Yahoo's 4 annual years) for 5Y+ CAGR
      if (secFacts) {
        const existingYears = new Set(annualHistory.map((p) => p.fiscalYear));
        const secYears = new Set<number>([
          ...secFacts.revenuesByYear.keys(),
          ...secFacts.netIncomeByYear.keys(),
          ...secFacts.epsByYear.keys(),
        ]);
        const extraSecPoints: AnnualFinancialPoint[] = [];
        for (const yr of Array.from(secYears).sort((a, b) => a - b)) {
          if (existingYears.has(yr)) continue;
          const revObj = secFacts.revenuesByYear.get(yr);
          const netObj = secFacts.netIncomeByYear.get(yr);
          const epsObj = secFacts.epsByYear.get(yr);
          const daObj = secFacts.daByYear.get(yr);
          const date = revObj?.date || netObj?.date || epsObj?.date || `${yr}-12-31`;
          const rev = revObj?.value ?? null;
          const net = netObj?.value ?? null;
          const da = daObj?.value ?? null;
          extraSecPoints.push({
            period: date,
            fiscalYear: yr,
            revenue: rev,
            grossProfit: null,
            operatingIncome: null,
            ebit: null,
            ebitda: null,
            netIncome: net,
            eps: epsObj?.value ?? null,
            operatingCashFlow: null,
            capex: null,
            freeCashFlow: null,
            depreciationAmortization: da,
            ffo: net !== null && da !== null ? net + Math.abs(da) : null,
            totalDebt: null,
            totalCash: null,
            totalAssets: null,
            stockholdersEquity: null,
            investedCapital: null,
            sharesDiluted: null,
            shareRepurchases: null,
            grossMarginPct: null,
            operatingMarginPct: null,
            netMarginPct: rev && rev > 0 && net !== null ? (net / rev) * 100 : null,
            roicPct: null,
            source: 'sec-edgar',
          });
        }
        // Keep up to the most recent 7 annual years
        annualHistory.unshift(...extraSecPoints);
        annualHistory.sort((a, b) => a.fiscalYear - b.fiscalYear);
        if (annualHistory.length > 7) {
          annualHistory.splice(0, annualHistory.length - 7);
        }
      }

      // Build quarterly history from Yahoo timeseries
      const qDateSet = new Set<string>();
      for (const [k, pts] of tsMap.entries()) {
        if (k.startsWith('quarterly')) {
          for (const p of pts) qDateSet.add(p.date);
        }
      }
      const qDates = Array.from(qDateSet).sort();
      const qRev = buildValueLookup(tsMap, 'quarterlyTotalRevenue');
      const qGp = buildValueLookup(tsMap, 'quarterlyGrossProfit');
      const qOpInc = buildValueLookup(tsMap, 'quarterlyOperatingIncome');
      const qNet = buildValueLookup(tsMap, 'quarterlyNetIncome');
      const qEps = buildValueLookup(tsMap, 'quarterlyDilutedEPS');
      const qOcf = buildValueLookup(tsMap, 'quarterlyOperatingCashFlow');
      const qFcf = buildValueLookup(tsMap, 'quarterlyFreeCashFlow');
      const qShares = buildValueLookup(tsMap, 'quarterlyDilutedAverageShares');

      const quarterlyHistory: QuarterlyFinancialPoint[] = qDates.map((date) => {
        const rev = qRev.get(date) ?? null;
        const gp = qGp.get(date) ?? null;
        const opInc = qOpInc.get(date) ?? null;
        const net = qNet.get(date) ?? null;
        return {
          period: date,
          revenue: rev,
          grossProfit: gp,
          operatingIncome: opInc,
          netIncome: net,
          eps: qEps.get(date) ?? null,
          operatingCashFlow: qOcf.get(date) ?? null,
          freeCashFlow: qFcf.get(date) ?? null,
          sharesDiluted: qShares.get(date) ?? null,
          grossMarginPct: rev && rev > 0 && gp !== null ? (gp / rev) * 100 : null,
          operatingMarginPct: rev && rev > 0 && opInc !== null ? (opInc / rev) * 100 : null,
          netMarginPct: rev && rev > 0 && net !== null ? (net / rev) * 100 : null,
        };
      });

      const yahooAnnuals = annualHistory.filter((p) => p.source === 'yahoo');
      const latestAnnual = yahooAnnuals[yahooAnnuals.length - 1] ?? annualHistory[annualHistory.length - 1] ?? null;
      const prevAnnual = yahooAnnuals.length >= 2 ? yahooAnnuals[yahooAnnuals.length - 2] : null;
      const latestDate = latestAnnual?.period ?? null;

      const price = safeNum(priceObj.regularMarketPrice) ?? safeNum(finData.currentPrice);
      const marketCap = safeNum(priceObj.marketCap) ?? safeNum(summaryDetail.marketCap);
      const enterpriseValue = safeNum(keyStats.enterpriseValue);

      const trailingEps = safeNum(keyStats.trailingEps);
      const forwardEps = safeNum(keyStats.forwardEps);

      const rawTrailingPE = safeNum(summaryDetail.trailingPE);
      const negativeTrailingEarnings =
        (trailingEps !== null && trailingEps <= 0) ||
        (rawTrailingPE !== null && rawTrailingPE <= 0) ||
        (latestAnnual?.netIncome !== null && latestAnnual?.netIncome !== undefined && latestAnnual.netIncome <= 0 && rawTrailingPE === null);
      const trailingPE =
        rawTrailingPE !== null && rawTrailingPE > 0 && (trailingEps === null || trailingEps > 0)
          ? rawTrailingPE
          : null;

      const rawForwardPE = safeNum(summaryDetail.forwardPE) ?? safeNum(keyStats.forwardPE);
      const negativeForwardEarnings =
        (forwardEps !== null && forwardEps <= 0) || (rawForwardPE !== null && rawForwardPE <= 0);
      const forwardPE =
        rawForwardPE !== null && rawForwardPE > 0 && (forwardEps === null || forwardEps > 0)
          ? rawForwardPE
          : null;

      const rawPeg = safeNum(keyStats.pegRatio);
      const pegRatio =
        !negativeForwardEarnings && rawPeg !== null && rawPeg > 0 && rawPeg < 500
          ? rawPeg
          : null;

      const totalRevenue = safeNum(finData.totalRevenue) ?? latestAnnual?.revenue ?? null;
      const priceToSales =
        safeNum(summaryDetail.priceToSalesTrailing12Months) ??
        (marketCap !== null && totalRevenue !== null && totalRevenue > 0 ? marketCap / totalRevenue : null);
      const priceToBook = safeNum(keyStats.priceToBook);

      const ebitda = safeNum(finData.ebitda) ?? latestAnnual?.ebitda ?? null;
      const rawEvToEbitda = safeNum(keyStats.enterpriseToEbitda);
      const evToEbitda =
        ebitda !== null && ebitda > 0
          ? rawEvToEbitda !== null && rawEvToEbitda > 0
            ? rawEvToEbitda
            : enterpriseValue !== null && enterpriseValue > 0
            ? enterpriseValue / ebitda
            : null
          : null;

      const freeCashFlow = safeNum(finData.freeCashflow) ?? latestAnnual?.freeCashFlow ?? null;
      const operatingCashFlow = safeNum(finData.operatingCashflow) ?? latestAnnual?.operatingCashFlow ?? null;
      const evToFcf =
        enterpriseValue !== null && enterpriseValue > 0 && freeCashFlow !== null && freeCashFlow > 0
          ? enterpriseValue / freeCashFlow
          : null;
      const evToRevenue =
        enterpriseValue !== null && enterpriseValue > 0 && totalRevenue !== null && totalRevenue > 0
          ? enterpriseValue / totalRevenue
          : null;

      const dividendYieldPct = toPct(safeNum(summaryDetail.dividendYield));

      // REIT FFO & AFFO proxy
      const latestFfo = latestAnnual?.ffo ?? null;
      const latestCapex = latestAnnual?.capex ?? null;
      const affoProxy =
        latestFfo !== null && latestCapex !== null
          ? latestFfo - Math.abs(latestCapex)
          : latestFfo;
      const sharesOut = safeNum(keyStats.sharesOutstanding) ?? latestAnnual?.sharesDiluted ?? null;
      const ffoPerShare =
        latestFfo !== null && sharesOut !== null && sharesOut > 0 ? latestFfo / sharesOut : null;
      const priceToFfo =
        price !== null && ffoPerShare !== null && ffoPerShare > 0 ? price / ffoPerShare : null;
      const evToFfo =
        enterpriseValue !== null && enterpriseValue > 0 && latestFfo !== null && latestFfo > 0
          ? enterpriseValue / latestFfo
          : null;

      // Profitability
      const sectorStr = safeStr(assetProfile.sector);
      const industryStr = safeStr(assetProfile.industry);
      const isBankOrInsurer =
        /financial/i.test(sectorStr || '') &&
        /bank|credit|insurance|savings|mortgage/i.test(industryStr || '');

      const roePct = toPct(safeNum(finData.returnOnEquity));
      const roaPct = toPct(safeNum(finData.returnOnAssets));
      const roicPct = latestAnnual?.roicPct ?? null;

      const rawGrossMargin = toPct(safeNum(finData.grossMargins));
      // Yahoo sets grossMargins = 0 on banks where gross profit isn't reported
      const grossMarginPct =
        isBankOrInsurer && (rawGrossMargin === 0 || latestAnnual?.grossProfit === null)
          ? null
          : rawGrossMargin ?? latestAnnual?.grossMarginPct ?? null;
      const operatingMarginPct = toPct(safeNum(finData.operatingMargins)) ?? latestAnnual?.operatingMarginPct ?? null;
      const netMarginPct = toPct(safeNum(finData.profitMargins)) ?? latestAnnual?.netMarginPct ?? null;
      const ebitdaMarginPct =
        toPct(safeNum(finData.ebitdaMargins)) ??
        (ebitda !== null && totalRevenue !== null && totalRevenue > 0 ? (ebitda / totalRevenue) * 100 : null);

      // Growth (Trailing & Forward)
      const revYoYFromAnnual =
        latestAnnual?.revenue !== null &&
        prevAnnual?.revenue !== null &&
        prevAnnual?.revenue !== undefined &&
        prevAnnual.revenue > 0 &&
        latestAnnual?.revenue !== undefined
          ? ((latestAnnual.revenue - prevAnnual.revenue) / prevAnnual.revenue) * 100
          : null;
      const revenueGrowthYoYPct = toPct(safeNum(finData.revenueGrowth)) ?? revYoYFromAnnual;

      // 5-year (or longest available multi-year) Revenue CAGR
      const revPts = annualHistory.filter((p) => p.revenue !== null && p.revenue > 0);
      let revenueCagr5yPct: number | null = null;
      let revenueCagrYears: number | null = null;
      if (revPts.length >= 2) {
        const endPt = revPts[revPts.length - 1];
        const targetStartIdx = Math.max(0, revPts.length - 6);
        const startPt = revPts[targetStartIdx];
        const span = endPt.fiscalYear - startPt.fiscalYear;
        if (span >= 2) {
          revenueCagr5yPct = computeCagr(startPt.revenue, endPt.revenue, span);
          revenueCagrYears = span;
        }
      }

      const epsYoYFromAnnual =
        latestAnnual?.eps !== null &&
        prevAnnual?.eps !== null &&
        prevAnnual?.eps !== undefined &&
        prevAnnual.eps > 0 &&
        latestAnnual?.eps !== undefined
          ? ((latestAnnual.eps - prevAnnual.eps) / Math.abs(prevAnnual.eps)) * 100
          : null;
      const epsGrowthYoYPct = toPct(safeNum(finData.earningsGrowth)) ?? epsYoYFromAnnual;

      const epsPts = annualHistory.filter((p) => p.eps !== null && p.eps > 0);
      let epsGrowth5yPct: number | null = null;
      let epsGrowthYears: number | null = null;
      if (epsPts.length >= 2) {
        const endPt = epsPts[epsPts.length - 1];
        const startPt = epsPts[Math.max(0, epsPts.length - 6)];
        const span = endPt.fiscalYear - startPt.fiscalYear;
        if (span >= 2) {
          epsGrowth5yPct = computeCagr(startPt.eps, endPt.eps, span);
          epsGrowthYears = span;
        }
      }

      const nextYearTrend = earningsTrend.find((t: any) => t?.period === '+1y') || earningsTrend.find((t: any) => t?.period === '0y');
      const forwardEpsGrowthPct = toPct(
        safeNum(nextYearTrend?.earningsEstimate?.growth) ?? safeNum(nextYearTrend?.growth)
      );
      const forwardRevenueGrowthPct = toPct(safeNum(nextYearTrend?.revenueEstimate?.growth));

      const fcfGrowthYoYPct =
        latestAnnual?.freeCashFlow !== null &&
        prevAnnual?.freeCashFlow !== null &&
        prevAnnual?.freeCashFlow !== undefined &&
        prevAnnual.freeCashFlow > 0 &&
        latestAnnual?.freeCashFlow !== undefined
          ? ((latestAnnual.freeCashFlow - prevAnnual.freeCashFlow) / Math.abs(prevAnnual.freeCashFlow)) * 100
          : null;

      const earningsSurprises: EarningsSurprisePoint[] = earningsHist
        .map((h: any) => ({
          quarter: safeStr(h?.quarter?.fmt) || 'N/A',
          epsActual: safeNum(h?.epsActual),
          epsEstimate: safeNum(h?.epsEstimate),
          surprisePct: toPct(safeNum(h?.surprisePercent)),
        }))
        .filter((p: EarningsSurprisePoint) => p.quarter !== 'N/A');

      // Financial Health
      const totalDebt = safeNum(finData.totalDebt) ?? latestAnnual?.totalDebt ?? null;
      const totalCash = safeNum(finData.totalCash) ?? latestAnnual?.totalCash ?? null;
      const rawDebtToEqPct = safeNum(finData.debtToEquity);
      const debtToEquityRatio =
        rawDebtToEqPct !== null
          ? rawDebtToEqPct / 100
          : totalDebt !== null && latestAnnual?.stockholdersEquity && latestAnnual.stockholdersEquity > 0
          ? totalDebt / latestAnnual.stockholdersEquity
          : null;

      const debtToEbitda =
        totalDebt !== null && ebitda !== null && ebitda > 0 ? totalDebt / ebitda : null;

      const latestCurrAssets = latestDate ? annCurrAssets.get(latestDate) ?? null : null;
      const latestCurrLiab = latestDate ? annCurrLiab.get(latestDate) ?? null : null;
      const latestInv = latestDate ? annInv.get(latestDate) ?? 0 : 0;

      const currentRatio =
        safeNum(finData.currentRatio) ??
        (latestCurrAssets !== null && latestCurrLiab !== null && latestCurrLiab > 0
          ? latestCurrAssets / latestCurrLiab
          : null);
      const quickRatio =
        safeNum(finData.quickRatio) ??
        (latestCurrAssets !== null && latestCurrLiab !== null && latestCurrLiab > 0
          ? (latestCurrAssets - latestInv) / latestCurrLiab
          : null);

      const latestEbit = latestAnnual?.ebit ?? null;
      const latestInterest = latestDate ? annInt.get(latestDate) ?? null : null;
      const interestCoverage =
        latestEbit !== null && latestInterest !== null && Math.abs(latestInterest) > 0
          ? latestEbit / Math.abs(latestInterest)
          : null;

      const cashToDebtRatio =
        totalCash !== null && totalDebt !== null
          ? totalDebt > 0
            ? totalCash / totalDebt
            : null
          : null;

      const equityToAssetsPct =
        latestAnnual?.stockholdersEquity !== null &&
        latestAnnual?.stockholdersEquity !== undefined &&
        latestAnnual?.totalAssets !== null &&
        latestAnnual?.totalAssets !== undefined &&
        latestAnnual.totalAssets > 0
          ? (latestAnnual.stockholdersEquity / latestAnnual.totalAssets) * 100
          : null;

      // Management & Ownership
      const insiderOwnershipPct = toPct(
        safeNum(keyStats.heldPercentInsiders) ?? safeNum(holders.insidersPercentHeld)
      );
      const institutionalOwnershipPct = toPct(
        safeNum(keyStats.heldPercentInstitutions) ?? safeNum(holders.institutionsPercentHeld)
      );
      const institutionalCount = safeNum(holders.institutionsCount);
      const institutionalChangePct = toPct(safeNum(netShareActivity.netInstBuyingPercent));

      const insiderBuyCount6m = safeNum(netShareActivity.buyInfoCount);
      const insiderSellCount6m = safeNum(netShareActivity.sellInfoCount);
      const insiderNetShares6m = safeNum(netShareActivity.netInfoShares);
      const insiderNetActivityPct = toPct(safeNum(netShareActivity.netPercentInsiderShares));

      let shareDilutionYoYPct: number | null = null;
      if (
        latestAnnual?.sharesDiluted !== null &&
        latestAnnual?.sharesDiluted !== undefined &&
        prevAnnual?.sharesDiluted !== null &&
        prevAnnual?.sharesDiluted !== undefined &&
        prevAnnual.sharesDiluted > 0
      ) {
        shareDilutionYoYPct =
          ((latestAnnual.sharesDiluted - prevAnnual.sharesDiluted) / prevAnnual.sharesDiluted) * 100;
      }

      const netBuybackAmount =
        latestAnnual?.shareRepurchases !== null && latestAnnual?.shareRepurchases !== undefined
          ? Math.abs(latestAnnual.shareRepurchases)
          : null;
      const shareBuybackYieldPct =
        netBuybackAmount !== null &&
        latestAnnual?.shareRepurchases !== null &&
        latestAnnual?.shareRepurchases !== undefined &&
        latestAnnual.shareRepurchases < 0 &&
        marketCap !== null &&
        marketCap > 0
          ? (netBuybackAmount / marketCap) * 100
          : null;

      const latestQuarterlyPeriod =
        safeStr(keyStats.mostRecentQuarter?.fmt) ??
        quarterlyHistory[quarterlyHistory.length - 1]?.period ??
        null;
      const latestAnnualPeriod =
        safeStr(keyStats.lastFiscalYearEnd?.fmt) ??
        latestAnnual?.period ??
        null;

      const result: RawFundamentalData = {
        symbol,
        name:
          safeStr(priceObj.longName) ||
          safeStr(priceObj.shortName) ||
          symbol,
        exchange: safeStr(priceObj.exchangeName),
        currency: safeStr(priceObj.currency) || 'USD',
        price,
        marketCap,
        enterpriseValue,
        sector: sectorStr,
        industry: industryStr,
        country: safeStr(assetProfile.country),
        businessSummary: safeStr(assetProfile.longBusinessSummary),
        employees: safeNum(assetProfile.fullTimeEmployees),

        latestAnnualPeriod,
        latestQuarterlyPeriod,
        fetchedAt: new Date().toISOString(),
        sources,

        trailingPE,
        forwardPE,
        pegRatio,
        priceToSales,
        priceToBook,
        evToEbitda,
        evToFcf,
        evToRevenue,
        dividendYieldPct,
        trailingEps,
        forwardEps,
        negativeTrailingEarnings,
        negativeForwardEarnings,

        ffo: latestFfo,
        ffoPerShare,
        priceToFfo,
        evToFfo,
        affoProxy,

        roePct,
        roaPct,
        roicPct,
        grossMarginPct,
        operatingMarginPct,
        netMarginPct,
        ebitdaMarginPct,

        revenueGrowthYoYPct,
        revenueCagr5yPct,
        revenueCagrYears,
        epsGrowthYoYPct,
        epsGrowth5yPct,
        epsGrowthYears,
        forwardEpsGrowthPct,
        forwardRevenueGrowthPct,
        fcfGrowthYoYPct,
        earningsSurprises,

        debtToEquityRatio,
        debtToEbitda,
        currentRatio,
        quickRatio,
        interestCoverage,
        freeCashFlow,
        operatingCashFlow,
        cashToDebtRatio,
        totalCash,
        totalDebt,
        ebitda,
        totalRevenue,
        equityToAssetsPct,

        insiderOwnershipPct,
        insiderBuyCount6m,
        insiderSellCount6m,
        insiderNetShares6m,
        insiderNetActivityPct,
        institutionalOwnershipPct,
        institutionalCount,
        institutionalChangePct,
        sharesOutstanding: sharesOut,
        shareDilutionYoYPct,
        shareBuybackYieldPct,
        netBuybackAmount,

        annualHistory,
        quarterlyHistory,
      };

      setFundamentalCache(cacheKey, result);
      return result;
    } catch {
      return null;
    } finally {
      inflightFundamentals.delete(cacheKey);
    }
  })();

  inflightFundamentals.set(cacheKey, task);
  return task;
}
