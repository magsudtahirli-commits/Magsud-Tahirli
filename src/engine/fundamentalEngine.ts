import {
  CompetitorComparison,
  FundamentalAnalysisResult,
  FundamentalCategoryScore,
  FundamentalClassification,
  FundamentalHistoryPoint,
  FundamentalMetricItem,
  FundamentalMetricStatus,
  FundamentalPeriodType,
  FundamentalThesis,
  FundamentalVerdict,
  IndustryBucket,
  RawFundamentalPayload,
} from '../types/fundamental';

/* ----------------------------- Industry Benchmarks ----------------------------- */

interface CategoryBenchmarks {
  label: string;
  roeGood: number;
  roeWeak: number;
  roicGood: number;
  roicWeak: number;
  grossGood: number;
  grossWeak: number;
  opMarginGood: number;
  opMarginWeak: number;
  netMarginGood: number;
  netMarginWeak: number;
  revGrowthGood: number;
  revGrowthWeak: number;
  epsGrowthGood: number;
  epsGrowthWeak: number;
  peCheap: number;
  peExpensive: number;
  pbCheap: number;
  pbExpensive: number;
  psCheap: number;
  psExpensive: number;
  evEbitdaCheap: number;
  evEbitdaExpensive: number;
  maxSafeDebtToEbitda: number;
  maxSafeDebtToEquity: number;
  bankExemptLeverage: boolean;
}

const BENCHMARKS: Record<IndustryBucket, CategoryBenchmarks> = {
  BANK_FINANCIAL: {
    label: 'Banks & Financial Services',
    roeGood: 14,
    roeWeak: 6,
    roicGood: 11,
    roicWeak: 4,
    grossGood: 60,
    grossWeak: 25,
    opMarginGood: 32,
    opMarginWeak: 14,
    netMarginGood: 24,
    netMarginWeak: 9,
    revGrowthGood: 10,
    revGrowthWeak: 0,
    epsGrowthGood: 12,
    epsGrowthWeak: 0,
    peCheap: 10,
    peExpensive: 20,
    pbCheap: 1.1,
    pbExpensive: 2.6,
    psCheap: 2.2,
    psExpensive: 5.5,
    evEbitdaCheap: 10,
    evEbitdaExpensive: 20,
    maxSafeDebtToEbitda: 8.0,
    maxSafeDebtToEquity: 10.0,
    bankExemptLeverage: true,
  },
  REIT: {
    label: 'Real Estate / REITs',
    roeGood: 11,
    roeWeak: 3,
    roicGood: 8,
    roicWeak: 3,
    grossGood: 65,
    grossWeak: 35,
    opMarginGood: 34,
    opMarginWeak: 15,
    netMarginGood: 22,
    netMarginWeak: 5,
    revGrowthGood: 9,
    revGrowthWeak: 0,
    epsGrowthGood: 10,
    epsGrowthWeak: 0,
    peCheap: 18,
    peExpensive: 38,
    pbCheap: 1.4,
    pbExpensive: 3.4,
    psCheap: 4.5,
    psExpensive: 11.0,
    evEbitdaCheap: 14,
    evEbitdaExpensive: 24,
    maxSafeDebtToEbitda: 6.5,
    maxSafeDebtToEquity: 2.2,
    bankExemptLeverage: false,
  },
  TECH_SOFTWARE: {
    label: 'Software & Internet Tech',
    roeGood: 24,
    roeWeak: 6,
    roicGood: 20,
    roicWeak: 5,
    grossGood: 72,
    grossWeak: 45,
    opMarginGood: 26,
    opMarginWeak: 4,
    netMarginGood: 20,
    netMarginWeak: 2,
    revGrowthGood: 20,
    revGrowthWeak: 3,
    epsGrowthGood: 22,
    epsGrowthWeak: 2,
    peCheap: 22,
    peExpensive: 52,
    pbCheap: 4.0,
    pbExpensive: 18.0,
    psCheap: 4.0,
    psExpensive: 14.0,
    evEbitdaCheap: 15,
    evEbitdaExpensive: 36,
    maxSafeDebtToEbitda: 2.8,
    maxSafeDebtToEquity: 1.4,
    bankExemptLeverage: false,
  },
  SEMICONDUCTOR: {
    label: 'Semiconductors & Hardware',
    roeGood: 25,
    roeWeak: 7,
    roicGood: 22,
    roicWeak: 6,
    grossGood: 58,
    grossWeak: 32,
    opMarginGood: 28,
    opMarginWeak: 6,
    netMarginGood: 22,
    netMarginWeak: 3,
    revGrowthGood: 22,
    revGrowthWeak: 2,
    epsGrowthGood: 25,
    epsGrowthWeak: 0,
    peCheap: 20,
    peExpensive: 46,
    pbCheap: 3.5,
    pbExpensive: 16.0,
    psCheap: 3.5,
    psExpensive: 12.0,
    evEbitdaCheap: 14,
    evEbitdaExpensive: 32,
    maxSafeDebtToEbitda: 2.5,
    maxSafeDebtToEquity: 1.2,
    bankExemptLeverage: false,
  },
  HEALTHCARE_BIOTECH: {
    label: 'Healthcare & Biotech',
    roeGood: 20,
    roeWeak: 4,
    roicGood: 16,
    roicWeak: 4,
    grossGood: 68,
    grossWeak: 35,
    opMarginGood: 22,
    opMarginWeak: 4,
    netMarginGood: 16,
    netMarginWeak: 1,
    revGrowthGood: 15,
    revGrowthWeak: 2,
    epsGrowthGood: 16,
    epsGrowthWeak: 0,
    peCheap: 16,
    peExpensive: 36,
    pbCheap: 2.5,
    pbExpensive: 9.0,
    psCheap: 2.5,
    psExpensive: 8.5,
    evEbitdaCheap: 12,
    evEbitdaExpensive: 24,
    maxSafeDebtToEbitda: 3.0,
    maxSafeDebtToEquity: 1.5,
    bankExemptLeverage: false,
  },
  ENERGY_COMMODITIES: {
    label: 'Energy & Basic Materials',
    roeGood: 16,
    roeWeak: 5,
    roicGood: 13,
    roicWeak: 4,
    grossGood: 38,
    grossWeak: 16,
    opMarginGood: 18,
    opMarginWeak: 6,
    netMarginGood: 12,
    netMarginWeak: 3,
    revGrowthGood: 12,
    revGrowthWeak: -2,
    epsGrowthGood: 15,
    epsGrowthWeak: -5,
    peCheap: 10,
    peExpensive: 22,
    pbCheap: 1.3,
    pbExpensive: 3.6,
    psCheap: 1.0,
    psExpensive: 3.2,
    evEbitdaCheap: 6.5,
    evEbitdaExpensive: 14.0,
    maxSafeDebtToEbitda: 2.5,
    maxSafeDebtToEquity: 1.2,
    bankExemptLeverage: false,
  },
  UTILITIES: {
    label: 'Regulated Utilities',
    roeGood: 11,
    roeWeak: 6,
    roicGood: 7.5,
    roicWeak: 3.5,
    grossGood: 42,
    grossWeak: 20,
    opMarginGood: 22,
    opMarginWeak: 10,
    netMarginGood: 14,
    netMarginWeak: 5,
    revGrowthGood: 8,
    revGrowthWeak: 1,
    epsGrowthGood: 8,
    epsGrowthWeak: 1,
    peCheap: 15,
    peExpensive: 26,
    pbCheap: 1.4,
    pbExpensive: 2.8,
    psCheap: 1.8,
    psExpensive: 4.5,
    evEbitdaCheap: 10,
    evEbitdaExpensive: 17,
    maxSafeDebtToEbitda: 5.5,
    maxSafeDebtToEquity: 2.0,
    bankExemptLeverage: false,
  },
  INDUSTRIAL_MANUFACTURING: {
    label: 'Industrials & Manufacturing',
    roeGood: 18,
    roeWeak: 6,
    roicGood: 15,
    roicWeak: 5,
    grossGood: 38,
    grossWeak: 18,
    opMarginGood: 16,
    opMarginWeak: 6,
    netMarginGood: 12,
    netMarginWeak: 3,
    revGrowthGood: 12,
    revGrowthWeak: 1,
    epsGrowthGood: 15,
    epsGrowthWeak: 0,
    peCheap: 15,
    peExpensive: 30,
    pbCheap: 2.2,
    pbExpensive: 7.5,
    psCheap: 1.5,
    psExpensive: 4.8,
    evEbitdaCheap: 10,
    evEbitdaExpensive: 20,
    maxSafeDebtToEbitda: 3.0,
    maxSafeDebtToEquity: 1.6,
    bankExemptLeverage: false,
  },
  CONSUMER_RETAIL: {
    label: 'Consumer & Retail',
    roeGood: 20,
    roeWeak: 6,
    roicGood: 16,
    roicWeak: 5,
    grossGood: 45,
    grossWeak: 22,
    opMarginGood: 14,
    opMarginWeak: 4,
    netMarginGood: 10,
    netMarginWeak: 2.5,
    revGrowthGood: 12,
    revGrowthWeak: 1,
    epsGrowthGood: 14,
    epsGrowthWeak: 0,
    peCheap: 16,
    peExpensive: 32,
    pbCheap: 2.5,
    pbExpensive: 9.0,
    psCheap: 1.2,
    psExpensive: 4.5,
    evEbitdaCheap: 10,
    evEbitdaExpensive: 22,
    maxSafeDebtToEbitda: 3.0,
    maxSafeDebtToEquity: 1.8,
    bankExemptLeverage: false,
  },
  GENERAL: {
    label: 'General Corporate',
    roeGood: 18,
    roeWeak: 6,
    roicGood: 14,
    roicWeak: 5,
    grossGood: 45,
    grossWeak: 20,
    opMarginGood: 18,
    opMarginWeak: 5,
    netMarginGood: 12,
    netMarginWeak: 3,
    revGrowthGood: 14,
    revGrowthWeak: 1,
    epsGrowthGood: 15,
    epsGrowthWeak: 0,
    peCheap: 15,
    peExpensive: 32,
    pbCheap: 2.0,
    pbExpensive: 7.0,
    psCheap: 1.8,
    psExpensive: 6.0,
    evEbitdaCheap: 10,
    evEbitdaExpensive: 22,
    maxSafeDebtToEbitda: 3.2,
    maxSafeDebtToEquity: 1.6,
    bankExemptLeverage: false,
  },
};

export function classifyIndustryBucket(
  sector: string | null | undefined,
  industry: string | null | undefined
): IndustryBucket {
  const s = (sector || '').toLowerCase();
  const ind = (industry || '').toLowerCase();

  if (ind.includes('reit') || s.includes('real estate')) return 'REIT';
  if (
    s.includes('financial') ||
    ind.includes('bank') ||
    ind.includes('insurance') ||
    ind.includes('capital markets') ||
    ind.includes('asset management') ||
    ind.includes('credit')
  ) {
    return 'BANK_FINANCIAL';
  }
  if (
    ind.includes('semiconductor') ||
    ind.includes('consumer electronics') ||
    ind.includes('computer hardware') ||
    ind.includes('electronic equipment') ||
    ind.includes('communication equipment')
  ) {
    return 'SEMICONDUCTOR';
  }
  if (
    ind.includes('software') ||
    ind.includes('internet') ||
    ind.includes('cloud') ||
    ind.includes('cyber') ||
    s.includes('technology')
  ) {
    return 'TECH_SOFTWARE';
  }
  if (s.includes('health') || ind.includes('biotech') || ind.includes('pharma') || ind.includes('medical')) {
    return 'HEALTHCARE_BIOTECH';
  }
  if (s.includes('energy') || s.includes('materials') || ind.includes('oil') || ind.includes('mining') || ind.includes('gold')) {
    return 'ENERGY_COMMODITIES';
  }
  if (s.includes('utilit') || ind.includes('electric') || ind.includes('gas utilities')) {
    return 'UTILITIES';
  }
  if (s.includes('industrial') || ind.includes('aerospace') || ind.includes('machinery') || ind.includes('railroad')) {
    return 'INDUSTRIAL_MANUFACTURING';
  }
  if (s.includes('consumer') || ind.includes('retail') || ind.includes('restaurant') || ind.includes('beverages') || ind.includes('food')) {
    return 'CONSUMER_RETAIL';
  }
  if (s.includes('communication')) return 'TECH_SOFTWARE';
  return 'GENERAL';
}

/* ----------------------------- Formatting & Scoring Helpers ----------------------------- */

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Piecewise higher-is-better scorer mapping [bad .. good] -> [15 .. 92] with smooth tails [0..100]. */
function scoreHigherBetter(val: number | null, weak: number, good: number): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (good <= weak) return 50;
  if (val >= good) {
    const bonus = Math.min(8, ((val - good) / Math.max(1, Math.abs(good))) * 10);
    return clamp(92 + bonus, 0, 100);
  }
  if (val <= weak) {
    const deficit = Math.min(18, ((weak - val) / Math.max(1, Math.abs(good - weak))) * 22);
    return clamp(20 - deficit, 0, 100);
  }
  const t = (val - weak) / (good - weak);
  return clamp(20 + t * 72, 0, 100);
}

/** Piecewise lower-is-better scorer (multiples, debt) mapping [cheap .. expensive] -> [92 .. 18]. */
function scoreLowerBetter(val: number | null, cheap: number, expensive: number, allowNegativeZeroGood = false): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (!allowNegativeZeroGood && val <= 0) return 5;
  if (expensive <= cheap) return 50;
  if (val <= cheap) {
    const bonus = Math.min(8, ((cheap - val) / Math.max(0.5, cheap)) * 10);
    return clamp(92 + bonus, 0, 100);
  }
  if (val >= expensive) {
    const penalty = Math.min(16, ((val - expensive) / Math.max(1, expensive - cheap)) * 18);
    return clamp(18 - penalty, 0, 100);
  }
  const t = (val - cheap) / (expensive - cheap);
  return clamp(92 - t * 74, 0, 100);
}

export function formatCompactCurrency(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function formatMetricDisplay(
  value: number | null,
  unit: FundamentalMetricItem['unit'],
  notMeaningfulReason?: string
): string {
  if (notMeaningfulReason) return `N/M (${notMeaningfulReason})`;
  if (value === null || !Number.isFinite(value)) return 'N/A';
  switch (unit) {
    case 'pct':
      return `${value >= 0 ? '' : ''}${value.toFixed(2)}%`;
    case 'ratio':
      return `${value.toFixed(2)}x`;
    case 'multiple':
      return `${value.toFixed(2)}x`;
    case 'currency':
      return `$${value.toFixed(2)}`;
    case 'compact_currency':
      return formatCompactCurrency(value);
    case 'shares': {
      const sign = value > 0 ? '+' : value < 0 ? '-' : '';
      const abs = Math.abs(value);
      if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M sh`;
      if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K sh`;
      return `${sign}${abs.toLocaleString()} sh`;
    }
    default:
      return String(value);
  }
}

function statusFromScore(score: number | null): FundamentalMetricStatus {
  if (score === null) return 'neutral';
  if (score >= 64) return 'positive';
  if (score <= 38) return 'negative';
  return 'neutral';
}

function makeMetric(
  key: string,
  label: string,
  value: number | null,
  unit: FundamentalMetricItem['unit'],
  periodType: FundamentalPeriodType,
  periodLabel: string,
  score: number | null,
  benchmarkNote: string,
  notMeaningfulReason?: string
): FundamentalMetricItem {
  return {
    key,
    label,
    value,
    displayValue: formatMetricDisplay(value, unit, notMeaningfulReason),
    unit,
    periodType,
    periodLabel,
    status: statusFromScore(score),
    benchmarkNote,
    ...(notMeaningfulReason ? { notMeaningfulReason } : {}),
  };
}

function weightedPillarAverage(
  entries: Array<{ score: number | null; weight: number }>
): { pct: number; available: number; total: number } {
  const valid = entries.filter((e): e is { score: number; weight: number } => e.score !== null && Number.isFinite(e.score));
  const total = entries.length;
  const available = valid.length;
  if (available === 0) {
    return { pct: 50, available: 0, total };
  }
  const sumW = valid.reduce((acc, e) => acc + e.weight, 0);
  const rawPct = sumW > 0 ? valid.reduce((acc, e) => acc + e.score * e.weight, 0) / sumW : 50;
  // Coverage confidence guard: if fewer than half the metrics are available, softly dampen extremes toward 50
  const coverage = available / Math.max(1, total);
  const reliability = coverage >= 0.5 ? 1 : 0.55 + 0.45 * (coverage / 0.5);
  const pct = clamp(50 + (rawPct - 50) * reliability, 0, 100);
  return { pct: Number(pct.toFixed(1)), available, total };
}

function stdDev(nums: number[]): number {
  if (nums.length < 2) return 0;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance = nums.reduce((acc, x) => acc + (x - mean) ** 2, 0) / nums.length;
  return Math.sqrt(variance);
}

export function classifyScore(score: number): FundamentalClassification {
  if (score >= 90) return 'Exceptional';
  if (score >= 80) return 'Excellent';
  if (score >= 70) return 'Good';
  if (score >= 60) return 'Average';
  if (score >= 40) return 'Weak';
  return 'Very weak';
}

/* ----------------------------- Core Engine Evaluation ----------------------------- */

export function evaluateFundamentals(
  raw: RawFundamentalPayload,
  competitors: CompetitorComparison[] = []
): FundamentalAnalysisResult {
  const bucket = classifyIndustryBucket(raw.sector, raw.industry);
  const bm = BENCHMARKS[bucket];
  const periodStr = raw.latestReportingPeriod ? `As of ${raw.latestReportingPeriod}` : 'Latest TTM';

  // ---------------- SECTION A: PROFITABILITY (Weight 25) ----------------
  const sRoe = scoreHigherBetter(raw.roePct, bm.roeWeak, bm.roeGood);
  const sRoa = scoreHigherBetter(raw.roaPct, bm.bankExemptLeverage ? 0.6 : 2.5, bm.bankExemptLeverage ? 1.4 : 10);
  const sRoic = bm.bankExemptLeverage ? null : scoreHigherBetter(raw.roicPct, bm.roicWeak, bm.roicGood);
  const sGross = scoreHigherBetter(raw.grossMarginPct, bm.grossWeak, bm.grossGood);
  const sOpMargin = scoreHigherBetter(raw.operatingMarginPct, bm.opMarginWeak, bm.opMarginGood);
  const sNetMargin = scoreHigherBetter(raw.netMarginPct, bm.netMarginWeak, bm.netMarginGood);
  const sEbitdaMargin = bm.bankExemptLeverage ? null : scoreHigherBetter(raw.ebitdaMarginPct, bm.opMarginWeak + 3, bm.opMarginGood + 6);

  const sectionProfitability: FundamentalMetricItem[] = [
    makeMetric('roePct', 'Return on Equity (ROE)', raw.roePct, 'pct', 'TTM', periodStr, sRoe, `Target >= ${bm.roeGood}%`),
    makeMetric('roaPct', 'Return on Assets (ROA)', raw.roaPct, 'pct', 'TTM', periodStr, sRoa, bm.bankExemptLeverage ? 'Banks target >= 1.1%' : 'Target >= 8%'),
    makeMetric(
      'roicPct',
      'Return on Invested Capital (ROIC)',
      raw.roicPct,
      'pct',
      'TTM',
      periodStr,
      sRoic,
      bm.bankExemptLeverage ? 'Not primary bank metric' : `Target >= ${bm.roicGood}%`,
      bm.bankExemptLeverage ? 'Bank model' : undefined
    ),
    makeMetric('grossMarginPct', 'Gross Margin', raw.grossMarginPct, 'pct', 'TTM', periodStr, sGross, `Sector target >= ${bm.grossGood}%`),
    makeMetric('operatingMarginPct', 'Operating Margin', raw.operatingMarginPct, 'pct', 'TTM', periodStr, sOpMargin, `Sector target >= ${bm.opMarginGood}%`),
    makeMetric('netMarginPct', 'Net Profit Margin', raw.netMarginPct, 'pct', 'TTM', periodStr, sNetMargin, `Sector target >= ${bm.netMarginGood}%`),
    makeMetric(
      'ebitdaMarginPct',
      'EBITDA Margin',
      raw.ebitdaMarginPct,
      'pct',
      'TTM',
      periodStr,
      sEbitdaMargin,
      bm.bankExemptLeverage ? 'N/M for depository banks' : `Target >= ${bm.opMarginGood + 6}%`,
      bm.bankExemptLeverage ? 'Bank model' : undefined
    ),
  ];

  const profPillar = weightedPillarAverage([
    { score: sRoe, weight: 1.4 },
    { score: sRoa, weight: 1.0 },
    { score: sRoic, weight: 1.8 },
    { score: sGross, weight: 1.2 },
    { score: sOpMargin, weight: 1.6 },
    { score: sNetMargin, weight: 1.2 },
    { score: sEbitdaMargin, weight: 0.9 },
  ]);

  // ---------------- SECTION B: GROWTH (Weight 25) ----------------
  const sRevYoy = scoreHigherBetter(raw.revenueGrowthYoYPct, bm.revGrowthWeak, bm.revGrowthGood);
  const sRev5y = scoreHigherBetter(raw.revenueCagr5YPct, Math.max(0, bm.revGrowthWeak + 1), bm.revGrowthGood - 2);
  const sEpsYoy = scoreHigherBetter(raw.epsGrowthYoYPct, bm.epsGrowthWeak, bm.epsGrowthGood);
  const sEps5y = scoreHigherBetter(raw.epsCagr5YPct, Math.max(0, bm.epsGrowthWeak + 1), bm.epsGrowthGood - 2);
  const sFwdEps = scoreHigherBetter(raw.forwardEpsGrowthPct, bm.epsGrowthWeak + 2, bm.epsGrowthGood);
  const sFcfGrowth = scoreHigherBetter(raw.fcfGrowthYoYPct, 0, Math.max(12, bm.epsGrowthGood - 2));
  const sSurprise = scoreHigherBetter(raw.earningsSurpriseAvgPct, -2, 8);

  const surpriseNote =
    raw.earningsBeatCount !== null && raw.earningsTotalQuarters !== null
      ? `Beat ${raw.earningsBeatCount}/${raw.earningsTotalQuarters} qtrs`
      : '4-quarter consensus surprise';

  const sectionGrowth: FundamentalMetricItem[] = [
    makeMetric('revenueGrowthYoYPct', 'Revenue Growth (YoY)', raw.revenueGrowthYoYPct, 'pct', 'TTM', periodStr, sRevYoy, `Strong >= ${bm.revGrowthGood}%`),
    makeMetric('revenueCagr5YPct', 'Revenue 5Y CAGR', raw.revenueCagr5YPct, 'pct', 'MULTI_YEAR', 'Multi-Year Annual', sRev5y, 'Consistent top-line compounding'),
    makeMetric('epsGrowthYoYPct', 'EPS / Earnings Growth (YoY)', raw.epsGrowthYoYPct, 'pct', 'TTM', periodStr, sEpsYoy, `Strong >= ${bm.epsGrowthGood}%`),
    makeMetric('epsCagr5YPct', 'EPS 5Y CAGR', raw.epsCagr5YPct, 'pct', 'MULTI_YEAR', 'Multi-Year Annual', sEps5y, 'Long-term earnings power'),
    makeMetric('forwardEpsGrowthPct', 'Forward EPS Growth Est.', raw.forwardEpsGrowthPct, 'pct', 'FORWARD', 'Next 12M Consensus', sFwdEps, 'Forward analyst expectation'),
    makeMetric('fcfGrowthYoYPct', 'Free Cash Flow Growth (YoY)', raw.fcfGrowthYoYPct, 'pct', 'FY', periodStr, sFcfGrowth, 'Cash conversion growth'),
    makeMetric('earningsSurpriseAvgPct', 'Avg Earnings Surprise', raw.earningsSurpriseAvgPct, 'pct', 'TTM', 'Recent 4 Quarters', sSurprise, surpriseNote),
  ];

  const growthPillar = weightedPillarAverage([
    { score: sRevYoy, weight: 1.7 },
    { score: sRev5y, weight: 1.3 },
    { score: sEpsYoy, weight: 1.6 },
    { score: sEps5y, weight: 1.1 },
    { score: sFwdEps, weight: 1.5 },
    { score: sFcfGrowth, weight: 1.1 },
    { score: sSurprise, weight: 0.9 },
  ]);

  // ---------------- SECTION C: FINANCIAL HEALTH (Weight 20) ----------------
  const deCheap = bucket === 'REIT' || bucket === 'UTILITIES' ? bm.maxSafeDebtToEquity * 0.4 : 0.35;
  const deExpensive = bm.maxSafeDebtToEquity * 1.15;
  const sDe = bm.bankExemptLeverage
    ? null
    : scoreLowerBetter(raw.debtToEquity, deCheap, deExpensive, true);

  const debtEbitdaCheap =
    bucket === 'REIT' || bucket === 'UTILITIES' ? bm.maxSafeDebtToEbitda * 0.45 : 0.85;
  const debtEbitdaExpensive = bm.maxSafeDebtToEbitda * 1.15;
  const sDebtEbitda = bm.bankExemptLeverage
    ? null
    : scoreLowerBetter(raw.debtToEbitda, debtEbitdaCheap, debtEbitdaExpensive, true);
  const sCurrent = bm.bankExemptLeverage
    ? null
    : scoreHigherBetter(raw.currentRatio, 0.85, 1.75);
  const sQuick = bm.bankExemptLeverage
    ? null
    : scoreHigherBetter(raw.quickRatio, 0.65, 1.35);
  const sIntCov = bm.bankExemptLeverage
    ? null
    : scoreHigherBetter(raw.interestCoverage, 2.5, 10.0);

  let sFcfAbs: number | null = null;
  if (raw.fcfMarginPct !== null) {
    sFcfAbs = scoreHigherBetter(raw.fcfMarginPct, 1, bucket === 'TECH_SOFTWARE' ? 18 : 11);
  } else if (raw.freeCashFlowTTM !== null) {
    sFcfAbs = raw.freeCashFlowTTM > 0 ? 78 : 15;
  }

  let sNetCash: number | null = null;
  if (raw.netCash !== null) {
    if (raw.netCash >= 0) {
      sNetCash = 90;
    } else if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM > 0) {
      const yearsToPayoff = Math.abs(raw.netCash) / raw.freeCashFlowTTM;
      sNetCash = scoreLowerBetter(yearsToPayoff, 1.5, bm.maxSafeDebtToEbitda * 1.35, true);
    } else if (raw.totalCash !== null && raw.totalDebt !== null && raw.totalDebt > 0) {
      sNetCash = scoreHigherBetter(raw.totalCash / raw.totalDebt, 0.15, 0.75);
    } else {
      sNetCash = 25;
    }
  }

  const sectionHealth: FundamentalMetricItem[] = [
    makeMetric(
      'debtToEquity',
      'Debt-to-Equity',
      raw.debtToEquity,
      'ratio',
      'MRQ',
      periodStr,
      sDe,
      bm.bankExemptLeverage ? 'N/M for banks (deposits as liabilities)' : `Healthy <= ${bm.maxSafeDebtToEquity}x`,
      bm.bankExemptLeverage ? 'Bank balance sheet' : undefined
    ),
    makeMetric(
      'debtToEbitda',
      'Debt-to-EBITDA',
      raw.debtToEbitda,
      'ratio',
      'TTM',
      periodStr,
      sDebtEbitda,
      bm.bankExemptLeverage ? 'N/M for banks' : `Safe <= ${bm.maxSafeDebtToEbitda}x`,
      bm.bankExemptLeverage ? 'Bank balance sheet' : raw.ebitdaTTM !== null && raw.ebitdaTTM <= 0 ? 'Negative EBITDA' : undefined
    ),
    makeMetric(
      'currentRatio',
      'Current Ratio',
      raw.currentRatio,
      'ratio',
      'MRQ',
      periodStr,
      sCurrent,
      bm.bankExemptLeverage ? 'N/M for banks' : 'Liquidity healthy >= 1.5x',
      bm.bankExemptLeverage ? 'Bank model' : undefined
    ),
    makeMetric(
      'quickRatio',
      'Quick Ratio',
      raw.quickRatio,
      'ratio',
      'MRQ',
      periodStr,
      sQuick,
      bm.bankExemptLeverage ? 'N/M for banks' : 'Immediate liquidity >= 1.0x',
      bm.bankExemptLeverage ? 'Bank model' : undefined
    ),
    makeMetric(
      'interestCoverage',
      'Interest Coverage (EBIT/Int)',
      raw.interestCoverage,
      'ratio',
      'TTM',
      periodStr,
      sIntCov,
      bm.bankExemptLeverage ? 'Interest income business' : 'Safe >= 5.0x',
      bm.bankExemptLeverage ? 'Bank model' : undefined
    ),
    makeMetric(
      'freeCashFlowTTM',
      'Free Cash Flow (TTM)',
      raw.freeCashFlowTTM,
      'compact_currency',
      'TTM',
      periodStr,
      sFcfAbs,
      raw.fcfMarginPct !== null ? `FCF Margin: ${raw.fcfMarginPct.toFixed(1)}%` : 'Positive FCF preferred'
    ),
    makeMetric(
      'netCash',
      'Net Cash (Cash - Total Debt)',
      raw.netCash,
      'compact_currency',
      'MRQ',
      periodStr,
      sNetCash,
      `Cash ${formatCompactCurrency(raw.totalCash)} vs Debt ${formatCompactCurrency(raw.totalDebt)}`
    ),
  ];

  const healthPillar = weightedPillarAverage([
    { score: sDe, weight: 1.3 },
    { score: sDebtEbitda, weight: 1.7 },
    { score: sCurrent, weight: 1.0 },
    { score: sQuick, weight: 0.8 },
    { score: sIntCov, weight: 1.3 },
    { score: sFcfAbs, weight: 1.8 },
    { score: sNetCash, weight: 1.4 },
  ]);

  // ---------------- SECTION D: VALUATION (Weight 20) ----------------
  // Handle negative earnings cleanly: never treat <= 0 as cheap!
  const negTrailingEps = raw.trailingEps !== null && raw.trailingEps <= 0;
  const negFwdEps = raw.forwardEps !== null && raw.forwardEps <= 0;

  // Growth-adjusted P/E tolerance for fast compounders
  const growthBonus =
    raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct >= 18
      ? 1.25
      : raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct >= 10
      ? 1.1
      : 1.0;

  const sPe = negTrailingEps
    ? 14
    : scoreLowerBetter(raw.peRatio, bm.peCheap * growthBonus, bm.peExpensive * growthBonus);
  const sFwdPe = negFwdEps
    ? 16
    : scoreLowerBetter(raw.forwardPe, bm.peCheap * 0.9 * growthBonus, bm.peExpensive * 0.9 * growthBonus);
  const sPeg = negTrailingEps || negFwdEps
    ? 15
    : scoreLowerBetter(raw.pegRatio, 0.95, 2.4);
  const sPs = scoreLowerBetter(raw.priceToSales, bm.psCheap, bm.psExpensive);
  const sPb = scoreLowerBetter(raw.priceToBook, bm.pbCheap, bm.pbExpensive);
  const sEvEbitda =
    bm.bankExemptLeverage
      ? null
      : raw.ebitdaTTM !== null && raw.ebitdaTTM <= 0
      ? 15
      : scoreLowerBetter(raw.evToEbitda, bm.evEbitdaCheap * growthBonus, bm.evEbitdaExpensive * growthBonus);
  const sEvFcf =
    raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM <= 0
      ? 16
      : scoreLowerBetter(raw.evToFcf, 14, 34);

  const sectionValuation: FundamentalMetricItem[] = [
    makeMetric(
      'peRatio',
      'P/E Ratio (Trailing)',
      raw.peRatio,
      'multiple',
      'TTM',
      periodStr,
      sPe,
      negTrailingEps ? 'Negative trailing earnings' : `Fair <= ${(bm.peCheap * 1.3 * growthBonus).toFixed(0)}x`,
      negTrailingEps ? 'Negative EPS' : undefined
    ),
    makeMetric(
      'forwardPe',
      'Forward P/E',
      raw.forwardPe,
      'multiple',
      'FORWARD',
      'Next 12M Est.',
      sFwdPe,
      negFwdEps ? 'Negative forward EPS est.' : `Fair <= ${(bm.peCheap * 1.15 * growthBonus).toFixed(0)}x`,
      negFwdEps ? 'Negative Fwd EPS' : undefined
    ),
    makeMetric(
      'pegRatio',
      'PEG Ratio',
      raw.pegRatio,
      'ratio',
      'FORWARD',
      'Growth-Adjusted',
      sPeg,
      'Attractive <= 1.2x · Fair <= 1.8x',
      negTrailingEps || negFwdEps ? 'Negative earnings' : undefined
    ),
    makeMetric('priceToSales', 'Price-to-Sales (P/S)', raw.priceToSales, 'multiple', 'TTM', periodStr, sPs, `Fair <= ${((bm.psCheap + bm.psExpensive) / 2).toFixed(1)}x`),
    makeMetric('priceToBook', 'Price-to-Book (P/B)', raw.priceToBook, 'multiple', 'MRQ', periodStr, sPb, `Fair <= ${((bm.pbCheap + bm.pbExpensive) / 2).toFixed(1)}x`),
    makeMetric(
      'evToEbitda',
      'EV / EBITDA',
      raw.evToEbitda,
      'multiple',
      'TTM',
      periodStr,
      sEvEbitda,
      bm.bankExemptLeverage ? 'N/M for banks' : `Fair <= ${bm.evEbitdaCheap * 1.3}x`,
      bm.bankExemptLeverage ? 'Bank model' : raw.ebitdaTTM !== null && raw.ebitdaTTM <= 0 ? 'Negative EBITDA' : undefined
    ),
    makeMetric(
      'evToFcf',
      'EV / Free Cash Flow',
      raw.evToFcf,
      'multiple',
      'TTM',
      periodStr,
      sEvFcf,
      raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM <= 0 ? 'Negative free cash flow' : 'Attractive <= 20x',
      raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM <= 0 ? 'Negative FCF' : undefined
    ),
  ];

  const pbWeight =
    bm.bankExemptLeverage
      ? 1.8
      : raw.roePct !== null && raw.roePct >= 30 && (raw.shareDilutionYoYPct ?? 0) <= 0
      ? 0.2
      : 0.75;

  const valPillar = weightedPillarAverage([
    { score: sPe, weight: 1.5 },
    { score: sFwdPe, weight: 1.8 },
    { score: sPeg, weight: 1.5 },
    { score: sPs, weight: 0.9 },
    { score: sPb, weight: pbWeight },
    { score: sEvEbitda, weight: 1.3 },
    { score: sEvFcf, weight: 1.4 },
  ]);

  // ---------------- SECTION E: MANAGEMENT & OWNERSHIP (Weight 10) ----------------
  const sInsiderOwn =
    raw.insiderOwnershipPct === null
      ? null
      : raw.insiderOwnershipPct >= 2 && raw.insiderOwnershipPct <= 45
      ? 80
      : raw.insiderOwnershipPct >= 0.4
      ? 62
      : 45;

  let sInsiderActivity: number | null = null;
  if (raw.netInsiderShares6M !== null) {
    if (raw.netInsiderShares6M > 0) sInsiderActivity = 88;
    else if ((raw.insiderBuyTxCount6M ?? 0) >= (raw.insiderSellTxCount6M ?? 0)) sInsiderActivity = 64;
    else if ((raw.insiderSellTxCount6M ?? 0) >= 6 && (raw.insiderBuyTxCount6M ?? 0) === 0) sInsiderActivity = 30;
    else sInsiderActivity = 46;
  }

  const sInstOwn =
    raw.institutionalOwnershipPct === null
      ? null
      : raw.institutionalOwnershipPct >= 40 && raw.institutionalOwnershipPct <= 90
      ? 80
      : raw.institutionalOwnershipPct >= 20
      ? 65
      : 40;

  // Share dilution (< 0 = net buyback reduction -> great!; > 3% = dilution penalty!)
  const sDilution =
    raw.shareDilutionYoYPct === null
      ? null
      : raw.shareDilutionYoYPct <= -1.5
      ? 94
      : raw.shareDilutionYoYPct <= 0.5
      ? 78
      : raw.shareDilutionYoYPct <= 2.5
      ? 55
      : raw.shareDilutionYoYPct <= 6
      ? 30
      : 10;

  const insiderActNote =
    raw.insiderBuyTxCount6M !== null || raw.insiderSellTxCount6M !== null
      ? `${raw.insiderBuyTxCount6M ?? 0} buys / ${raw.insiderSellTxCount6M ?? 0} sells (6M)`
      : 'Open-market insider transactions (6M)';

  const sectionManagement: FundamentalMetricItem[] = [
    makeMetric('insiderOwnershipPct', 'Insider Ownership', raw.insiderOwnershipPct, 'pct', 'CURRENT', 'Latest Filings', sInsiderOwn, 'Skin in the game (2%–40% ideal)'),
    makeMetric('netInsiderShares6M', 'Net Insider Activity (6M)', raw.netInsiderShares6M, 'shares', 'CURRENT', 'Last 6 Months', sInsiderActivity, insiderActNote),
    makeMetric('institutionalOwnershipPct', 'Institutional Ownership', raw.institutionalOwnershipPct, 'pct', 'CURRENT', '13F Holdings', sInstOwn, 'Healthy institutional backing 40%–85%'),
    makeMetric(
      'shareDilutionYoYPct',
      'Share Dilution / Buybacks (YoY)',
      raw.shareDilutionYoYPct,
      'pct',
      'TTM',
      periodStr,
      sDilution,
      raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct < 0 ? 'Net share buybacks (accretive)' : 'Low/zero share dilution <= 1%'
    ),
    makeMetric(
      'dividendYieldPct',
      'Dividend Yield',
      raw.dividendYieldPct,
      'pct',
      'CURRENT',
      'Indicated Annual',
      raw.dividendYieldPct !== null && raw.dividendYieldPct > 0 && raw.dividendYieldPct <= 7 ? 74 : null,
      'Capital return yield'
    ),
  ];

  const mgmtPillar = weightedPillarAverage([
    { score: sInsiderOwn, weight: 1.1 },
    { score: sInsiderActivity, weight: 1.3 },
    { score: sInstOwn, weight: 1.1 },
    { score: sDilution, weight: 1.7 },
  ]);

  // ---------------- SECTION F: COMPETITIVE ADVANTAGE & MOAT ----------------
  const histSource = raw.annualHistory.length >= 2 ? raw.annualHistory : raw.quarterlyHistory;
  const opMargins = histSource.map((h) => h.operatingMarginPct ?? h.netMarginPct).filter((v): v is number => v !== null);
  const marginVol = stdDev(opMargins);
  const marginStabilityScore = opMargins.length >= 2 ? scoreLowerBetter(marginVol, 1.5, 9.0, true) : null;

  const revSeries = histSource.map((h) => h.revenue).filter((v): v is number => v !== null && v > 0);
  const revGrowthSteps: number[] = [];
  for (let i = 1; i < revSeries.length; i++) {
    revGrowthSteps.push(((revSeries[i] - revSeries[i - 1]) / revSeries[i - 1]) * 100);
  }
  const revStabilityVol = stdDev(revGrowthSteps);
  const revStabilityScore = revGrowthSteps.length >= 2 ? scoreLowerBetter(revStabilityVol, 4.0, 22.0, true) : null;

  const marketShareScore =
    raw.revenueGrowthYoYPct !== null && raw.marketCap !== null
      ? clamp((sRevYoy ?? 50) * 0.7 + (raw.marketCap >= 50e9 ? 85 : raw.marketCap >= 10e9 ? 72 : 55) * 0.3, 0, 100)
      : sRevYoy;

  const roicDurabilityScore =
    sRoic !== null && marginStabilityScore !== null
      ? Number(((sRoic * 0.65 + marginStabilityScore * 0.35)).toFixed(1))
      : sRoic ?? sRoe;

  const pricingPowerScore =
    sGross !== null && marginStabilityScore !== null
      ? Number((sGross * 0.6 + marginStabilityScore * 0.4).toFixed(1))
      : sGross;

  const moatScoreAvg = weightedPillarAverage([
    { score: marketShareScore, weight: 1.0 },
    { score: marginStabilityScore, weight: 1.0 },
    { score: roicDurabilityScore, weight: 1.0 },
    { score: revStabilityScore, weight: 1.0 },
    { score: pricingPowerScore, weight: 1.0 },
  ]).pct;

  const moatLabel =
    moatScoreAvg >= 76 ? 'Wide / Durable Moat' : moatScoreAvg >= 58 ? 'Moderate Competitive Moat' : 'Narrow / Contested Positioning';

  const sectionMoat: FundamentalMetricItem[] = [
    makeMetric('marketShareTrend', 'Scale & Revenue Share Trend', raw.revenueGrowthYoYPct, 'pct', 'TTM', periodStr, marketShareScore, raw.marketCap && raw.marketCap >= 50e9 ? 'Large-cap category leader' : 'Competitive share trajectory'),
    makeMetric('marginConsistency', 'Operating Margin Volatility (StdDev)', opMargins.length >= 2 ? Number(marginVol.toFixed(2)) : null, 'pct', 'MULTI_YEAR', `${opMargins.length} periods`, marginStabilityScore, 'Lower volatility = durable pricing power'),
    makeMetric('roicConsistency', 'Capital Efficiency (ROIC / ROE)', raw.roicPct ?? raw.roePct, 'pct', 'TTM', periodStr, roicDurabilityScore, 'Sustained returns above cost of capital'),
    makeMetric('revenueStability', 'Revenue Growth Volatility (StdDev)', revGrowthSteps.length >= 2 ? Number(revStabilityVol.toFixed(2)) : null, 'pct', 'MULTI_YEAR', `${revGrowthSteps.length + 1} periods`, revStabilityScore, 'Lower variance = predictable demand'),
    {
      key: 'competitivePositioning',
      label: 'Competitive Moat & Positioning',
      value: Number(moatScoreAvg.toFixed(1)),
      displayValue: `${moatLabel} (${Math.round(moatScoreAvg)}/100)`,
      unit: 'text',
      periodType: 'MULTI_YEAR',
      periodLabel: bm.label,
      status: statusFromScore(moatScoreAvg),
      benchmarkNote: 'Synthesizes gross margins, ROIC durability, and revenue consistency',
    },
  ];

  // ---------------- WEIGHTED 100-PT AGGREGATION ----------------
  const categories: FundamentalAnalysisResult['categories'] = {
    profitability: {
      key: 'profitability',
      label: 'Profitability',
      weight: 25,
      score: Number(((profPillar.pct / 100) * 25).toFixed(1)),
      normalizedPct: profPillar.pct,
      availableMetrics: profPillar.available,
      totalMetrics: profPillar.total,
      summary: profPillar.pct >= 75 ? 'Superior capital returns & margins' : profPillar.pct >= 55 ? 'Solid commercial profitability' : 'Sub-par earnings & margin profile',
    },
    growth: {
      key: 'growth',
      label: 'Growth',
      weight: 25,
      score: Number(((growthPillar.pct / 100) * 25).toFixed(1)),
      normalizedPct: growthPillar.pct,
      availableMetrics: growthPillar.available,
      totalMetrics: growthPillar.total,
      summary: growthPillar.pct >= 75 ? 'Strong top & bottom-line expansion' : growthPillar.pct >= 55 ? 'Steady operational growth' : 'Sluggish or contracting revenue/EPS',
    },
    financialHealth: {
      key: 'financialHealth',
      label: 'Financial Health',
      weight: 20,
      score: Number(((healthPillar.pct / 100) * 20).toFixed(1)),
      normalizedPct: healthPillar.pct,
      availableMetrics: healthPillar.available,
      totalMetrics: healthPillar.total,
      summary: healthPillar.pct >= 75 ? 'Fortress balance sheet & FCF' : healthPillar.pct >= 55 ? 'Manageable leverage & liquidity' : 'Elevated balance-sheet / cash-flow risk',
    },
    valuation: {
      key: 'valuation',
      label: 'Valuation',
      weight: 20,
      score: Number(((valPillar.pct / 100) * 20).toFixed(1)),
      normalizedPct: valPillar.pct,
      availableMetrics: valPillar.available,
      totalMetrics: valPillar.total,
      summary: valPillar.pct >= 70 ? 'Attractively priced vs fundamentals' : valPillar.pct >= 50 ? 'Fairly valued for quality' : 'Richly valued or unprofitable multiples',
    },
    management: {
      key: 'management',
      label: 'Management & Ownership',
      weight: 10,
      score: Number(((mgmtPillar.pct / 100) * 10).toFixed(1)),
      normalizedPct: mgmtPillar.pct,
      availableMetrics: mgmtPillar.available,
      totalMetrics: mgmtPillar.total,
      summary: mgmtPillar.pct >= 70 ? 'Shareholder-aligned capital allocation' : mgmtPillar.pct >= 50 ? 'Balanced governance & share count' : 'Dilution or insider selling headwind',
    },
  };

  let overallScore = Math.round(
    categories.profitability.score +
      categories.growth.score +
      categories.financialHealth.score +
      categories.valuation.score +
      categories.management.score
  );
  overallScore = clamp(overallScore, 0, 100);

  // Guardrail caps against hidden distress
  if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM < 0 && raw.debtToEbitda !== null && raw.debtToEbitda > bm.maxSafeDebtToEbitda * 1.4 && !bm.bankExemptLeverage) {
    overallScore = Math.min(overallScore, 58);
  }
  if (raw.netIncomeTTM !== null && raw.netIncomeTTM < 0 && raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct < 0) {
    overallScore = Math.min(overallScore, 48);
  }

  const classification = classifyScore(overallScore);

  let verdict: FundamentalVerdict;
  if (overallScore >= 85 && categories.financialHealth.normalizedPct >= 60 && categories.valuation.normalizedPct >= 45) {
    verdict = 'STRONG BUY CANDIDATE';
  } else if (overallScore >= 72) {
    verdict = 'BUY CANDIDATE';
  } else if (overallScore >= 58) {
    verdict = 'NEUTRAL';
  } else if (overallScore >= 42) {
    verdict = 'WEAK';
  } else {
    verdict = 'AVOID';
  }

  const totalAvail =
    profPillar.available + growthPillar.available + healthPillar.available + valPillar.available + mgmtPillar.available;
  const totalTracked =
    profPillar.total + growthPillar.total + healthPillar.total + valPillar.total + mgmtPillar.total;
  const dataCompletenessPct = Math.round((totalAvail / Math.max(1, totalTracked)) * 100);

  const thesis = buildDeterministicFundamentalThesis(raw, bucket, bm, overallScore, classification, verdict, categories, moatLabel);
  const rankingReasons = buildRankingReasons(raw, categories, verdict);

  return {
    symbol: raw.symbol,
    companyName: raw.companyName,
    exchange: raw.exchange,
    sector: raw.sector,
    industry: raw.industry,
    industryBucket: bucket,
    industryBucketLabel: bm.label,
    country: raw.country,
    website: raw.website,
    currency: raw.currency,
    price: raw.price,
    marketCap: raw.marketCap,
    enterpriseValue: raw.enterpriseValue,
    latestReportingPeriod: raw.latestReportingPeriod,
    fetchedAt: raw.fetchedAt,
    dataSource: raw.dataSource,
    sourceNotes: raw.sourceNotes,

    overallScore,
    classification,
    verdict,
    dataCompletenessPct,

    categories,
    sections: {
      profitability: sectionProfitability,
      growth: sectionGrowth,
      financialHealth: sectionHealth,
      valuation: sectionValuation,
      management: sectionManagement,
      competitiveAdvantage: sectionMoat,
    },
    annualHistory: raw.annualHistory,
    quarterlyHistory: raw.quarterlyHistory,
    competitors,
    thesis,
    rankingReasons,
    raw,
  };
}

function buildRankingReasons(
  raw: RawFundamentalPayload,
  categories: FundamentalAnalysisResult['categories'],
  verdict: FundamentalVerdict
): string[] {
  const reasons: string[] = [];

  if (raw.roicPct !== null && raw.roicPct >= 15) reasons.push(`High ROIC (${raw.roicPct.toFixed(1)}%)`);
  else if (raw.roicPct !== null && raw.roicPct < 5) reasons.push(`Weak ROIC (${raw.roicPct.toFixed(1)}%)`);

  if (raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct >= 12) {
    reasons.push(`Revenue +${raw.revenueGrowthYoYPct.toFixed(1)}% YoY`);
  } else if (raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct < 0) {
    reasons.push(`Declining Revenue (${raw.revenueGrowthYoYPct.toFixed(1)}%)`);
  }

  if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM > 0 && raw.fcfMarginPct !== null && raw.fcfMarginPct >= 10) {
    reasons.push(`Strong FCF Margin (${raw.fcfMarginPct.toFixed(1)}%)`);
  } else if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM < 0) {
    reasons.push(`Negative Free Cash Flow (${formatCompactCurrency(raw.freeCashFlowTTM)})`);
  }

  if (raw.debtToEbitda !== null && raw.debtToEbitda <= 1.8) {
    reasons.push(`Low Leverage (${raw.debtToEbitda.toFixed(1)}x Debt/EBITDA)`);
  } else if (raw.debtToEbitda !== null && raw.debtToEbitda >= 4.0) {
    reasons.push(`High Debt/EBITDA (${raw.debtToEbitda.toFixed(1)}x)`);
  }

  if (raw.peRatio !== null && raw.forwardPe !== null && raw.forwardPe < raw.peRatio) {
    reasons.push(`Fwd P/E Compression (${raw.forwardPe.toFixed(1)}x)`);
  } else if (raw.trailingEps !== null && raw.trailingEps <= 0) {
    reasons.push('Unprofitable (Negative EPS)');
  }

  if (raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct <= -1) {
    reasons.push(`Share Buybacks (${raw.shareDilutionYoYPct.toFixed(1)}% YoY)`);
  } else if (raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct >= 4) {
    reasons.push(`Heavy Dilution (+${raw.shareDilutionYoYPct.toFixed(1)}% YoY)`);
  }

  if (reasons.length === 0) {
    reasons.push(`${verdict}: Prof ${Math.round(categories.profitability.normalizedPct)} / Gr ${Math.round(categories.growth.normalizedPct)}`);
  }

  return reasons.slice(0, 4);
}

function buildDeterministicFundamentalThesis(
  raw: RawFundamentalPayload,
  bucket: IndustryBucket,
  bm: CategoryBenchmarks,
  overallScore: number,
  classification: FundamentalClassification,
  verdict: FundamentalVerdict,
  categories: FundamentalAnalysisResult['categories'],
  moatLabel: string
): FundamentalThesis {
  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const keyRisks: string[] = [];

  if (raw.roicPct !== null && raw.roicPct >= bm.roicGood) {
    strengths.push(`Strong capital efficiency with ROIC of ${raw.roicPct.toFixed(1)}% (above the ${bm.roicGood}% ${bm.label} benchmark).`);
  }
  if (raw.operatingMarginPct !== null && raw.operatingMarginPct >= bm.opMarginGood) {
    strengths.push(`High operating margin at ${raw.operatingMarginPct.toFixed(1)}% demonstrating pricing power and cost discipline.`);
  }
  if (raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct >= bm.revGrowthGood) {
    strengths.push(`Top-line momentum of +${raw.revenueGrowthYoYPct.toFixed(1)}% YoY paired with ${raw.epsGrowthYoYPct !== null ? `${raw.epsGrowthYoYPct.toFixed(1)}% EPS growth` : 'solid scale'}.`);
  }
  if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM > 0) {
    strengths.push(`Positive TTM Free Cash Flow of ${formatCompactCurrency(raw.freeCashFlowTTM)}${raw.fcfMarginPct !== null ? ` (${raw.fcfMarginPct.toFixed(1)}% FCF margin)` : ''}.`);
  }
  if (raw.netCash !== null && raw.netCash > 0) {
    strengths.push(`Net cash balance sheet surplus of ${formatCompactCurrency(raw.netCash)} provides ample downside cushion.`);
  }
  if (raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct <= -1) {
    strengths.push(`Shareholder-friendly capital return reducing share count by ${Math.abs(raw.shareDilutionYoYPct).toFixed(1)}% YoY.`);
  }

  if (raw.roicPct !== null && raw.roicPct < bm.roicWeak) {
    weaknesses.push(`Sub-par capital returns with ROIC at ${raw.roicPct.toFixed(1)}%, trailing industry peers.`);
  }
  if (raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct < bm.revGrowthWeak) {
    weaknesses.push(`Weak or contracting revenue growth (${raw.revenueGrowthYoYPct.toFixed(1)}% YoY).`);
  }
  if (raw.epsGrowthYoYPct !== null && raw.epsGrowthYoYPct < 0) {
    weaknesses.push(`Earnings contraction of ${raw.epsGrowthYoYPct.toFixed(1)}% YoY pressures near-term valuation support.`);
  }
  if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM < 0) {
    weaknesses.push(`Negative TTM Free Cash Flow (${formatCompactCurrency(raw.freeCashFlowTTM)}) increases external financing dependence.`);
  }
  if (!bm.bankExemptLeverage && raw.debtToEbitda !== null && raw.debtToEbitda > bm.maxSafeDebtToEbitda) {
    weaknesses.push(`Elevated Debt/EBITDA of ${raw.debtToEbitda.toFixed(2)}x exceeds the ${bm.maxSafeDebtToEbitda}x sector comfort limit.`);
  }
  if (raw.peRatio !== null && raw.peRatio > bm.peExpensive) {
    weaknesses.push(`Valuation multiple is demanding at ${raw.peRatio.toFixed(1)}x trailing P/E.`);
  }
  if (raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct >= 3.5) {
    weaknesses.push(`Notable equity dilution (+${raw.shareDilutionYoYPct.toFixed(1)}% YoY) erodes per-share compounding.`);
  }

  if (strengths.length === 0) {
    strengths.push(`Balanced operational footprint within ${bm.label} (${raw.companyName}).`);
  }
  if (weaknesses.length === 0) {
    weaknesses.push('Limited structural weaknesses flagged across core financial statements; monitor valuation sensitivity.');
  }

  const healthAssessment = bm.bankExemptLeverage
    ? `As a ${bm.label} business, balance-sheet quality centers on asset returns (ROA ${raw.roaPct !== null ? raw.roaPct.toFixed(2) + '%' : 'N/A'}), ROE (${raw.roePct !== null ? raw.roePct.toFixed(1) + '%' : 'N/A'}), and net income generation (${formatCompactCurrency(raw.netIncomeTTM)}).`
    : `Financial Health scores ${Math.round(categories.financialHealth.normalizedPct)}/100: Total Cash ${formatCompactCurrency(raw.totalCash)} vs Total Debt ${formatCompactCurrency(raw.totalDebt)}, Current Ratio ${raw.currentRatio !== null ? raw.currentRatio.toFixed(2) + 'x' : 'N/A'}, and Debt/EBITDA ${raw.debtToEbitda !== null ? raw.debtToEbitda.toFixed(2) + 'x' : 'N/A'}.`;

  const earningsSustainability =
    raw.freeCashFlowTTM !== null && raw.netIncomeTTM !== null && raw.netIncomeTTM > 0
      ? raw.freeCashFlowTTM >= raw.netIncomeTTM * 0.8
        ? `High-quality cash-backed earnings: Free Cash Flow (${formatCompactCurrency(raw.freeCashFlowTTM)}) converts >= 80% of Net Income (${formatCompactCurrency(raw.netIncomeTTM)}), backed by ${raw.earningsBeatCount !== null && raw.earningsTotalQuarters !== null ? `${raw.earningsBeatCount}/${raw.earningsTotalQuarters} quarterly EPS beats` : 'consistent margin execution'}.`
        : `Moderate earnings conversion: Free Cash Flow (${formatCompactCurrency(raw.freeCashFlowTTM)}) lags reported Net Income (${formatCompactCurrency(raw.netIncomeTTM)}), warranting attention to capex intensity and working capital.`
      : `Earnings sustainability requires caution as ${raw.netIncomeTTM !== null && raw.netIncomeTTM <= 0 ? 'GAAP net income is currently negative' : 'complete cash-flow history is developing'}.`;

  const valuationVerdict =
    raw.trailingEps !== null && raw.trailingEps <= 0
      ? `Trailing P/E is Not Meaningful (negative EPS). Investors must value on Price/Sales (${raw.priceToSales !== null ? raw.priceToSales.toFixed(2) + 'x' : 'N/A'}) and path to cash-flow breakeven.`
      : `Valuation scores ${Math.round(categories.valuation.normalizedPct)}/100 at ${raw.peRatio !== null ? `${raw.peRatio.toFixed(1)}x` : 'N/A'} P/E, ${raw.forwardPe !== null ? `${raw.forwardPe.toFixed(1)}x` : 'N/A'} Forward P/E, and ${raw.pegRatio !== null ? `${raw.pegRatio.toFixed(2)}x` : 'N/A'} PEG vs ${bm.label} norms.`;

  const competitiveAdvantage = `${moatLabel}: ${bm.label} gross margin stands at ${raw.grossMarginPct !== null ? `${raw.grossMarginPct.toFixed(1)}%` : 'N/A'} with operating margin of ${raw.operatingMarginPct !== null ? `${raw.operatingMarginPct.toFixed(1)}%` : 'N/A'} and 5Y revenue CAGR of ${raw.revenueCagr5YPct !== null ? `${raw.revenueCagr5YPct.toFixed(1)}%` : 'N/A'}.`;

  if (raw.peRatio !== null && raw.peRatio > bm.peExpensive) keyRisks.push('Multiple compression risk if top-line or margin growth decelerates.');
  if (!bm.bankExemptLeverage && raw.debtToEbitda !== null && raw.debtToEbitda > bm.maxSafeDebtToEbitda) keyRisks.push('Refinancing / interest-rate sensitivity from above-average leverage.');
  if (raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM < 0) keyRisks.push('Ongoing cash burn could trigger dilutive capital raises or debt issuance.');
  if (bucket === 'ENERGY_COMMODITIES' || bucket === 'SEMICONDUCTOR') keyRisks.push('Cyclical demand and commodity/inventory pricing swings.');
  if (keyRisks.length === 0) keyRisks.push('Macroeconomic slowdown, competitive margin pressure, and sector multiple repricing.');

  return {
    verdict,
    headline: `${raw.companyName} (${raw.symbol}) scores ${overallScore}/100 (${classification}) — ${verdict}.`,
    biggestStrengths: strengths.slice(0, 4),
    biggestWeaknesses: weaknesses.slice(0, 4),
    financialHealthAssessment: healthAssessment,
    earningsSustainability,
    valuationVerdict,
    competitiveAdvantage,
    keyRisks: keyRisks.slice(0, 4),
    source: 'fundamental-engine',
  };
}
