import {
  FundamentalHistoryPoint,
  RawFundamentalPayload,
} from '../types/fundamental';
import { US_MARKET_DIRECTORY, findUniverseItem } from './universe';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEC_USER_AGENT = 'MaqsudTradingAI/1.0 (research@maqsudtrading.local)';

const CACHE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 3 * 60 * 1000;
const CRUMB_TTL_MS = 25 * 60 * 1000;
const MAX_CACHE_ENTRIES = 6000;

const rawCache = new Map<string, { timestamp: number; payload: RawFundamentalPayload }>();
const secFactsCache = new Map<string, { timestamp: number; facts: SecExtractedFacts | null }>();
const negativeCache = new Map<string, number>();
const inflightMap = new Map<string, Promise<RawFundamentalPayload | null>>();
let secNextAllowedAt = 0;
let secQueueTail: Promise<void> = Promise.resolve();

function runWithSecRateLimit<T>(task: () => Promise<T>): Promise<T> {
  const queued = secQueueTail.then(async () => {
    const waitMs = secNextAllowedAt - Date.now();
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    secNextAllowedAt = Date.now() + 125; // <= 8 req/sec, well under SEC EDGAR's 10 req/sec policy
    return task();
  });
  secQueueTail = queued.then(() => undefined, () => undefined);
  return queued;
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, limit = MAX_CACHE_ENTRIES): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

let yahooCookie: string | null = null;
let yahooCrumb: string | null = null;
let yahooCrumbFetchedAt = 0;
let crumbInflight: Promise<{ cookie: string; crumb: string } | null> | null = null;

let secTickerMapPromise: Promise<Map<string, { cik: string; title: string }>> | null = null;
let secTickerMapTimestamp = 0;

export function formatEtSecondsNow(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date());
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hh = map.hour === '24' ? '00' : map.hour || '00';
    return `${map.year}-${map.month}-${map.day} ${hh}:${map.minute}:${map.second} ET`;
  } catch {
    return new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}

export function numOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const candidate = typeof val === 'object' && val !== null && 'raw' in (val as any)
    ? (val as any).raw
    : val;
  if (typeof candidate !== 'number' && typeof candidate !== 'string') return null;
  if (candidate === '') return null;
  const n = Number(candidate);
  return Number.isFinite(n) ? n : null;
}

function pctFromRatio(val: unknown): number | null {
  const n = numOrNull(val);
  if (n === null) return null;
  return Number((n * 100).toFixed(2));
}

function formatDateYmd(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'object' && val !== null && 'fmt' in (val as any) && typeof (val as any).fmt === 'string') {
    return (val as any).fmt;
  }
  const raw = numOrNull(val);
  if (raw !== null && raw > 1_000_000_000) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    return val.slice(0, 10);
  }
  return null;
}

function sanitizeYahooCrumb(usedCrumb?: string | null): void {
  if (usedCrumb && yahooCrumb && usedCrumb !== yahooCrumb) {
    return;
  }
  yahooCookie = null;
  yahooCrumb = null;
  yahooCrumbFetchedAt = 0;
}

async function getYahooCrumbAndCookie(forceRefresh = false): Promise<{ cookie: string; crumb: string } | null> {
  if (!forceRefresh && yahooCookie && yahooCrumb && Date.now() - yahooCrumbFetchedAt < CRUMB_TTL_MS) {
    return { cookie: yahooCookie, crumb: yahooCrumb };
  }
  if (crumbInflight && !forceRefresh) return crumbInflight;

  crumbInflight = (async () => {
    try {
      // Step 1: Acquire session cookie from fc.yahoo.com
      const cookieRes = await fetch('https://fc.yahoo.com', {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        redirect: 'manual',
        signal: AbortSignal.timeout(4500),
      });
      const getSetCookie = (cookieRes.headers as any).getSetCookie?.() as string[] | undefined;
      const rawCookieHeader =
        Array.isArray(getSetCookie) && getSetCookie.length > 0
          ? getSetCookie.map((c) => c.split(';')[0]).join('; ')
          : cookieRes.headers.get('set-cookie')?.split(',').map((c) => c.split(';')[0].trim()).join('; ') || '';

      if (!rawCookieHeader) return null;

      // Step 2: Request crumb
      for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
        try {
          const crumbRes = await fetch(`https://${host}/v1/test/getcrumb`, {
            headers: {
              'User-Agent': USER_AGENT,
              Cookie: rawCookieHeader,
              Accept: 'text/plain',
            },
            signal: AbortSignal.timeout(4000),
          });
          if (!crumbRes.ok) continue;
          const crumbText = (await crumbRes.text()).trim();
          if (crumbText && !crumbText.includes('{') && !crumbText.includes('<')) {
            yahooCookie = rawCookieHeader;
            yahooCrumb = crumbText;
            yahooCrumbFetchedAt = Date.now();
            return { cookie: yahooCookie, crumb: yahooCrumb };
          }
        } catch {
          // try next host
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      crumbInflight = null;
    }
  })();

  return crumbInflight;
}

export async function warmYahooCrumb(): Promise<void> {
  await getYahooCrumbAndCookie(false).catch(() => null);
}

const QUOTE_SUMMARY_MODULES = [
  'assetProfile',
  'summaryProfile',
  'price',
  'summaryDetail',
  'defaultKeyStatistics',
  'financialData',
  'incomeStatementHistory',
  'incomeStatementHistoryQuarterly',
  'balanceSheetHistory',
  'balanceSheetHistoryQuarterly',
  'cashflowStatementHistory',
  'cashflowStatementHistoryQuarterly',
  'earningsTrend',
  'earningsHistory',
  'majorHoldersBreakdown',
  'insiderTransactions',
  'recommendationTrend',
].join(',');

async function fetchYahooQuoteSummary(
  symbol: string
): Promise<{ result: any | null; definiteNotFound: boolean }> {
  let sawDefinite404 = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const auth = await getYahooCrumbAndCookie(attempt > 0);
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
    const host = hosts[attempt % hosts.length];
    const crumbPart = auth ? `&crumb=${encodeURIComponent(auth.crumb)}` : '';
    const url = `https://${host}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${QUOTE_SUMMARY_MODULES}&formatted=false${crumbPart}`;

    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      };
      if (auth?.cookie) {
        headers.Cookie = auth.cookie;
      }
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(6500),
      });
      if (res.status === 401 || res.status === 403) {
        sanitizeYahooCrumb(auth?.crumb);
        continue;
      }
      if (!res.ok) {
        if (res.status === 404) {
          sawDefinite404 = true;
          return { result: null, definiteNotFound: true };
        }
        continue;
      }
      const json = await res.json();
      const result = json?.quoteSummary?.result?.[0];
      if (result) return { result, definiteNotFound: false };
      if (json?.quoteSummary?.error?.code === 'Not Found') {
        sawDefinite404 = true;
        return { result: null, definiteNotFound: true };
      }
    } catch {
      // retry once with fresh crumb
    }
  }
  return { result: null, definiteNotFound: sawDefinite404 };
}

async function fetchYahooPeerSymbols(symbol: string): Promise<string[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v6/finance/recommendationsbysymbol/${encodeURIComponent(symbol)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const recs = json?.finance?.result?.[0]?.recommendedSymbols;
    if (!Array.isArray(recs)) return [];
    return recs
      .map((r: any) => String(r?.symbol || '').trim().toUpperCase())
      .filter((s: string) => s.length > 0 && s !== symbol && !s.includes('='));
  } catch {
    return [];
  }
}

async function fetchYahooLatestChartPrice(symbol: string): Promise<number | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const meta = json?.chart?.result?.[0]?.meta;
    return numOrNull(meta?.regularMarketPrice) ?? numOrNull(meta?.chartPreviousClose);
  } catch {
    return null;
  }
}

/* ----------------------------- SEC EDGAR Enrichment ----------------------------- */

async function loadSecTickerMap(): Promise<Map<string, { cik: string; title: string }>> {
  if (secTickerMapPromise && Date.now() - secTickerMapTimestamp < 6 * 3600 * 1000) {
    return secTickerMapPromise;
  }
  secTickerMapTimestamp = Date.now();
  secTickerMapPromise = (async () => {
    const map = new Map<string, { cik: string; title: string }>();
    try {
      const res = await fetch('https://www.sec.gov/files/company_tickers.json', {
        headers: { 'User-Agent': SEC_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return map;
      const json = await res.json();
      for (const entry of Object.values(json || {}) as any[]) {
        const ticker = String(entry?.ticker || '').trim().toUpperCase();
        const cikNum = entry?.cik_str;
        const title = String(entry?.title || '').trim();
        if (ticker && cikNum !== undefined && cikNum !== null) {
          map.set(ticker, {
            cik: String(cikNum).padStart(10, '0'),
            title,
          });
        }
      }
    } catch {
      // non-fatal
    }
    return map;
  })();
  return secTickerMapPromise;
}

interface SecExtractedFacts {
  entityName: string | null;
  latestFilingEnd: string | null;
  annualRevenueSeries: Array<{ fy: number; end: string; val: number }>;
  annualNetIncomeSeries: Array<{ fy: number; end: string; val: number }>;
  annualEpsSeries: Array<{ fy: number; end: string; val: number }>;
  annualOcfSeries: Array<{ fy: number; end: string; val: number }>;
  annualCapexSeries: Array<{ fy: number; end: string; val: number }>;
  latestEquity: number | null;
  latestDebt: number | null;
  latestCash: number | null;
  latestCurrentAssets: number | null;
  latestCurrentLiabilities: number | null;
  latestOperatingIncome: number | null;
  latestInterestExpense: number | null;
  latestShares: number | null;
  priorYearShares: number | null;
}

function extractSecAnnualSeries(usGaap: any, tags: string[]): Array<{ fy: number; end: string; val: number }> {
  const byFy = new Map<number, { fy: number; end: string; val: number; filed: string }>();
  for (const tag of tags) {
    const unitsObj = usGaap?.[tag]?.units;
    if (!unitsObj) continue;
    const rows = unitsObj.USD || unitsObj['USD/shares'] || unitsObj.shares || [];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (row?.form !== '10-K' && row?.form !== '20-F') continue;
      if (row?.fp && row.fp !== 'FY') continue;
      const val = numOrNull(row?.val);
      const end = typeof row?.end === 'string' ? row.end : null;
      const fy = numOrNull(row?.fy);
      const filed = typeof row?.filed === 'string' ? row.filed : '';
      // Ensure full-year duration when start/end provided (> 300 days)
      if (row?.start && row?.end) {
        const days = (Date.parse(row.end) - Date.parse(row.start)) / 86400000;
        if (Number.isFinite(days) && days < 300) continue;
      }
      if (val === null || !end || fy === null) continue;
      const endYear = Number(end.slice(0, 4)) || fy;
      const existing = byFy.get(endYear);
      if (!existing || filed > existing.filed) {
        byFy.set(endYear, { fy: endYear, end, val, filed });
      }
    }
    if (byFy.size >= 3) break;
  }
  return Array.from(byFy.values())
    .sort((a, b) => a.end.localeCompare(b.end))
    .map(({ fy, end, val }) => ({ fy, end, val }));
}

function extractSecLatestInstant(usGaap: any, tags: string[]): { val: number | null; priorVal: number | null; end: string | null } {
  for (const tag of tags) {
    const unitsObj = usGaap?.[tag]?.units;
    if (!unitsObj) continue;
    const rows = unitsObj.USD || unitsObj.shares || [];
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const valid = rows
      .filter((r: any) => (r?.form === '10-K' || r?.form === '10-Q' || r?.form === '20-F') && numOrNull(r?.val) !== null && typeof r?.end === 'string')
      .sort((a: any, b: any) => String(b.end).localeCompare(String(a.end)));
    if (valid.length === 0) continue;
    const latest = valid[0];
    const latestEndMs = Date.parse(latest.end);
    const prior = valid.find((r: any) => {
      const diffDays = (latestEndMs - Date.parse(r.end)) / 86400000;
      return diffDays >= 270 && diffDays <= 460;
    });
    return {
      val: numOrNull(latest.val),
      priorVal: prior ? numOrNull(prior.val) : null,
      end: String(latest.end),
    };
  }
  return { val: null, priorVal: null, end: null };
}

async function fetchSecCompanyFacts(symbol: string): Promise<SecExtractedFacts | null> {
  const upperSym = symbol.toUpperCase();
  const cached = secFactsCache.get(upperSym);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.facts;
  }
  try {
    const tickerMap = await loadSecTickerMap();
    const match = tickerMap.get(upperSym);
    if (!match) {
      setBoundedMap(secFactsCache, upperSym, { timestamp: Date.now(), facts: null });
      return null;
    }

    const facts = await runWithSecRateLimit(async (): Promise<SecExtractedFacts | null> => {
      const url = `https://data.sec.gov/api/xbrl/companyfacts/CIK${match.cik}.json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': SEC_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return null;
      const json = await res.json();
      const usGaap = json?.facts?.['us-gaap'] || json?.facts?.['ifrs-full'];
      if (!usGaap) return null;

      const annualRevenueSeries = extractSecAnnualSeries(usGaap, [
        'RevenueFromContractWithCustomerExcludingAssessedTax',
        'Revenues',
        'SalesRevenueNet',
        'RevenueFromContractWithCustomerIncludingAssessedTax',
        'InterestAndDividendIncomeOperating',
      ]);
      const annualNetIncomeSeries = extractSecAnnualSeries(usGaap, ['NetIncomeLoss', 'ProfitLoss']);
      const annualEpsSeries = extractSecAnnualSeries(usGaap, ['EarningsPerShareDiluted', 'EarningsPerShareBasic']);
      const annualOcfSeries = extractSecAnnualSeries(usGaap, [
        'NetCashProvidedByUsedInOperatingActivities',
        'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
      ]);
      const annualCapexSeries = extractSecAnnualSeries(usGaap, [
        'PaymentsToAcquirePropertyPlantAndEquipment',
        'CapitalExpendituresIncurredButNotYetPaid',
      ]);

      const eq = extractSecLatestInstant(usGaap, ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest']);
      const debt = extractSecLatestInstant(usGaap, ['LongTermDebtAndCapitalLeaseObligations', 'LongTermDebtNoncurrent', 'DebtCurrent']);
      const cash = extractSecLatestInstant(usGaap, ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsAndShortTermInvestments']);
      const curAssets = extractSecLatestInstant(usGaap, ['AssetsCurrent']);
      const curLiab = extractSecLatestInstant(usGaap, ['LiabilitiesCurrent']);
      const opInc = extractSecAnnualSeries(usGaap, ['OperatingIncomeLoss']);
      const intExp = extractSecAnnualSeries(usGaap, ['InterestExpense', 'InterestExpenseDebt']);
      const shares = extractSecLatestInstant(json?.facts?.dei || usGaap, ['EntityCommonStockSharesOutstanding', 'CommonStockSharesOutstanding']);

      const latestFilingEnd =
        [eq.end, annualRevenueSeries[annualRevenueSeries.length - 1]?.end]
          .filter(Boolean)
          .sort()
          .pop() || null;

      return {
        entityName: typeof json?.entityName === 'string' ? json.entityName : match.title || null,
        latestFilingEnd,
        annualRevenueSeries,
        annualNetIncomeSeries,
        annualEpsSeries,
        annualOcfSeries,
        annualCapexSeries,
        latestEquity: eq.val,
        latestDebt: debt.val,
        latestCash: cash.val,
        latestCurrentAssets: curAssets.val,
        latestCurrentLiabilities: curLiab.val,
        latestOperatingIncome: opInc[opInc.length - 1]?.val ?? null,
        latestInterestExpense: intExp[intExp.length - 1]?.val ?? null,
        latestShares: shares.val,
        priorYearShares: shares.priorVal,
      };
    });

    if (facts !== null) {
      setBoundedMap(secFactsCache, upperSym, { timestamp: Date.now(), facts });
    }
    return facts;
  } catch {
    return null;
  }
}

/* ----------------------------- Normalization & Ratios ----------------------------- */

function computeCagrPct(series: Array<number | null>, minSpanYears = 2): number | null {
  const valid = series.filter((v): v is number => v !== null && v > 0);
  if (valid.length < minSpanYears + 1) return null;
  const first = valid[0];
  const last = valid[valid.length - 1];
  const years = valid.length - 1;
  if (first <= 0 || last <= 0 || years < 1) return null;
  const cagr = (Math.pow(last / first, 1 / years) - 1) * 100;
  return Number.isFinite(cagr) ? Number(cagr.toFixed(2)) : null;
}

function buildYahooHistory(
  incomes: any[],
  cashflows: any[],
  fiscalType: 'QUARTERLY' | 'ANNUAL'
): FundamentalHistoryPoint[] {
  const cfByDate = new Map<string, any>();
  for (const cf of cashflows) {
    const d = formatDateYmd(cf?.endDate);
    if (d) cfByDate.set(d, cf);
  }

  const points: FundamentalHistoryPoint[] = [];
  const sorted = [...incomes].sort((a, b) => {
    const da = formatDateYmd(a?.endDate) || '';
    const db = formatDateYmd(b?.endDate) || '';
    return da.localeCompare(db);
  });

  for (const inc of sorted) {
    const endDate = formatDateYmd(inc?.endDate);
    if (!endDate) continue;
    const rawRev = numOrNull(inc?.totalRevenue);
    const rev = rawRev !== null && rawRev !== 0 ? rawRev : null;
    const rawGp = numOrNull(inc?.grossProfit);
    const gp = rev !== null ? rawGp : null;
    const rawOp = numOrNull(inc?.operatingIncome);
    const op = rev !== null ? rawOp : null;
    const rawNi = numOrNull(inc?.netIncome) ?? numOrNull(inc?.netIncomeApplicableToCommonShares);
    const ni = rev !== null || (rawNi !== null && rawNi !== 0) ? rawNi : null;
    const eps = numOrNull(inc?.dilutedEPS) ?? numOrNull(inc?.basicEPS);

    const cf = cfByDate.get(endDate);
    const ocf = numOrNull(cf?.totalCashFromOperatingActivities);
    const rawCapex = numOrNull(cf?.capitalExpenditures);
    const fcf =
      ocf !== null && rawCapex !== null && (ocf !== 0 || rawCapex !== 0)
        ? ocf - Math.abs(rawCapex)
        : null;

    // Skip completely empty Yahoo stub rows
    if (rev === null && ni === null && eps === null && fcf === null) continue;

    const year = endDate.slice(0, 4);
    const month = Number(endDate.slice(5, 7)) || 1;
    const q = Math.min(4, Math.max(1, Math.ceil(month / 3)));

    points.push({
      period: fiscalType === 'ANNUAL' ? `FY ${year}` : `${year} Q${q}`,
      endDate,
      fiscalType,
      revenue: rev,
      netIncome: ni,
      eps,
      grossMarginPct: rev && rev > 0 && gp !== null && gp !== 0 ? Number(((gp / rev) * 100).toFixed(2)) : null,
      operatingMarginPct: rev && rev > 0 && op !== null && op !== 0 ? Number(((op / rev) * 100).toFixed(2)) : null,
      netMarginPct: rev && rev > 0 && ni !== null ? Number(((ni / rev) * 100).toFixed(2)) : null,
      freeCashFlow: fcf,
    });
  }

  return points;
}

function buildSecAnnualHistory(sec: SecExtractedFacts): FundamentalHistoryPoint[] {
  const map = new Map<string, FundamentalHistoryPoint>();
  const ensure = (end: string, fy: number) => {
    let item = map.get(end);
    if (!item) {
      item = {
        period: `FY ${fy}`,
        endDate: end,
        fiscalType: 'ANNUAL',
        revenue: null,
        netIncome: null,
        eps: null,
        grossMarginPct: null,
        operatingMarginPct: null,
        netMarginPct: null,
        freeCashFlow: null,
      };
      map.set(end, item);
    }
    return item;
  };

  for (const r of sec.annualRevenueSeries.slice(-6)) {
    ensure(r.end, r.fy).revenue = r.val;
  }
  for (const r of sec.annualNetIncomeSeries.slice(-6)) {
    ensure(r.end, r.fy).netIncome = r.val;
  }
  for (const r of sec.annualEpsSeries.slice(-6)) {
    ensure(r.end, r.fy).eps = r.val;
  }
  const capexByFy = new Map<number, number>(sec.annualCapexSeries.map((c) => [c.fy, Math.abs(c.val)]));
  for (const r of sec.annualOcfSeries.slice(-6)) {
    const capex = capexByFy.get(r.fy) ?? 0;
    ensure(r.end, r.fy).freeCashFlow = r.val - capex;
  }

  const out = Array.from(map.values()).sort((a, b) => a.endDate.localeCompare(b.endDate));
  for (const p of out) {
    if (p.revenue && p.revenue > 0 && p.netIncome !== null) {
      p.netMarginPct = Number(((p.netIncome / p.revenue) * 100).toFixed(2));
    }
  }
  return out;
}

function defaultPeersForIndustry(symbol: string, sector: string | null, industry: string | null): string[] {
  const s = (sector || '').toLowerCase();
  const ind = (industry || '').toLowerCase();
  let pool = US_MARKET_DIRECTORY.filter((item) => {
    if (item.Symbol === symbol) return false;
    if (industry && item.Industry.toLowerCase() === ind) return true;
    return false;
  });
  if (pool.length < 3 && sector) {
    pool = US_MARKET_DIRECTORY.filter((item) => item.Symbol !== symbol && item.Sector.toLowerCase() === s);
  }
  return pool.slice(0, 5).map((p) => p.Symbol);
}

/**
 * Fetches comprehensive real fundamental data for a symbol from Yahoo Finance + SEC EDGAR.
 * Strictly avoids fabricating metrics: unavailable values stay null.
 */
export async function fetchRawFundamentalPayload(
  rawSymbol: string,
  options: { includeSec?: boolean; includePeers?: boolean } = {}
): Promise<RawFundamentalPayload | null> {
  const symbol = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
  if (!symbol || symbol.length > 7) {
    return null;
  }

  const secRequested = options.includeSec !== false;
  const cacheKey = `${symbol}:${secRequested ? 'sec' : 'nosec'}`;
  const negAt = negativeCache.get(symbol);
  if (negAt && Date.now() - negAt < NEGATIVE_TTL_MS) {
    return null;
  }
  const secCached = rawCache.get(`${symbol}:sec`);
  if (secCached && Date.now() - secCached.timestamp < CACHE_TTL_MS) {
    return secCached.payload;
  }
  const cached = rawCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.payload;
  }

  const inflight = inflightMap.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<RawFundamentalPayload | null> => {
    const [qsWrap, sec, recPeers] = await Promise.all([
      fetchYahooQuoteSummary(symbol),
      secRequested ? fetchSecCompanyFacts(symbol) : Promise.resolve(null),
      options.includePeers !== false ? fetchYahooPeerSymbols(symbol) : Promise.resolve([]),
    ]);
    const qs = qsWrap.result;

    if (!qs && !sec) {
      if (qsWrap.definiteNotFound && secRequested) {
        setBoundedMap(negativeCache, symbol, Date.now());
      }
      return null;
    }

    const profile = qs?.assetProfile || qs?.summaryProfile || {};
    const priceMod = qs?.price || {};
    const detail = qs?.summaryDetail || {};
    const stats = qs?.defaultKeyStatistics || {};
    const fin = qs?.financialData || {};
    const incAnnual = qs?.incomeStatementHistory?.incomeStatementHistory || [];
    const incQ = qs?.incomeStatementHistoryQuarterly?.incomeStatementHistory || [];
    const bsAnnual = qs?.balanceSheetHistory?.balanceSheetStatements || [];
    const bsQ = qs?.balanceSheetHistoryQuarterly?.balanceSheetStatements || [];
    const cfAnnual = qs?.cashflowStatementHistory?.cashflowStatements || [];
    const cfQ = qs?.cashflowStatementHistoryQuarterly?.cashflowStatements || [];
    const eTrend = qs?.earningsTrend?.trend || [];
    const eHist = qs?.earningsHistory?.history || [];
    const holders = qs?.majorHoldersBreakdown || {};
    const insiders = qs?.insiderTransactions?.transactions || [];

    const universeMeta = findUniverseItem(symbol);
    const companyName =
      priceMod?.longName ||
      priceMod?.shortName ||
      sec?.entityName ||
      universeMeta?.Name ||
      symbol;

    const sector =
      (typeof profile?.sector === 'string' && profile.sector) ||
      universeMeta?.Sector ||
      null;
    const industry =
      (typeof profile?.industry === 'string' && profile.industry) ||
      universeMeta?.Industry ||
      null;
    const country = typeof profile?.country === 'string' ? profile.country : 'United States';
    const exchange = typeof priceMod?.exchangeName === 'string' ? priceMod.exchangeName : null;
    const website = typeof profile?.website === 'string' ? profile.website : null;
    const currency = typeof priceMod?.currency === 'string' ? priceMod.currency : 'USD';

    let price =
      numOrNull(fin?.currentPrice) ??
      numOrNull(priceMod?.regularMarketPrice) ??
      numOrNull(detail?.previousClose);
    if (price === null) {
      price = await fetchYahooLatestChartPrice(symbol);
    }

    const sharesOutstanding =
      numOrNull(stats?.sharesOutstanding) ??
      sec?.latestShares ??
      null;
    const marketCap =
      numOrNull(priceMod?.marketCap) ??
      numOrNull(detail?.marketCap) ??
      (price !== null && sharesOutstanding !== null ? price * sharesOutstanding : null);

    const enterpriseValue = numOrNull(stats?.enterpriseValue);

    // Build quarterly & annual history from Yahoo first, then merge SEC if needed
    const yahooAnnual = buildYahooHistory(incAnnual, cfAnnual, 'ANNUAL');
    const yahooQuarterly = buildYahooHistory(incQ, cfQ, 'QUARTERLY');
    const secAnnual = sec ? buildSecAnnualHistory(sec) : [];

    const annualHistory = yahooAnnual.length >= secAnnual.length ? yahooAnnual : secAnnual;
    const quarterlyHistory = yahooQuarterly;

    // Income / cash flow TTM figures
    const revenueTTM =
      numOrNull(fin?.totalRevenue) ??
      (quarterlyHistory.length >= 4
        ? quarterlyHistory.slice(-4).every((q) => q.revenue !== null)
          ? quarterlyHistory.slice(-4).reduce((s, q) => s + (q.revenue || 0), 0)
          : null
        : annualHistory[annualHistory.length - 1]?.revenue ?? null);

    const netIncomeTTM =
      numOrNull(stats?.netIncomeToCommon) ??
      (quarterlyHistory.length >= 4 && quarterlyHistory.slice(-4).every((q) => q.netIncome !== null)
        ? quarterlyHistory.slice(-4).reduce((s, q) => s + (q.netIncome || 0), 0)
        : annualHistory[annualHistory.length - 1]?.netIncome ?? null);

    const ebitdaTTM = numOrNull(fin?.ebitda);
    const operatingCashFlowTTM = numOrNull(fin?.operatingCashflow);
    let freeCashFlowTTM = numOrNull(fin?.freeCashflow);
    if (freeCashFlowTTM === null && quarterlyHistory.length >= 4) {
      const last4 = quarterlyHistory.slice(-4);
      if (last4.every((q) => q.freeCashFlow !== null)) {
        freeCashFlowTTM = last4.reduce((s, q) => s + (q.freeCashFlow || 0), 0);
      }
    }
    if (freeCashFlowTTM === null && annualHistory.length > 0) {
      freeCashFlowTTM = annualHistory[annualHistory.length - 1].freeCashFlow;
    }

    const totalCash = numOrNull(fin?.totalCash) ?? sec?.latestCash ?? null;
    const totalDebt = numOrNull(fin?.totalDebt) ?? sec?.latestDebt ?? null;
    const netCash = totalCash !== null && totalDebt !== null ? totalCash - totalDebt : null;

    // Profitability ratios (defined early so EBIT can be reliably derived when legacy statement stubs return 0)
    const roePct = pctFromRatio(fin?.returnOnEquity);
    const roaPct = pctFromRatio(fin?.returnOnAssets);
    const grossMarginPct =
      pctFromRatio(fin?.grossMargins) ??
      annualHistory[annualHistory.length - 1]?.grossMarginPct ??
      null;
    const operatingMarginPct =
      pctFromRatio(fin?.operatingMargins) ??
      annualHistory[annualHistory.length - 1]?.operatingMarginPct ??
      null;
    const netMarginPct =
      pctFromRatio(fin?.profitMargins) ??
      annualHistory[annualHistory.length - 1]?.netMarginPct ??
      null;
    const ebitdaMarginPct = pctFromRatio(fin?.ebitdaMargins);

    // Balance sheet latest (fall back cleanly to SEC equity or MarketCap / P/B)
    const latestBs = bsQ[0] || bsAnnual[0] || {};
    const rawBsEq = numOrNull(latestBs?.totalStockholderEquity);
    const pbQuick = numOrNull(stats?.priceToBook);
    const derivedEqFromPb =
      marketCap !== null && pbQuick !== null && pbQuick > 0
        ? marketCap / pbQuick
        : null;
    const totalEquity =
      (rawBsEq !== null && rawBsEq !== 0 ? rawBsEq : null) ??
      sec?.latestEquity ??
      derivedEqFromPb ??
      null;

    // Debt-to-Equity ratio (Yahoo financialData.debtToEquity is expressed in % e.g. 145.2 meaning 1.45x; normalize to ratio)
    const rawYahooDe = numOrNull(fin?.debtToEquity);
    let debtToEquity: number | null = rawYahooDe !== null ? Number((rawYahooDe / 100).toFixed(2)) : null;
    if (debtToEquity === null && totalDebt !== null && totalEquity !== null && totalEquity > 0) {
      debtToEquity = Number((totalDebt / totalEquity).toFixed(2));
    }

    const debtToEbitda =
      totalDebt !== null && ebitdaTTM !== null && ebitdaTTM > 0
        ? Number((totalDebt / ebitdaTTM).toFixed(2))
        : null;

    // Liquidity ratios
    const currentRatio =
      numOrNull(fin?.currentRatio) ??
      (sec?.latestCurrentAssets !== null &&
      sec?.latestCurrentAssets !== undefined &&
      sec?.latestCurrentLiabilities !== null &&
      sec?.latestCurrentLiabilities !== undefined &&
      sec.latestCurrentLiabilities > 0
        ? Number((sec.latestCurrentAssets / sec.latestCurrentLiabilities).toFixed(2))
        : null);

    let quickRatio = numOrNull(fin?.quickRatio);
    if (quickRatio === null && latestBs) {
      const curA = numOrNull(latestBs?.totalCurrentAssets);
      const inv = numOrNull(latestBs?.inventory) ?? 0;
      const curL = numOrNull(latestBs?.totalCurrentLiabilities);
      if (curA !== null && curA > 0 && curL !== null && curL > 0) {
        quickRatio = Number(((curA - inv) / curL).toFixed(2));
      }
    }

    // Operating Income / EBIT (ignore Yahoo 0-stubs when operatingMarginPct + revenueTTM prove positive/negative EBIT)
    const latestInc = incAnnual[0] || incQ[0] || {};
    const rawYahooOp = numOrNull(latestInc?.operatingIncome) ?? numOrNull(latestInc?.ebit);
    const derivedOpFromMargin =
      revenueTTM !== null && revenueTTM > 0 && operatingMarginPct !== null
        ? revenueTTM * (operatingMarginPct / 100)
        : null;
    const opIncomeLatest =
      (rawYahooOp !== null && rawYahooOp !== 0 ? rawYahooOp : null) ??
      (sec?.latestOperatingIncome !== null && sec?.latestOperatingIncome !== undefined && sec.latestOperatingIncome !== 0
        ? sec.latestOperatingIncome
        : null) ??
      derivedOpFromMargin;

    // Interest Coverage = Operating Income / abs(Interest Expense) (only when valid non-zero interest expense exists)
    const rawYahooInt = numOrNull(latestInc?.interestExpense);
    const intExpLatest =
      (rawYahooInt !== null && rawYahooInt !== 0 ? rawYahooInt : null) ??
      (sec?.latestInterestExpense !== null && sec?.latestInterestExpense !== undefined && sec.latestInterestExpense !== 0
        ? sec.latestInterestExpense
        : null);
    let interestCoverage: number | null = null;
    if (opIncomeLatest !== null && intExpLatest !== null && Math.abs(intExpLatest) > 0) {
      interestCoverage = Number((opIncomeLatest / Math.abs(intExpLatest)).toFixed(2));
    }

    // ROIC calculation: NOPAT / Invested Capital
    // Invested Capital = Total Debt + Total Equity - Cash
    let roicPct: number | null = null;
    const incForTax = incAnnual[0] || {};
    const ebt = numOrNull(incForTax?.incomeBeforeTax);
    const taxExp = numOrNull(incForTax?.incomeTaxExpense);
    const taxRate =
      ebt !== null && ebt > 0 && taxExp !== null && taxExp >= 0
        ? Math.min(0.35, Math.max(0.05, taxExp / ebt))
        : 0.21;
    const bsForIc = bsAnnual[0] || bsQ[0] || {};
    const bsDebt =
      totalDebt ??
      ((numOrNull(bsForIc?.shortLongTermDebt) ?? 0) + (numOrNull(bsForIc?.longTermDebt) ?? 0));
    const bsEq =
      (numOrNull(bsForIc?.totalStockholderEquity) && numOrNull(bsForIc?.totalStockholderEquity) !== 0
        ? numOrNull(bsForIc?.totalStockholderEquity)
        : null) ?? totalEquity;
    const bsCash =
      (numOrNull(bsForIc?.cash) && numOrNull(bsForIc?.cash) !== 0 ? numOrNull(bsForIc?.cash) : null) ??
      totalCash ??
      0;

    if (opIncomeLatest !== null && bsEq !== null) {
      const investedCapital = bsDebt + bsEq - bsCash;
      if (investedCapital > 0) {
        const nopat = opIncomeLatest * (1 - taxRate);
        roicPct = Number(((nopat / investedCapital) * 100).toFixed(2));
      }
    }

    const fcfMarginPct =
      freeCashFlowTTM !== null && revenueTTM !== null && revenueTTM > 0
        ? Number(((freeCashFlowTTM / revenueTTM) * 100).toFixed(2))
        : null;

    // Growth Metrics
    let revenueGrowthYoYPct = pctFromRatio(fin?.revenueGrowth);
    if (revenueGrowthYoYPct === null && annualHistory.length >= 2) {
      const curr = annualHistory[annualHistory.length - 1].revenue;
      const prev = annualHistory[annualHistory.length - 2].revenue;
      if (curr !== null && prev !== null && prev > 0) {
        revenueGrowthYoYPct = Number((((curr - prev) / prev) * 100).toFixed(2));
      }
    }

    const revSourceForCagr = secAnnual.length >= annualHistory.length ? secAnnual : annualHistory;
    const revenueCagr5YPct = computeCagrPct(revSourceForCagr.map((h) => h.revenue));

    let epsGrowthYoYPct = pctFromRatio(fin?.earningsGrowth) ?? pctFromRatio(stats?.earningsQuarterlyGrowth);
    if (epsGrowthYoYPct === null && annualHistory.length >= 2) {
      const currEps = annualHistory[annualHistory.length - 1].eps ?? annualHistory[annualHistory.length - 1].netIncome;
      const prevEps = annualHistory[annualHistory.length - 2].eps ?? annualHistory[annualHistory.length - 2].netIncome;
      if (currEps !== null && prevEps !== null && Math.abs(prevEps) > 0) {
        epsGrowthYoYPct = Number((((currEps - prevEps) / Math.abs(prevEps)) * 100).toFixed(2));
      }
    }

    const epsCagr5YPct = computeCagrPct(
      revSourceForCagr.map((h) => h.eps ?? h.netIncome)
    );

    // Forward EPS Growth from earningsTrend (0y / +1y)
    let forwardEpsGrowthPct: number | null = null;
    if (Array.isArray(eTrend) && eTrend.length > 0) {
      const nextYr = eTrend.find((t: any) => t?.period === '+1y') || eTrend.find((t: any) => t?.period === '0y');
      forwardEpsGrowthPct = pctFromRatio(nextYr?.growth);
    }
    const trailingEps = numOrNull(stats?.trailingEps);
    const forwardEps = numOrNull(stats?.forwardEps);
    if (forwardEpsGrowthPct === null && trailingEps !== null && trailingEps > 0 && forwardEps !== null) {
      forwardEpsGrowthPct = Number((((forwardEps - trailingEps) / trailingEps) * 100).toFixed(2));
    }

    let fcfGrowthYoYPct: number | null = null;
    if (annualHistory.length >= 2) {
      const currFcf = annualHistory[annualHistory.length - 1].freeCashFlow;
      const prevFcf = annualHistory[annualHistory.length - 2].freeCashFlow;
      if (currFcf !== null && prevFcf !== null && Math.abs(prevFcf) > 0) {
        fcfGrowthYoYPct = Number((((currFcf - prevFcf) / Math.abs(prevFcf)) * 100).toFixed(2));
      }
    }

    // Earnings Surprise History
    let earningsSurpriseAvgPct: number | null = null;
    let earningsBeatCount: number | null = null;
    let earningsTotalQuarters: number | null = null;
    if (Array.isArray(eHist) && eHist.length > 0) {
      const surprises = eHist
        .map((h: any) => pctFromRatio(h?.surprisePercent))
        .filter((v): v is number => v !== null);
      if (surprises.length > 0) {
        earningsTotalQuarters = surprises.length;
        earningsBeatCount = surprises.filter((s) => s > 0).length;
        earningsSurpriseAvgPct = Number(
          (surprises.reduce((a, b) => a + b, 0) / surprises.length).toFixed(2)
        );
      }
    }

    // Valuation (handle negative earnings cleanly so we NEVER produce fake positive low P/E!)
    const rawPe = numOrNull(detail?.trailingPE);
    const peRatio =
      trailingEps !== null && trailingEps <= 0
        ? null
        : rawPe !== null && rawPe > 0
        ? Number(rawPe.toFixed(2))
        : price !== null && trailingEps !== null && trailingEps > 0
        ? Number((price / trailingEps).toFixed(2))
        : null;

    const rawFwdPe = numOrNull(detail?.forwardPE) ?? numOrNull(stats?.forwardPE);
    const forwardPe =
      forwardEps !== null && forwardEps <= 0
        ? null
        : rawFwdPe !== null && rawFwdPe > 0
        ? Number(rawFwdPe.toFixed(2))
        : price !== null && forwardEps !== null && forwardEps > 0
        ? Number((price / forwardEps).toFixed(2))
        : null;

    let pegRatio = numOrNull(stats?.pegRatio);
    if (pegRatio === null && peRatio !== null && peRatio > 0) {
      const growthBase =
        forwardEpsGrowthPct !== null && forwardEpsGrowthPct > 1
          ? forwardEpsGrowthPct
          : epsGrowthYoYPct !== null && epsGrowthYoYPct > 1
          ? epsGrowthYoYPct
          : null;
      if (growthBase !== null) {
        pegRatio = Number((peRatio / growthBase).toFixed(2));
      }
    } else if (pegRatio !== null && pegRatio <= 0) {
      pegRatio = null;
    }

    const priceToSales =
      numOrNull(detail?.priceToSalesTrailing12Months) ??
      (marketCap !== null && revenueTTM !== null && revenueTTM > 0
        ? Number((marketCap / revenueTTM).toFixed(2))
        : null);

    const priceToBook =
      numOrNull(stats?.priceToBook) ??
      (marketCap !== null && totalEquity !== null && totalEquity > 0
        ? Number((marketCap / totalEquity).toFixed(2))
        : null);

    const evToEbitda =
      numOrNull(stats?.enterpriseToEbitda) ??
      (enterpriseValue !== null && ebitdaTTM !== null && ebitdaTTM > 0
        ? Number((enterpriseValue / ebitdaTTM).toFixed(2))
        : null);

    const evToFcf =
      enterpriseValue !== null && freeCashFlowTTM !== null && freeCashFlowTTM > 0
        ? Number((enterpriseValue / freeCashFlowTTM).toFixed(2))
        : marketCap !== null && freeCashFlowTTM !== null && freeCashFlowTTM > 0 && netCash !== null
        ? Number(((marketCap - netCash) / freeCashFlowTTM).toFixed(2))
        : null;

    const dividendYieldPct =
      pctFromRatio(detail?.dividendYield) ?? pctFromRatio(detail?.trailingAnnualDividendYield);

    // Ownership, Insiders & Dilution
    const insiderOwnershipPct = pctFromRatio(holders?.insidersPercentHeld) ?? pctFromRatio(stats?.heldPercentInsiders);
    const institutionalOwnershipPct = pctFromRatio(holders?.institutionsPercentHeld) ?? pctFromRatio(stats?.heldPercentInstitutions);

    let netInsiderShares6M: number | null = null;
    let insiderBuyTxCount6M: number | null = null;
    let insiderSellTxCount6M: number | null = null;
    if (Array.isArray(insiders) && insiders.length > 0) {
      const cutoffSec = Math.floor(Date.now() / 1000) - 180 * 86400;
      let net = 0;
      let buys = 0;
      let sells = 0;
      let seen = 0;
      for (const tx of insiders) {
        const dt = numOrNull(tx?.startDate);
        if (dt !== null && dt < cutoffSec) continue;
        const sh = numOrNull(tx?.shares);
        const text = String(tx?.transactionText || '').toLowerCase();
        if (sh === null || sh === 0) continue;
        if (text.includes('purchase') || text.includes('buy') || text.includes('acquisition')) {
          net += Math.abs(sh);
          buys++;
          seen++;
        } else if (text.includes('sale') || text.includes('sell') || text.includes('disposition')) {
          net -= Math.abs(sh);
          sells++;
          seen++;
        }
      }
      if (seen > 0) {
        netInsiderShares6M = net;
        insiderBuyTxCount6M = buys;
        insiderSellTxCount6M = sells;
      }
    }

    // Share count dilution YoY (%)
    const impliedPriorShares =
      sec?.priorYearShares ??
      numOrNull(stats?.impliedSharesOutstanding) ??
      null;
    let shareDilutionYoYPct: number | null = null;
    if (sec?.latestShares && sec?.priorYearShares && sec.priorYearShares > 0) {
      shareDilutionYoYPct = Number(
        (((sec.latestShares - sec.priorYearShares) / sec.priorYearShares) * 100).toFixed(2)
      );
    } else if (cfAnnual.length > 0 && marketCap !== null && marketCap > 0) {
      const repurchase = numOrNull(cfAnnual[0]?.repurchaseOfStock);
      const issuance = numOrNull(cfAnnual[0]?.issuanceOfStock);
      if (repurchase !== null || issuance !== null) {
        // repurchaseOfStock in Yahoo is negative cash outflow; net equity flow > 0 implies dilution
        const netIssueCash = (issuance ?? 0) + (repurchase ?? 0);
        shareDilutionYoYPct = Number(((netIssueCash / marketCap) * 100).toFixed(2));
      }
    }

    const latestYahooPeriod =
      formatDateYmd(incQ[0]?.endDate) ||
      formatDateYmd(bsQ[0]?.endDate) ||
      formatDateYmd(incAnnual[0]?.endDate) ||
      null;
    const latestReportingPeriod =
      latestYahooPeriod && sec?.latestFilingEnd
        ? latestYahooPeriod >= sec.latestFilingEnd
          ? latestYahooPeriod
          : sec.latestFilingEnd
        : latestYahooPeriod || sec?.latestFilingEnd || null;

    const sourceNotes: string[] = [];
    if (qs) sourceNotes.push('Yahoo Finance quoteSummary fundamentals');
    if (sec) sourceNotes.push('SEC EDGAR XBRL companyfacts');

    const peerSymbols =
      recPeers.length > 0
        ? recPeers.slice(0, 4)
        : defaultPeersForIndustry(symbol, sector, industry).slice(0, 4);

    const payload: RawFundamentalPayload = {
      symbol,
      companyName,
      exchange,
      sector,
      industry,
      country,
      website,
      currency,
      price,
      marketCap,
      enterpriseValue,
      sharesOutstanding,
      priorSharesOutstanding: impliedPriorShares,
      latestReportingPeriod,
      fetchedAt: formatEtSecondsNow(),
      dataSource: qs && sec ? 'yahoo-sec-blended' : qs ? 'yahoo-finance' : 'sec-edgar',
      sourceNotes,

      roePct,
      roaPct,
      roicPct,
      grossMarginPct,
      operatingMarginPct,
      netMarginPct,
      ebitdaMarginPct,

      revenueGrowthYoYPct,
      revenueCagr5YPct,
      epsGrowthYoYPct,
      epsCagr5YPct,
      forwardEpsGrowthPct,
      fcfGrowthYoYPct,
      earningsSurpriseAvgPct,
      earningsBeatCount,
      earningsTotalQuarters,

      debtToEquity,
      debtToEbitda,
      currentRatio,
      quickRatio,
      interestCoverage,
      freeCashFlowTTM,
      fcfMarginPct,
      totalCash,
      totalDebt,
      netCash,
      operatingCashFlowTTM,
      netIncomeTTM,
      ebitdaTTM,

      trailingEps,
      forwardEps,
      peRatio,
      forwardPe,
      pegRatio,
      priceToSales,
      priceToBook,
      evToEbitda,
      evToFcf,
      dividendYieldPct,

      insiderOwnershipPct,
      institutionalOwnershipPct,
      netInsiderShares6M,
      insiderBuyTxCount6M,
      insiderSellTxCount6M,
      shareDilutionYoYPct,
      analystTargetPrice: numOrNull(fin?.targetMeanPrice),
      analystCount: numOrNull(fin?.numberOfAnalystOpinions),

      annualHistory,
      quarterlyHistory,
      peerSymbols,
    };

    setBoundedMap(rawCache, cacheKey, { timestamp: Date.now(), payload });
    return payload;
  })();

  inflightMap.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(cacheKey);
  }
}
