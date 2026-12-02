import {
  CategoryScoreDetail,
  CompetitiveAdvantageAnalysis,
  FundamentalAIExplanation,
  FundamentalAnalysisResult,
  FundamentalMetricField,
  FundamentalPeerComparison,
  FundamentalQualityClass,
  FundamentalVerdictClass,
  IndustryBenchmarkProfile,
  MetricSentiment,
  RawFundamentalData,
} from '../types/fundamental';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function formatCompactCurrency(val: number | null, currency = 'USD'): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const sym = currency === 'USD' ? '$' : `${currency} `;
  if (abs >= 1e12) return `${sign}${sym}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${sym}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${sym}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}${sym}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${sym}${abs.toFixed(0)}`;
}

function fmtPct(v: number | null, decimals = 1, signed = false): string {
  if (v === null || !Number.isFinite(v)) return 'N/A';
  const prefix = signed && v > 0 ? '+' : '';
  return `${prefix}${v.toFixed(decimals)}%`;
}

function fmtMultiple(v: number | null, suffix = 'x'): string {
  if (v === null || !Number.isFinite(v)) return 'N/A';
  return `${v.toFixed(2)}${suffix}`;
}

export function resolveIndustryProfile(
  sector: string | null,
  industry: string | null
): { profile: IndustryBenchmarkProfile; label: string } {
  const s = (sector || '').toLowerCase();
  const i = (industry || '').toLowerCase();

  if (
    i.includes('reit') ||
    s.includes('real estate') ||
    i.includes('real estate')
  ) {
    return { profile: 'REAL_ESTATE_REIT', label: 'Real Estate / REIT (FFO-Adjusted)' };
  }

  if (
    s.includes('financial') ||
    i.includes('bank') ||
    i.includes('insurance') ||
    i.includes('credit') ||
    i.includes('capital markets') ||
    i.includes('asset management')
  ) {
    return { profile: 'FINANCIAL_BANK', label: 'Financials & Banking (Capital-Adjusted)' };
  }

  if (
    i.includes('software') ||
    i.includes('internet content') ||
    i.includes('information tech')
  ) {
    return { profile: 'TECH_SOFTWARE', label: 'Software & Cloud Technology' };
  }

  if (
    s.includes('technology') ||
    i.includes('semiconductor') ||
    i.includes('hardware') ||
    i.includes('consumer electronics') ||
    i.includes('communication equipment')
  ) {
    return { profile: 'TECH_HARDWARE_SEMI', label: 'Semiconductors & Tech Hardware' };
  }

  if (
    s.includes('health') ||
    i.includes('biotech') ||
    i.includes('drug') ||
    i.includes('pharma') ||
    i.includes('medical') ||
    i.includes('diagnostics')
  ) {
    return { profile: 'HEALTHCARE_BIOTECH', label: 'Healthcare, Pharma & Biotech' };
  }

  if (
    s.includes('energy') ||
    s.includes('basic materials') ||
    s === 'materials' ||
    i.includes('oil') ||
    i.includes('gas') ||
    i.includes('mining') ||
    i.includes('chemical') ||
    i.includes('steel')
  ) {
    return { profile: 'ENERGY_MATERIALS', label: 'Energy & Basic Materials (Cyclical)' };
  }

  if (
    s.includes('utilities') ||
    i.includes('utilities') ||
    i.includes('telecom')
  ) {
    return { profile: 'UTILITIES_TELECOM', label: 'Utilities & Telecom (Income / Regulated)' };
  }

  if (
    s.includes('consumer defensive') ||
    s.includes('consumer staples') ||
    i.includes('household') ||
    i.includes('beverages') ||
    i.includes('packaged foods') ||
    i.includes('discount stores') ||
    i.includes('grocery')
  ) {
    return { profile: 'CONSUMER_DEFENSIVE', label: 'Consumer Defensive / Staples' };
  }

  if (
    s.includes('consumer cyclical') ||
    s.includes('consumer discretionary') ||
    s.includes('communication') ||
    i.includes('retail') ||
    i.includes('auto') ||
    i.includes('restaurant') ||
    i.includes('entertainment') ||
    i.includes('travel')
  ) {
    return { profile: 'CONSUMER_CYCLICAL_GROWTH', label: 'Consumer Cyclical & Media' };
  }

  if (
    s.includes('industrial') ||
    i.includes('aerospace') ||
    i.includes('machinery') ||
    i.includes('freight') ||
    i.includes('railroad') ||
    i.includes('defense')
  ) {
    return { profile: 'INDUSTRIALS', label: 'Industrials & Aerospace' };
  }

  return { profile: 'GENERAL', label: 'Broad Equities (General Benchmark)' };
}

interface BenchmarkCurve {
  poor: number;
  avg: number;
  good: number;
  excellent: number;
}

interface IndustryBenchmarks {
  grossMargin: BenchmarkCurve;
  operatingMargin: BenchmarkCurve;
  netMargin: BenchmarkCurve;
  roe: BenchmarkCurve;
  roa: BenchmarkCurve;
  roic: BenchmarkCurve;
  revGrowth: BenchmarkCurve;
  epsGrowth: BenchmarkCurve;
  fwdEpsGrowth: BenchmarkCurve;
  fcfGrowth: BenchmarkCurve;
  // Lower is better for debtToEquity, debtToEbitda, pe, forwardPe, peg, ps, pb, evEbitda, evFcf
  debtToEquity: BenchmarkCurve;
  debtToEbitda: BenchmarkCurve;
  currentRatio: BenchmarkCurve;
  interestCoverage: BenchmarkCurve;
  pe: BenchmarkCurve;
  forwardPe: BenchmarkCurve;
  peg: BenchmarkCurve;
  ps: BenchmarkCurve;
  pb: BenchmarkCurve;
  evEbitda: BenchmarkCurve;
  evFcf: BenchmarkCurve;
}

function buildBenchmarks(profile: IndustryBenchmarkProfile, isHighGrowth: boolean): IndustryBenchmarks {
  // Growth premium multiplier for valuation tolerances when company grows rapidly
  const gMult = isHighGrowth ? 1.35 : 1.0;

  switch (profile) {
    case 'TECH_SOFTWARE':
      return {
        grossMargin: { poor: 45, avg: 62, good: 74, excellent: 83 },
        operatingMargin: { poor: 0, avg: 14, good: 25, excellent: 36 },
        netMargin: { poor: -2, avg: 12, good: 22, excellent: 32 },
        roe: { poor: 4, avg: 14, good: 24, excellent: 38 },
        roa: { poor: 2, avg: 7, good: 13, excellent: 20 },
        roic: { poor: 4, avg: 12, good: 20, excellent: 32 },
        revGrowth: { poor: 2, avg: 10, good: 18, excellent: 30 },
        epsGrowth: { poor: 0, avg: 12, good: 22, excellent: 35 },
        fwdEpsGrowth: { poor: 3, avg: 12, good: 20, excellent: 32 },
        fcfGrowth: { poor: -5, avg: 10, good: 20, excellent: 35 },
        debtToEquity: { poor: 2.2, avg: 1.1, good: 0.5, excellent: 0.15 },
        debtToEbitda: { poor: 4.5, avg: 2.5, good: 1.2, excellent: 0.3 },
        currentRatio: { poor: 0.85, avg: 1.25, good: 1.8, excellent: 2.6 },
        interestCoverage: { poor: 2, avg: 6, good: 14, excellent: 30 },
        pe: { poor: 60 * gMult, avg: 36 * gMult, good: 24 * gMult, excellent: 16 * gMult },
        forwardPe: { poor: 48 * gMult, avg: 30 * gMult, good: 21 * gMult, excellent: 14 * gMult },
        peg: { poor: 3.2, avg: 2.0, good: 1.35, excellent: 0.85 },
        ps: { poor: 15 * gMult, avg: 8 * gMult, good: 4.5 * gMult, excellent: 2.5 * gMult },
        pb: { poor: 18, avg: 9, good: 5, excellent: 2.5 },
        evEbitda: { poor: 40 * gMult, avg: 24 * gMult, good: 16 * gMult, excellent: 10 * gMult },
        evFcf: { poor: 45 * gMult, avg: 28 * gMult, good: 19 * gMult, excellent: 12 * gMult },
      };

    case 'TECH_HARDWARE_SEMI':
      return {
        grossMargin: { poor: 30, avg: 44, good: 56, excellent: 68 },
        operatingMargin: { poor: 5, avg: 16, good: 26, excellent: 38 },
        netMargin: { poor: 3, avg: 13, good: 22, excellent: 32 },
        roe: { poor: 6, avg: 16, good: 26, excellent: 40 },
        roa: { poor: 3, avg: 9, good: 15, excellent: 24 },
        roic: { poor: 5, avg: 13, good: 22, excellent: 34 },
        revGrowth: { poor: 0, avg: 8, good: 16, excellent: 28 },
        epsGrowth: { poor: -2, avg: 10, good: 20, excellent: 34 },
        fwdEpsGrowth: { poor: 2, avg: 11, good: 20, excellent: 32 },
        fcfGrowth: { poor: -8, avg: 8, good: 18, excellent: 32 },
        debtToEquity: { poor: 2.0, avg: 1.0, good: 0.45, excellent: 0.15 },
        debtToEbitda: { poor: 4.0, avg: 2.2, good: 1.0, excellent: 0.3 },
        currentRatio: { poor: 0.9, avg: 1.35, good: 1.9, excellent: 2.8 },
        interestCoverage: { poor: 2.5, avg: 6, good: 15, excellent: 30 },
        pe: { poor: 48 * gMult, avg: 29 * gMult, good: 20 * gMult, excellent: 13 * gMult },
        forwardPe: { poor: 38 * gMult, avg: 24 * gMult, good: 17 * gMult, excellent: 12 * gMult },
        peg: { poor: 3.0, avg: 1.85, good: 1.25, excellent: 0.8 },
        ps: { poor: 12 * gMult, avg: 6 * gMult, good: 3.2 * gMult, excellent: 1.8 * gMult },
        pb: { poor: 14, avg: 6.5, good: 3.5, excellent: 1.8 },
        evEbitda: { poor: 32 * gMult, avg: 20 * gMult, good: 13 * gMult, excellent: 8.5 * gMult },
        evFcf: { poor: 38 * gMult, avg: 24 * gMult, good: 16 * gMult, excellent: 10 * gMult },
      };

    case 'FINANCIAL_BANK':
      return {
        grossMargin: { poor: 30, avg: 50, good: 65, excellent: 80 },
        operatingMargin: { poor: 12, avg: 24, good: 34, excellent: 44 },
        netMargin: { poor: 8, avg: 18, good: 26, excellent: 35 },
        roe: { poor: 6, avg: 11, good: 15, excellent: 20 },
        roa: { poor: 0.5, avg: 0.95, good: 1.3, excellent: 1.7 },
        roic: { poor: 4, avg: 8, good: 12, excellent: 16 },
        revGrowth: { poor: -2, avg: 4, good: 8, excellent: 14 },
        epsGrowth: { poor: -4, avg: 6, good: 12, excellent: 20 },
        fwdEpsGrowth: { poor: 0, avg: 6, good: 11, excellent: 17 },
        fcfGrowth: { poor: -5, avg: 5, good: 12, excellent: 20 },
        debtToEquity: { poor: 3.5, avg: 1.8, good: 1.0, excellent: 0.5 },
        debtToEbitda: { poor: 6, avg: 3.5, good: 2.0, excellent: 1.0 },
        currentRatio: { poor: 0.8, avg: 1.0, good: 1.2, excellent: 1.5 },
        interestCoverage: { poor: 1.5, avg: 3, good: 6, excellent: 10 },
        pe: { poor: 24, avg: 15, good: 11, excellent: 8 },
        forwardPe: { poor: 20, avg: 13.5, good: 10, excellent: 7.5 },
        peg: { poor: 2.6, avg: 1.7, good: 1.2, excellent: 0.8 },
        ps: { poor: 6, avg: 3.5, good: 2.2, excellent: 1.3 },
        pb: { poor: 2.8, avg: 1.6, good: 1.15, excellent: 0.85 },
        evEbitda: { poor: 20, avg: 13, good: 9, excellent: 6 },
        evFcf: { poor: 25, avg: 15, good: 10, excellent: 7 },
      };

    case 'REAL_ESTATE_REIT':
      return {
        grossMargin: { poor: 42, avg: 58, good: 70, excellent: 80 },
        operatingMargin: { poor: 15, avg: 28, good: 38, excellent: 50 },
        netMargin: { poor: 6, avg: 16, good: 26, excellent: 38 },
        roe: { poor: 3, avg: 7, good: 11, excellent: 16 },
        roa: { poor: 1.5, avg: 3.5, good: 5.5, excellent: 8 },
        roic: { poor: 3, avg: 5.5, good: 8, excellent: 11 },
        revGrowth: { poor: -1, avg: 4, good: 8, excellent: 14 },
        epsGrowth: { poor: -5, avg: 4, good: 9, excellent: 15 },
        fwdEpsGrowth: { poor: 0, avg: 5, good: 9, excellent: 14 },
        fcfGrowth: { poor: -5, avg: 4, good: 9, excellent: 16 },
        // REITs structurally carry higher debt backed by real property
        debtToEquity: { poor: 2.6, avg: 1.4, good: 0.8, excellent: 0.45 },
        debtToEbitda: { poor: 8.5, avg: 6.0, good: 4.5, excellent: 3.0 },
        currentRatio: { poor: 0.5, avg: 0.9, good: 1.4, excellent: 2.0 },
        interestCoverage: { poor: 1.6, avg: 3.0, good: 5.0, excellent: 8.0 },
        // P/FFO & EV/FFO will use these calibrated curves
        pe: { poor: 34, avg: 22, good: 16, excellent: 11 },
        forwardPe: { poor: 30, avg: 20, good: 15, excellent: 10.5 },
        peg: { poor: 3.4, avg: 2.3, good: 1.6, excellent: 1.0 },
        ps: { poor: 12, avg: 7.5, good: 4.8, excellent: 3.0 },
        pb: { poor: 3.6, avg: 2.1, good: 1.4, excellent: 0.9 },
        evEbitda: { poor: 28, avg: 19, good: 14, excellent: 10 },
        evFcf: { poor: 32, avg: 21, good: 15, excellent: 11 },
      };

    case 'HEALTHCARE_BIOTECH':
      return {
        grossMargin: { poor: 38, avg: 58, good: 72, excellent: 82 },
        operatingMargin: { poor: 0, avg: 15, good: 26, excellent: 36 },
        netMargin: { poor: -3, avg: 11, good: 20, excellent: 29 },
        roe: { poor: 4, avg: 14, good: 24, excellent: 36 },
        roa: { poor: 2, avg: 7, good: 12, excellent: 19 },
        roic: { poor: 4, avg: 11, good: 18, excellent: 28 },
        revGrowth: { poor: 0, avg: 7, good: 14, excellent: 25 },
        epsGrowth: { poor: -3, avg: 9, good: 17, excellent: 28 },
        fwdEpsGrowth: { poor: 2, avg: 10, good: 18, excellent: 28 },
        fcfGrowth: { poor: -6, avg: 7, good: 16, excellent: 28 },
        debtToEquity: { poor: 2.4, avg: 1.2, good: 0.6, excellent: 0.2 },
        debtToEbitda: { poor: 4.5, avg: 2.6, good: 1.4, excellent: 0.4 },
        currentRatio: { poor: 0.9, avg: 1.4, good: 2.0, excellent: 3.0 },
        interestCoverage: { poor: 2.2, avg: 6, good: 14, excellent: 28 },
        pe: { poor: 44 * gMult, avg: 26 * gMult, good: 18 * gMult, excellent: 12 * gMult },
        forwardPe: { poor: 36 * gMult, avg: 22 * gMult, good: 15 * gMult, excellent: 10.5 * gMult },
        peg: { poor: 3.0, avg: 1.9, good: 1.3, excellent: 0.85 },
        ps: { poor: 10 * gMult, avg: 5.2 * gMult, good: 3.0 * gMult, excellent: 1.6 * gMult },
        pb: { poor: 10, avg: 5, good: 2.8, excellent: 1.5 },
        evEbitda: { poor: 28 * gMult, avg: 17 * gMult, good: 12 * gMult, excellent: 8 * gMult },
        evFcf: { poor: 35 * gMult, avg: 22 * gMult, good: 15 * gMult, excellent: 10 * gMult },
      };

    case 'ENERGY_MATERIALS':
      return {
        grossMargin: { poor: 18, avg: 30, good: 42, excellent: 55 },
        operatingMargin: { poor: 4, avg: 13, good: 22, excellent: 32 },
        netMargin: { poor: 2, avg: 9, good: 16, excellent: 24 },
        roe: { poor: 4, avg: 12, good: 19, excellent: 28 },
        roa: { poor: 2, avg: 6, good: 11, excellent: 16 },
        roic: { poor: 3, avg: 9, good: 15, excellent: 23 },
        revGrowth: { poor: -6, avg: 3, good: 9, excellent: 18 },
        epsGrowth: { poor: -10, avg: 5, good: 14, excellent: 25 },
        fwdEpsGrowth: { poor: -5, avg: 5, good: 12, excellent: 22 },
        fcfGrowth: { poor: -12, avg: 5, good: 15, excellent: 28 },
        debtToEquity: { poor: 1.8, avg: 0.9, good: 0.45, excellent: 0.2 },
        debtToEbitda: { poor: 3.6, avg: 2.0, good: 1.0, excellent: 0.35 },
        currentRatio: { poor: 0.85, avg: 1.25, good: 1.7, excellent: 2.4 },
        interestCoverage: { poor: 2.5, avg: 6, good: 12, excellent: 25 },
        pe: { poor: 26, avg: 15, good: 10.5, excellent: 7.5 },
        forwardPe: { poor: 22, avg: 14, good: 10, excellent: 7 },
        peg: { poor: 2.8, avg: 1.7, good: 1.15, excellent: 0.75 },
        ps: { poor: 3.5, avg: 1.8, good: 1.0, excellent: 0.6 },
        pb: { poor: 3.5, avg: 2.0, good: 1.3, excellent: 0.85 },
        evEbitda: { poor: 14, avg: 8.5, good: 5.8, excellent: 3.8 },
        evFcf: { poor: 24, avg: 14, good: 9.5, excellent: 6.5 },
      };

    case 'UTILITIES_TELECOM':
      return {
        grossMargin: { poor: 28, avg: 44, good: 58, excellent: 72 },
        operatingMargin: { poor: 10, avg: 20, good: 28, excellent: 36 },
        netMargin: { poor: 4, avg: 11, good: 17, excellent: 24 },
        roe: { poor: 5, avg: 10, good: 14, excellent: 19 },
        roa: { poor: 1.5, avg: 3.5, good: 5.5, excellent: 8 },
        roic: { poor: 3, avg: 5.5, good: 8, excellent: 11 },
        revGrowth: { poor: -1, avg: 3, good: 6.5, excellent: 11 },
        epsGrowth: { poor: -2, avg: 4.5, good: 8.5, excellent: 14 },
        fwdEpsGrowth: { poor: 1, avg: 5.5, good: 9, excellent: 13 },
        fcfGrowth: { poor: -6, avg: 4, good: 9, excellent: 16 },
        debtToEquity: { poor: 2.8, avg: 1.6, good: 1.0, excellent: 0.55 },
        debtToEbitda: { poor: 6.8, avg: 4.8, good: 3.3, excellent: 2.0 },
        currentRatio: { poor: 0.6, avg: 0.95, good: 1.3, excellent: 1.8 },
        interestCoverage: { poor: 1.8, avg: 3.4, good: 5.5, excellent: 9 },
        pe: { poor: 28, avg: 19, good: 14.5, excellent: 11 },
        forwardPe: { poor: 24, avg: 17, good: 13.5, excellent: 10.5 },
        peg: { poor: 3.4, avg: 2.4, good: 1.7, excellent: 1.1 },
        ps: { poor: 4.5, avg: 2.6, good: 1.6, excellent: 1.0 },
        pb: { poor: 3.2, avg: 1.9, good: 1.3, excellent: 0.9 },
        evEbitda: { poor: 16, avg: 11.5, good: 8.5, excellent: 6.0 },
        evFcf: { poor: 30, avg: 20, good: 14, excellent: 9.5 },
      };

    case 'CONSUMER_DEFENSIVE':
      return {
        grossMargin: { poor: 24, avg: 38, good: 50, excellent: 62 },
        operatingMargin: { poor: 6, avg: 14, good: 21, excellent: 29 },
        netMargin: { poor: 3, avg: 9, good: 15, excellent: 22 },
        roe: { poor: 8, avg: 18, good: 28, excellent: 40 },
        roa: { poor: 3, avg: 8, good: 13, excellent: 19 },
        roic: { poor: 6, avg: 13, good: 20, excellent: 28 },
        revGrowth: { poor: 0, avg: 4, good: 8, excellent: 13 },
        epsGrowth: { poor: 0, avg: 6, good: 11, excellent: 18 },
        fwdEpsGrowth: { poor: 2, avg: 6.5, good: 11, excellent: 16 },
        fcfGrowth: { poor: -4, avg: 5, good: 11, excellent: 18 },
        debtToEquity: { poor: 2.5, avg: 1.3, good: 0.7, excellent: 0.3 },
        debtToEbitda: { poor: 4.4, avg: 2.6, good: 1.5, excellent: 0.6 },
        currentRatio: { poor: 0.75, avg: 1.1, good: 1.55, excellent: 2.2 },
        interestCoverage: { poor: 2.5, avg: 6.5, good: 13, excellent: 25 },
        pe: { poor: 34, avg: 23, good: 17, excellent: 12.5 },
        forwardPe: { poor: 30, avg: 21, good: 16, excellent: 11.5 },
        peg: { poor: 3.5, avg: 2.4, good: 1.7, excellent: 1.1 },
        ps: { poor: 5.5, avg: 3.0, good: 1.7, excellent: 0.9 },
        pb: { poor: 10, avg: 5.2, good: 2.8, excellent: 1.5 },
        evEbitda: { poor: 22, avg: 15, good: 11, excellent: 7.5 },
        evFcf: { poor: 32, avg: 22, good: 16, excellent: 11 },
      };

    case 'INDUSTRIALS':
      return {
        grossMargin: { poor: 20, avg: 31, good: 42, excellent: 54 },
        operatingMargin: { poor: 5, avg: 13, good: 20, excellent: 28 },
        netMargin: { poor: 2.5, avg: 9, good: 15, excellent: 22 },
        roe: { poor: 6, avg: 15, good: 24, excellent: 35 },
        roa: { poor: 2.5, avg: 7, good: 11, excellent: 17 },
        roic: { poor: 5, avg: 11, good: 18, excellent: 26 },
        revGrowth: { poor: -1, avg: 5, good: 10, excellent: 18 },
        epsGrowth: { poor: -2, avg: 8, good: 15, excellent: 25 },
        fwdEpsGrowth: { poor: 2, avg: 9, good: 15, excellent: 23 },
        fcfGrowth: { poor: -6, avg: 6, good: 14, excellent: 24 },
        debtToEquity: { poor: 2.3, avg: 1.2, good: 0.65, excellent: 0.25 },
        debtToEbitda: { poor: 4.2, avg: 2.5, good: 1.4, excellent: 0.5 },
        currentRatio: { poor: 0.85, avg: 1.25, good: 1.75, excellent: 2.5 },
        interestCoverage: { poor: 2.5, avg: 6, good: 13, excellent: 25 },
        pe: { poor: 34 * gMult, avg: 22 * gMult, good: 16 * gMult, excellent: 11.5 * gMult },
        forwardPe: { poor: 30 * gMult, avg: 19 * gMult, good: 14.5 * gMult, excellent: 10.5 * gMult },
        peg: { poor: 2.9, avg: 1.9, good: 1.3, excellent: 0.85 },
        ps: { poor: 5.5, avg: 2.8, good: 1.6, excellent: 0.9 },
        pb: { poor: 8.5, avg: 4.5, good: 2.4, excellent: 1.3 },
        evEbitda: { poor: 22 * gMult, avg: 14.5 * gMult, good: 10.5 * gMult, excellent: 7 * gMult },
        evFcf: { poor: 32 * gMult, avg: 20 * gMult, good: 14 * gMult, excellent: 9.5 * gMult },
      };

    case 'CONSUMER_CYCLICAL_GROWTH':
    case 'GENERAL':
    default:
      return {
        grossMargin: { poor: 22, avg: 36, good: 48, excellent: 62 },
        operatingMargin: { poor: 4, avg: 13, good: 21, excellent: 30 },
        netMargin: { poor: 2, avg: 9, good: 16, excellent: 24 },
        roe: { poor: 5, avg: 14, good: 23, excellent: 35 },
        roa: { poor: 2, avg: 6.5, good: 11, excellent: 17 },
        roic: { poor: 4, avg: 11, good: 18, excellent: 27 },
        revGrowth: { poor: 0, avg: 7, good: 14, excellent: 24 },
        epsGrowth: { poor: -2, avg: 9, good: 17, excellent: 28 },
        fwdEpsGrowth: { poor: 2, avg: 10, good: 17, excellent: 27 },
        fcfGrowth: { poor: -6, avg: 7, good: 16, excellent: 28 },
        debtToEquity: { poor: 2.3, avg: 1.2, good: 0.6, excellent: 0.2 },
        debtToEbitda: { poor: 4.3, avg: 2.5, good: 1.3, excellent: 0.4 },
        currentRatio: { poor: 0.85, avg: 1.25, good: 1.75, excellent: 2.5 },
        interestCoverage: { poor: 2.2, avg: 6, good: 13, excellent: 26 },
        pe: { poor: 38 * gMult, avg: 23 * gMult, good: 16.5 * gMult, excellent: 11.5 * gMult },
        forwardPe: { poor: 32 * gMult, avg: 20 * gMult, good: 14.5 * gMult, excellent: 10 * gMult },
        peg: { poor: 2.9, avg: 1.9, good: 1.3, excellent: 0.85 },
        ps: { poor: 7.5 * gMult, avg: 3.6 * gMult, good: 2.0 * gMult, excellent: 1.0 * gMult },
        pb: { poor: 9.5, avg: 4.8, good: 2.5, excellent: 1.4 },
        evEbitda: { poor: 25 * gMult, avg: 15.5 * gMult, good: 11 * gMult, excellent: 7.5 * gMult },
        evFcf: { poor: 35 * gMult, avg: 22 * gMult, good: 15 * gMult, excellent: 10 * gMult },
      };
  }
}

function scoreHigherBetter(val: number | null, curve: BenchmarkCurve): { score01: number; sentiment: MetricSentiment } {
  if (val === null || !Number.isFinite(val)) return { score01: 0, sentiment: 'unavailable' };
  if (val <= curve.poor) {
    const below = Math.max(0, 0.22 * Math.exp((val - curve.poor) / Math.max(10, Math.abs(curve.avg - curve.poor))));
    return { score01: clamp(below, 0, 0.22), sentiment: 'weak' };
  }
  if (val <= curve.avg) {
    const t = (val - curve.poor) / Math.max(1e-6, curve.avg - curve.poor);
    return { score01: 0.22 + t * 0.33, sentiment: t < 0.45 ? 'weak' : 'average' };
  }
  if (val <= curve.good) {
    const t = (val - curve.avg) / Math.max(1e-6, curve.good - curve.avg);
    return { score01: 0.55 + t * 0.25, sentiment: t >= 0.55 ? 'strong' : 'average' };
  }
  if (val <= curve.excellent) {
    const t = (val - curve.good) / Math.max(1e-6, curve.excellent - curve.good);
    return { score01: 0.80 + t * 0.20, sentiment: 'strong' };
  }
  return { score01: 1.0, sentiment: 'strong' };
}

function scoreLowerBetter(val: number | null, curve: BenchmarkCurve): { score01: number; sentiment: MetricSentiment } {
  if (val === null || !Number.isFinite(val)) return { score01: 0, sentiment: 'unavailable' };
  if (val <= 0) return { score01: 0, sentiment: 'unavailable' };
  if (val <= curve.excellent) return { score01: 1.0, sentiment: 'strong' };
  if (val <= curve.good) {
    const t = (curve.good - val) / Math.max(1e-6, curve.good - curve.excellent);
    return { score01: 0.80 + t * 0.20, sentiment: 'strong' };
  }
  if (val <= curve.avg) {
    const t = (curve.avg - val) / Math.max(1e-6, curve.avg - curve.good);
    return { score01: 0.55 + t * 0.25, sentiment: t >= 0.5 ? 'strong' : 'average' };
  }
  if (val <= curve.poor) {
    const t = (curve.poor - val) / Math.max(1e-6, curve.poor - curve.avg);
    return { score01: 0.20 + t * 0.35, sentiment: t < 0.45 ? 'weak' : 'average' };
  }
  const excess = (val - curve.poor) / Math.max(1, curve.poor);
  return { score01: clamp(0.20 * Math.exp(-excess * 1.5), 0.02, 0.20), sentiment: 'weak' };
}

function scoreLowerBetterNonNegative(val: number | null, curve: BenchmarkCurve): { score01: number; sentiment: MetricSentiment } {
  if (val === null || !Number.isFinite(val)) return { score01: 0, sentiment: 'unavailable' };
  if (val <= curve.excellent) return { score01: 1.0, sentiment: 'strong' };
  return scoreLowerBetter(val, curve);
}

interface WeightedMetricInput {
  field: FundamentalMetricField;
  weight: number;
  score01: number;
  applicable: boolean;
}

function aggregateCategory(
  inputs: WeightedMetricInput[],
  maxScore: number,
  categoryName: string,
  missingMetrics: string[]
): CategoryScoreDetail {
  const applicable = inputs.filter((i) => i.applicable);
  let usedWeight = 0;
  let weightedSum = 0;
  let metricsUsed = 0;

  for (const item of applicable) {
    if (item.field.sentiment === 'unavailable') {
      missingMetrics.push(`${categoryName}: ${item.field.label}`);
      continue;
    }
    metricsUsed++;
    usedWeight += item.weight;
    weightedSum += item.score01 * item.weight;
  }

  const ratio = usedWeight > 0 ? weightedSum / usedWeight : 0.42;
  const score = round1(clamp(ratio * maxScore, 0, maxScore));
  const pct = round1((score / maxScore) * 100);

  const summary =
    metricsUsed === 0
      ? `Insufficient reported data for ${categoryName.toLowerCase()}; neutral baseline applied.`
      : pct >= 78
      ? `Strong ${categoryName.toLowerCase()} across ${metricsUsed}/${applicable.length} benchmarked metrics.`
      : pct >= 55
      ? `Solid to mixed ${categoryName.toLowerCase()} relative to sector peers.`
      : `Below-benchmark ${categoryName.toLowerCase()} dragging overall score.`;

  return {
    score,
    maxScore,
    pct,
    metricsUsed,
    metricsTotal: applicable.length,
    summary,
  };
}

export function classifyFundamentalScore(score: number): FundamentalQualityClass {
  if (score >= 90) return 'Exceptional';
  if (score >= 80) return 'Excellent';
  if (score >= 70) return 'Good';
  if (score >= 60) return 'Average';
  if (score >= 40) return 'Weak';
  return 'Very weak';
}

function computeStdDev(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function evaluateCompetitiveAdvantage(
  raw: RawFundamentalData,
  profile: IndustryBenchmarkProfile
): CompetitiveAdvantageAnalysis {
  const gmSeries = raw.annualHistory
    .map((a) => a.grossMarginPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const roicSeries = raw.annualHistory
    .map((a) => a.roicPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const revSeries = raw.annualHistory
    .filter((a) => a.revenue !== null && a.revenue > 0)
    .map((a) => ({ year: a.fiscalYear, rev: a.revenue as number }));

  const gmStd = computeStdDev(gmSeries);
  const gmAvg = gmSeries.length > 0 ? gmSeries.reduce((a, b) => a + b, 0) / gmSeries.length : null;
  let gmConsistencyScore: number | null = null;
  if (gmStd !== null && gmAvg !== null && profile !== 'FINANCIAL_BANK') {
    const stability = clamp(100 - gmStd * 8, 10, 100);
    const levelBonus = gmAvg >= 55 ? 10 : gmAvg >= 35 ? 4 : -10;
    gmConsistencyScore = round1(clamp(stability + levelBonus, 0, 100));
  }

  const roicAvg = roicSeries.length > 0 ? roicSeries.reduce((a, b) => a + b, 0) / roicSeries.length : raw.roicPct;
  const roicStd = computeStdDev(roicSeries);
  let roicConsistencyScore: number | null = null;
  if (roicAvg !== null) {
    const base = clamp(((roicAvg - 2) / 22) * 80, 0, 85);
    const volPenalty = roicStd !== null ? clamp(roicStd * 1.5, 0, 25) : 5;
    roicConsistencyScore = round1(clamp(base + 15 - volPenalty, 0, 100));
  }

  let positiveRevYears: number | null = null;
  let revenueStabilityScore: number | null = null;
  if (revSeries.length >= 2) {
    let pos = 0;
    const transitions = revSeries.length - 1;
    for (let i = 1; i < revSeries.length; i++) {
      if (revSeries[i].rev > revSeries[i - 1].rev) pos++;
    }
    positiveRevYears = pos;
    revenueStabilityScore = round1((pos / transitions) * 100);
  }

  let marketShareTrend = 'Insufficient multi-year revenue history to infer market share trajectory.';
  if (raw.revenueCagr5yPct !== null) {
    const spanLabel = `${raw.revenueCagrYears ?? 3}Y`;
    if (raw.revenueCagr5yPct >= 14) {
      marketShareTrend = `Expanding share proxy: ${spanLabel} revenue CAGR of +${raw.revenueCagr5yPct.toFixed(1)}% materially outpaces typical GDP/sector baselines.`;
    } else if (raw.revenueCagr5yPct >= 4) {
      marketShareTrend = `Steady to modest share defense: ${spanLabel} revenue CAGR of +${raw.revenueCagr5yPct.toFixed(1)}% reflects durable demand.`;
    } else if (raw.revenueCagr5yPct >= 0) {
      marketShareTrend = `Mature / flat positioning: ${spanLabel} revenue CAGR of +${raw.revenueCagr5yPct.toFixed(1)}% suggests limited share expansion.`;
    } else {
      marketShareTrend = `Share / demand pressure: ${spanLabel} revenue CAGR of ${raw.revenueCagr5yPct.toFixed(1)}% indicates top-line contraction.`;
    }
  } else if (raw.revenueGrowthYoYPct !== null) {
    marketShareTrend = `Latest YoY revenue growth is ${fmtPct(raw.revenueGrowthYoYPct, 1, true)} (multi-year CAGR unavailable).`;
  }

  const customerConcentration =
    'Not disclosed in structured XBRL/Yahoo financial feeds (requires manual 10-K Segment/Customer footnote review for >10% single-customer dependency).';

  const signals: number[] = [];
  if (gmConsistencyScore !== null) signals.push(gmConsistencyScore);
  if (roicConsistencyScore !== null) signals.push(roicConsistencyScore);
  if (revenueStabilityScore !== null) signals.push(revenueStabilityScore);

  const avgMoatSignal = signals.length > 0 ? signals.reduce((a, b) => a + b, 0) / signals.length : null;
  const moatRating: CompetitiveAdvantageAnalysis['moatRating'] =
    avgMoatSignal === null
      ? 'Insufficient Data'
      : avgMoatSignal >= 75 && (roicAvg === null || roicAvg >= 14)
      ? 'Wide'
      : avgMoatSignal >= 52
      ? 'Narrow'
      : 'Weak / None';

  const competitivePositioning =
    moatRating === 'Wide'
      ? `Strong economic moat evidence: durable margins${gmAvg !== null ? ` (${gmAvg.toFixed(1)}% avg gross margin)` : ''} and high returns on capital${roicAvg !== null ? ` (${roicAvg.toFixed(1)}% avg ROIC)` : ''} with resilient top-line execution.`
      : moatRating === 'Narrow'
      ? `Moderate competitive positioning: selective pricing power or scale advantages, though margins or capital returns show cyclical sensitivity.`
      : moatRating === 'Weak / None'
      ? `Limited moat protection: compressed margins, low/negative ROIC, or inconsistent multi-year revenue execution.`
      : `Historical statement coverage is too sparse to classify moat durability reliably.`;

  return {
    grossMarginConsistencyScore: gmConsistencyScore,
    grossMarginStdDevPct: gmStd !== null ? round1(gmStd) : null,
    roicConsistencyScore,
    roicAvgPct: roicAvg !== null ? round1(roicAvg) : null,
    revenueStabilityScore,
    revenueGrowthYearsPositive: positiveRevYears,
    revenueYearsObserved: revSeries.length,
    marketShareTrend,
    customerConcentration,
    competitivePositioning,
    moatRating,
  };
}

function buildMetric(
  key: string,
  label: string,
  value: number | null,
  formatted: string,
  sentiment: MetricSentiment,
  basis: FundamentalMetricField['basis'],
  note?: string,
  unavailableReason?: string
): FundamentalMetricField {
  return {
    key,
    label,
    value,
    formatted,
    sentiment,
    basis,
    note,
    unavailableReason: sentiment === 'unavailable' ? unavailableReason || 'Not reported by data source' : undefined,
  };
}

export function analyzeFundamentals(
  raw: RawFundamentalData,
  peers: FundamentalPeerComparison[] = []
): FundamentalAnalysisResult {
  const { profile, label: benchmarkLabel } = resolveIndustryProfile(raw.sector, raw.industry);
  const isBank = profile === 'FINANCIAL_BANK';
  const isReit = profile === 'REAL_ESTATE_REIT';

  const growthAnchor = raw.revenueGrowthYoYPct ?? raw.forwardEpsGrowthPct ?? raw.epsGrowthYoYPct ?? 0;
  const isHighGrowth = growthAnchor >= 16;
  const b = buildBenchmarks(profile, isHighGrowth);
  const missingMetrics: string[] = [];

  // --- A. PROFITABILITY (25 points) ---
  const roeEval = scoreHigherBetter(raw.roePct, b.roe);
  const roaEval = scoreHigherBetter(raw.roaPct, b.roa);
  const roicEval = scoreHigherBetter(raw.roicPct, b.roic);
  const gmEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreHigherBetter(raw.grossMarginPct, b.grossMargin);
  const omEval = scoreHigherBetter(raw.operatingMarginPct, b.operatingMargin);
  const nmEval = scoreHigherBetter(raw.netMarginPct, b.netMargin);
  const ebitdaMEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreHigherBetter(raw.ebitdaMarginPct, b.operatingMargin);

  const profitabilityInputs: WeightedMetricInput[] = [
    {
      field: buildMetric('roic', 'ROIC', raw.roicPct, fmtPct(raw.roicPct), roicEval.sentiment, 'derived', 'NOPAT / Invested Capital'),
      weight: isBank ? 0.1 : 0.24,
      score01: roicEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric('roe', 'ROE', raw.roePct, fmtPct(raw.roePct), roeEval.sentiment, 'trailing', 'Return on Equity'),
      weight: isBank ? 0.34 : 0.14,
      score01: roeEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('roa', 'ROA', raw.roaPct, fmtPct(raw.roaPct), roaEval.sentiment, 'trailing', 'Return on Assets'),
      weight: isBank ? 0.28 : 0.10,
      score01: roaEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'grossMargin',
        'Gross Margin',
        isBank ? null : raw.grossMarginPct,
        isBank ? 'N/A (Bank)' : fmtPct(raw.grossMarginPct),
        gmEval.sentiment,
        'trailing',
        isBank ? 'Banks do not report GAAP gross profit' : undefined,
        isBank ? 'Not applicable to banking/financial institutions' : undefined
      ),
      weight: 0.16,
      score01: gmEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric('operatingMargin', 'Operating Margin', raw.operatingMarginPct, fmtPct(raw.operatingMarginPct), omEval.sentiment, 'trailing'),
      weight: isBank ? 0.14 : 0.18,
      score01: omEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('netMargin', 'Net Profit Margin', raw.netMarginPct, fmtPct(raw.netMarginPct), nmEval.sentiment, 'trailing'),
      weight: isBank ? 0.24 : 0.12,
      score01: nmEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'ebitdaMargin',
        'EBITDA Margin',
        isBank ? null : raw.ebitdaMarginPct,
        isBank ? 'N/A (Bank)' : fmtPct(raw.ebitdaMarginPct),
        ebitdaMEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'Not applicable to banking institutions' : undefined
      ),
      weight: 0.06,
      score01: ebitdaMEval.score01,
      applicable: !isBank,
    },
  ];
  const profitabilityCat = aggregateCategory(profitabilityInputs, 25, 'Profitability', missingMetrics);

  // --- B. GROWTH (25 points) ---
  const revYoyEval = scoreHigherBetter(raw.revenueGrowthYoYPct, b.revGrowth);
  const revCagrEval = scoreHigherBetter(raw.revenueCagr5yPct, b.revGrowth);
  const epsYoyEval = scoreHigherBetter(raw.epsGrowthYoYPct, b.epsGrowth);
  const eps5yEval = scoreHigherBetter(raw.epsGrowth5yPct, b.epsGrowth);
  const fwdEpsEval = scoreHigherBetter(raw.forwardEpsGrowthPct, b.fwdEpsGrowth);
  const fcfGrEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreHigherBetter(raw.fcfGrowthYoYPct, b.fcfGrowth);

  const avgSurprise =
    raw.earningsSurprises.length > 0
      ? raw.earningsSurprises.reduce((acc, s) => acc + (s.surprisePct ?? 0), 0) / raw.earningsSurprises.length
      : null;
  const surpriseEval = scoreHigherBetter(avgSurprise, { poor: -5, avg: 1, good: 5, excellent: 12 });

  const cagrLabel = raw.revenueCagrYears && raw.revenueCagrYears < 5
    ? `Revenue CAGR (${raw.revenueCagrYears}Y avail.)`
    : 'Revenue CAGR (5Y)';
  const eps5Label = raw.epsGrowthYears && raw.epsGrowthYears < 5
    ? `EPS CAGR (${raw.epsGrowthYears}Y avail.)`
    : 'EPS Growth (5Y CAGR)';

  const growthInputs: WeightedMetricInput[] = [
    {
      field: buildMetric('revGrowthYoY', 'Revenue Growth YoY', raw.revenueGrowthYoYPct, fmtPct(raw.revenueGrowthYoYPct, 1, true), revYoyEval.sentiment, 'trailing'),
      weight: 0.22,
      score01: revYoyEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('revCagr5y', cagrLabel, raw.revenueCagr5yPct, fmtPct(raw.revenueCagr5yPct, 1, true), revCagrEval.sentiment, 'historical', raw.revenueCagrYears ? `Computed over ${raw.revenueCagrYears} annual periods` : undefined),
      weight: 0.18,
      score01: revCagrEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('epsGrowthYoY', 'EPS Growth YoY', raw.epsGrowthYoYPct, fmtPct(raw.epsGrowthYoYPct, 1, true), epsYoyEval.sentiment, 'trailing'),
      weight: 0.18,
      score01: epsYoyEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('epsGrowth5y', eps5Label, raw.epsGrowth5yPct, fmtPct(raw.epsGrowth5yPct, 1, true), eps5yEval.sentiment, 'historical'),
      weight: 0.14,
      score01: eps5yEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('forwardEpsGrowth', 'Forward EPS Growth (Est.)', raw.forwardEpsGrowthPct, fmtPct(raw.forwardEpsGrowthPct, 1, true), fwdEpsEval.sentiment, 'forward', 'Consensus +1Y analyst estimate'),
      weight: 0.14,
      score01: fwdEpsEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'fcfGrowthYoY',
        'Free Cash Flow Growth YoY',
        isBank ? null : raw.fcfGrowthYoYPct,
        isBank ? 'N/A (Bank)' : fmtPct(raw.fcfGrowthYoYPct, 1, true),
        fcfGrEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'FCF not standard for banking institutions' : undefined
      ),
      weight: 0.08,
      score01: fcfGrEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric('earningsSurprises', 'Avg Earnings Surprise (4Q)', avgSurprise, fmtPct(avgSurprise, 1, true), surpriseEval.sentiment, 'historical', raw.earningsSurprises.length > 0 ? `Across ${raw.earningsSurprises.length} recent quarters` : undefined),
      weight: 0.06,
      score01: surpriseEval.score01,
      applicable: true,
    },
  ];
  const growthCat = aggregateCategory(growthInputs, 25, 'Growth', missingMetrics);

  // --- C. FINANCIAL HEALTH (20 points) ---
  const deEval = scoreLowerBetterNonNegative(raw.debtToEquityRatio, b.debtToEquity);
  const dEbitdaEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreLowerBetterNonNegative(raw.debtToEbitda, b.debtToEbitda);
  const crEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreHigherBetter(raw.currentRatio, b.currentRatio);
  const qrEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreHigherBetter(raw.quickRatio, { poor: b.currentRatio.poor * 0.75, avg: b.currentRatio.avg * 0.75, good: b.currentRatio.good * 0.75, excellent: b.currentRatio.excellent * 0.75 });
  const icEval = scoreHigherBetter(raw.interestCoverage, b.interestCoverage);
  const ctdEval =
    raw.totalDebt === 0 && raw.totalCash !== null && raw.totalCash > 0
      ? { score01: 1.0, sentiment: 'strong' as MetricSentiment }
      : scoreHigherBetter(raw.cashToDebtRatio, { poor: 0.12, avg: 0.35, good: 0.75, excellent: 1.5 });

  const fcfPositiveEval: { score01: number; sentiment: MetricSentiment } = isBank
    ? { score01: 0, sentiment: 'unavailable' }
    : raw.freeCashFlow === null
    ? { score01: 0, sentiment: 'unavailable' }
    : raw.freeCashFlow > 0
    ? raw.totalRevenue && raw.totalRevenue > 0
      ? scoreHigherBetter((raw.freeCashFlow / raw.totalRevenue) * 100, { poor: 1, avg: 7, good: 14, excellent: 24 })
      : { score01: 0.78, sentiment: 'strong' }
    : { score01: 0.08, sentiment: 'weak' };

  const eqAssetsEval = scoreHigherBetter(raw.equityToAssetsPct, { poor: 5.5, avg: 8.5, good: 11, excellent: 14 });

  const healthInputs: WeightedMetricInput[] = [
    {
      field: buildMetric('debtToEquity', 'Debt-to-Equity', raw.debtToEquityRatio, fmtMultiple(raw.debtToEquityRatio), deEval.sentiment, 'point-in-time'),
      weight: isBank ? 0.20 : 0.16,
      score01: deEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'debtToEbitda',
        'Debt / EBITDA',
        isBank ? null : raw.debtToEbitda,
        isBank ? 'N/A (Bank)' : raw.ebitda !== null && raw.ebitda <= 0 ? 'Negative EBITDA' : fmtMultiple(raw.debtToEbitda),
        isBank
          ? 'unavailable'
          : raw.ebitda !== null && raw.ebitda <= 0 && raw.totalDebt && raw.totalDebt > 0
          ? 'weak'
          : dEbitdaEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'Not applicable to banks' : raw.ebitda !== null && raw.ebitda <= 0 ? 'Negative EBITDA' : undefined
      ),
      weight: 0.20,
      score01: !isBank && raw.ebitda !== null && raw.ebitda <= 0 && raw.totalDebt && raw.totalDebt > 0 ? 0.05 : dEbitdaEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric(
        'currentRatio',
        'Current Ratio',
        isBank ? null : raw.currentRatio,
        isBank ? 'N/A (Bank)' : fmtMultiple(raw.currentRatio),
        crEval.sentiment,
        'point-in-time',
        undefined,
        isBank ? 'Deposits distort traditional current ratio' : undefined
      ),
      weight: 0.14,
      score01: crEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric(
        'quickRatio',
        'Quick Ratio',
        isBank ? null : raw.quickRatio,
        isBank ? 'N/A (Bank)' : fmtMultiple(raw.quickRatio),
        qrEval.sentiment,
        'point-in-time',
        undefined,
        isBank ? 'Not applicable to banks' : undefined
      ),
      weight: 0.10,
      score01: qrEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric('interestCoverage', 'Interest Coverage (EBIT/Int)', raw.interestCoverage, fmtMultiple(raw.interestCoverage), icEval.sentiment, 'trailing'),
      weight: 0.14,
      score01: icEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric(
        'freeCashFlow',
        'Free Cash Flow',
        isBank ? null : raw.freeCashFlow,
        isBank ? 'N/A (Bank)' : formatCompactCurrency(raw.freeCashFlow, raw.currency),
        fcfPositiveEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'FCF not applicable to banks' : undefined
      ),
      weight: 0.16,
      score01: fcfPositiveEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric(
        'cashToDebt',
        'Cash-to-Debt',
        raw.cashToDebtRatio,
        raw.totalDebt === 0 && raw.totalCash && raw.totalCash > 0 ? 'Debt-Free' : fmtMultiple(raw.cashToDebtRatio),
        ctdEval.sentiment,
        'point-in-time'
      ),
      weight: isBank ? 0.30 : 0.10,
      score01: ctdEval.score01,
      applicable: true,
    },
  ];

  if (isBank) {
    healthInputs.push({
      field: buildMetric('equityToAssets', 'Equity / Assets (Capital Buffer)', raw.equityToAssetsPct, fmtPct(raw.equityToAssetsPct), eqAssetsEval.sentiment, 'point-in-time', 'Bank balance-sheet capitalization proxy'),
      weight: 0.50,
      score01: eqAssetsEval.score01,
      applicable: true,
    });
  }
  if (isReit && raw.ffo !== null) {
    const ffoPositive = raw.ffo > 0;
    healthInputs.push({
      field: buildMetric('ffo', 'Funds From Operations (FFO)', raw.ffo, formatCompactCurrency(raw.ffo, raw.currency), ffoPositive ? 'strong' : 'weak', 'trailing', raw.affoProxy !== null ? `AFFO proxy: ${formatCompactCurrency(raw.affoProxy, raw.currency)}` : undefined),
      weight: 0.15,
      score01: ffoPositive ? 0.82 : 0.12,
      applicable: true,
    });
  }

  const healthCat = aggregateCategory(healthInputs, 20, 'Financial Health', missingMetrics);

  // --- D. VALUATION (20 points) ---
  // Handle REIT FFO multiples + negative earnings cleanly
  const effectivePeVal = isReit && raw.priceToFfo !== null ? raw.priceToFfo : raw.trailingPE;
  const effectivePeLabel = isReit && raw.priceToFfo !== null ? 'Price / FFO (REIT)' : 'P/E Ratio (Trailing)';
  const peEval = raw.negativeTrailingEarnings && !(isReit && raw.priceToFfo !== null)
    ? { score01: 0.12, sentiment: 'weak' as MetricSentiment }
    : scoreLowerBetter(effectivePeVal, b.pe);

  const fwdPeEval = raw.negativeForwardEarnings
    ? { score01: 0.14, sentiment: 'weak' as MetricSentiment }
    : scoreLowerBetter(raw.forwardPE, b.forwardPe);

  const pegEval = scoreLowerBetter(raw.pegRatio, b.peg);
  const psEval = scoreLowerBetter(raw.priceToSales, b.ps);
  const pbEval = scoreLowerBetter(raw.priceToBook, b.pb);
  const evEbitdaEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : isReit && raw.evToFfo !== null
    ? scoreLowerBetter(raw.evToFfo, b.evEbitda)
    : scoreLowerBetter(raw.evToEbitda, b.evEbitda);
  const evFcfEval = isBank
    ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
    : scoreLowerBetter(raw.evToFcf, b.evFcf);

  const valuationInputs: WeightedMetricInput[] = [
    {
      field: buildMetric(
        'peRatio',
        effectivePeLabel,
        effectivePeVal,
        raw.negativeTrailingEarnings && !(isReit && raw.priceToFfo !== null)
          ? 'N/A (Neg. EPS)'
          : fmtMultiple(effectivePeVal),
        raw.negativeTrailingEarnings && !(isReit && raw.priceToFfo !== null) ? 'weak' : peEval.sentiment,
        'trailing',
        raw.negativeTrailingEarnings ? 'Trailing EPS <= 0; earnings multiple invalid' : undefined
      ),
      weight: isBank ? 0.30 : 0.20,
      score01: peEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'forwardPE',
        'Forward P/E (Est.)',
        raw.forwardPE,
        raw.negativeForwardEarnings ? 'N/A (Neg. Est. EPS)' : fmtMultiple(raw.forwardPE),
        raw.negativeForwardEarnings ? 'weak' : fwdPeEval.sentiment,
        'forward',
        raw.negativeForwardEarnings ? 'Forward EPS estimate <= 0' : undefined
      ),
      weight: isBank ? 0.25 : 0.20,
      score01: fwdPeEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'pegRatio',
        'PEG Ratio',
        raw.pegRatio,
        raw.negativeForwardEarnings || raw.negativeTrailingEarnings ? 'N/A (Neg. EPS)' : fmtMultiple(raw.pegRatio),
        pegEval.sentiment,
        'forward',
        raw.pegRatio === null ? 'Requires positive earnings & positive growth' : undefined
      ),
      weight: 0.14,
      score01: pegEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('priceToSales', 'Price-to-Sales (P/S)', raw.priceToSales, fmtMultiple(raw.priceToSales), psEval.sentiment, 'trailing'),
      weight: isBank ? 0.10 : 0.10,
      score01: psEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('priceToBook', 'Price-to-Book (P/B)', raw.priceToBook, fmtMultiple(raw.priceToBook), pbEval.sentiment, 'point-in-time'),
      weight: isBank ? 0.35 : 0.08,
      score01: pbEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'evToEbitda',
        isReit && raw.evToFfo !== null ? 'EV / FFO (REIT)' : 'EV / EBITDA',
        isBank ? null : isReit && raw.evToFfo !== null ? raw.evToFfo : raw.evToEbitda,
        isBank
          ? 'N/A (Bank)'
          : raw.ebitda !== null && raw.ebitda <= 0
          ? 'N/A (Neg. EBITDA)'
          : fmtMultiple(isReit && raw.evToFfo !== null ? raw.evToFfo : raw.evToEbitda),
        isBank
          ? 'unavailable'
          : raw.ebitda !== null && raw.ebitda <= 0
          ? 'weak'
          : evEbitdaEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'EV/EBITDA not applicable to banks' : undefined
      ),
      weight: 0.14,
      score01: !isBank && raw.ebitda !== null && raw.ebitda <= 0 ? 0.10 : evEbitdaEval.score01,
      applicable: !isBank,
    },
    {
      field: buildMetric(
        'evToFcf',
        'EV / Free Cash Flow',
        isBank ? null : raw.evToFcf,
        isBank ? 'N/A (Bank)' : raw.freeCashFlow !== null && raw.freeCashFlow <= 0 ? 'N/A (Neg. FCF)' : fmtMultiple(raw.evToFcf),
        isBank
          ? 'unavailable'
          : raw.freeCashFlow !== null && raw.freeCashFlow <= 0
          ? 'weak'
          : evFcfEval.sentiment,
        'trailing',
        undefined,
        isBank ? 'FCF multiple not applicable to banks' : undefined
      ),
      weight: 0.14,
      score01: !isBank && raw.freeCashFlow !== null && raw.freeCashFlow <= 0 ? 0.10 : evFcfEval.score01,
      applicable: !isBank,
    },
  ];
  const valuationCat = aggregateCategory(valuationInputs, 20, 'Valuation', missingMetrics);

  // --- E. MANAGEMENT & OWNERSHIP (10 points) ---
  // Insider ownership: sweet spot >= 1-2% (mega caps have lower % naturally)
  const insOwnEval = scoreHigherBetter(raw.insiderOwnershipPct, { poor: 0.1, avg: 0.8, good: 3.5, excellent: 12 });
  // Insider net 6m activity: positive net share purchases = bullish alignment
  const insNetEval =
    raw.insiderNetActivityPct !== null
      ? scoreHigherBetter(raw.insiderNetActivityPct, { poor: -3, avg: -0.2, good: 0.5, excellent: 3 })
      : raw.insiderBuyCount6m !== null && raw.insiderSellCount6m !== null
      ? {
          score01:
            raw.insiderBuyCount6m > raw.insiderSellCount6m
              ? 0.85
              : raw.insiderBuyCount6m === raw.insiderSellCount6m
              ? 0.55
              : 0.35,
          sentiment: (raw.insiderBuyCount6m > raw.insiderSellCount6m
            ? 'strong'
            : raw.insiderBuyCount6m === raw.insiderSellCount6m
            ? 'average'
            : 'weak') as MetricSentiment,
        }
      : { score01: 0, sentiment: 'unavailable' as MetricSentiment };

  // Institutional ownership: healthy 45%-85%
  const instOwnEval =
    raw.institutionalOwnershipPct === null
      ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
      : raw.institutionalOwnershipPct >= 45 && raw.institutionalOwnershipPct <= 92
      ? { score01: 0.85, sentiment: 'strong' as MetricSentiment }
      : raw.institutionalOwnershipPct >= 20
      ? { score01: 0.58, sentiment: 'average' as MetricSentiment }
      : { score01: 0.25, sentiment: 'weak' as MetricSentiment };

  const instChangeEval = scoreHigherBetter(raw.institutionalChangePct, { poor: -8, avg: -1, good: 3, excellent: 10 });

  // Share dilution: negative means buybacks reducing share count (excellent!), >3% annual dilution is weak!
  const dilutionEval =
    raw.shareDilutionYoYPct === null
      ? { score01: 0, sentiment: 'unavailable' as MetricSentiment }
      : raw.shareDilutionYoYPct <= -1.5
      ? { score01: 0.95, sentiment: 'strong' as MetricSentiment }
      : raw.shareDilutionYoYPct <= 0.5
      ? { score01: 0.78, sentiment: 'strong' as MetricSentiment }
      : raw.shareDilutionYoYPct <= 2.5
      ? { score01: 0.52, sentiment: 'average' as MetricSentiment }
      : { score01: clamp(0.3 - (raw.shareDilutionYoYPct - 2.5) * 0.04, 0.05, 0.3), sentiment: 'weak' as MetricSentiment };

  const buybackEval = scoreHigherBetter(raw.shareBuybackYieldPct, { poor: 0, avg: 0.8, good: 2.2, excellent: 4.5 });

  const managementInputs: WeightedMetricInput[] = [
    {
      field: buildMetric('insiderOwnership', 'Insider Ownership', raw.insiderOwnershipPct, fmtPct(raw.insiderOwnershipPct, 2), insOwnEval.sentiment, 'point-in-time'),
      weight: 0.16,
      score01: insOwnEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'insiderActivity',
        'Insider Net Activity (6M)',
        raw.insiderNetShares6m,
        raw.insiderBuyCount6m !== null || raw.insiderSellCount6m !== null
          ? `${raw.insiderBuyCount6m ?? 0} Buys / ${raw.insiderSellCount6m ?? 0} Sells (${fmtPct(raw.insiderNetActivityPct, 2, true)})`
          : 'N/A',
        insNetEval.sentiment,
        'historical'
      ),
      weight: 0.16,
      score01: insNetEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('institutionalOwnership', 'Institutional Ownership', raw.institutionalOwnershipPct, fmtPct(raw.institutionalOwnershipPct, 1), instOwnEval.sentiment, 'point-in-time', raw.institutionalCount ? `${Math.round(raw.institutionalCount).toLocaleString()} institutions` : undefined),
      weight: 0.18,
      score01: instOwnEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('institutionalChange', 'Institutional Flow Change', raw.institutionalChangePct, fmtPct(raw.institutionalChangePct, 1, true), instChangeEval.sentiment, 'historical'),
      weight: 0.12,
      score01: instChangeEval.score01,
      applicable: true,
    },
    {
      field: buildMetric(
        'shareDilution',
        'Share Dilution (YoY)',
        raw.shareDilutionYoYPct,
        fmtPct(raw.shareDilutionYoYPct, 2, true),
        dilutionEval.sentiment,
        'trailing',
        raw.shareDilutionYoYPct !== null
          ? raw.shareDilutionYoYPct < 0
            ? 'Net share count contraction (accrual)'
            : raw.shareDilutionYoYPct > 2.5
            ? 'Material equity dilution'
            : 'Controlled share count'
          : undefined
      ),
      weight: 0.24,
      score01: dilutionEval.score01,
      applicable: true,
    },
    {
      field: buildMetric('shareBuybacks', 'Share Buyback Yield', raw.shareBuybackYieldPct, raw.netBuybackAmount && raw.shareBuybackYieldPct !== null ? `${fmtPct(raw.shareBuybackYieldPct, 2)} (${formatCompactCurrency(raw.netBuybackAmount, raw.currency)})` : fmtPct(raw.shareBuybackYieldPct, 2), buybackEval.sentiment, 'trailing'),
      weight: 0.14,
      score01: buybackEval.score01,
      applicable: true,
    },
  ];
  const managementCat = aggregateCategory(managementInputs, 10, 'Management & Ownership', missingMetrics);

  const totalScore = round1(
    clamp(
      profitabilityCat.score +
        growthCat.score +
        healthCat.score +
        valuationCat.score +
        managementCat.score,
      0,
      100
    )
  );
  const classification = classifyFundamentalScore(totalScore);

  const totalUsed =
    profitabilityCat.metricsUsed +
    growthCat.metricsUsed +
    healthCat.metricsUsed +
    valuationCat.metricsUsed +
    managementCat.metricsUsed;
  const totalPossible =
    profitabilityCat.metricsTotal +
    growthCat.metricsTotal +
    healthCat.metricsTotal +
    valuationCat.metricsTotal +
    managementCat.metricsTotal;
  const dataCoveragePct = totalPossible > 0 ? Math.round((totalUsed / totalPossible) * 100) : 0;

  const competitiveAdvantage = evaluateCompetitiveAdvantage(raw, profile);

  // --- AI RESEARCH EXPLANATION & VERDICT ---
  let verdictClass: FundamentalVerdictClass = 'NEUTRAL';
  if (totalScore >= 82 && healthCat.pct >= 60 && valuationCat.pct >= 45) {
    verdictClass = 'STRONG BUY CANDIDATE';
  } else if (totalScore >= 69 && healthCat.pct >= 45) {
    verdictClass = 'BUY CANDIDATE';
  } else if (totalScore >= 52) {
    verdictClass = 'NEUTRAL';
  } else if (totalScore >= 36) {
    verdictClass = 'WEAK';
  } else {
    verdictClass = 'AVOID';
  }

  const allFields = [
    ...profitabilityInputs,
    ...growthInputs,
    ...healthInputs,
    ...valuationInputs,
    ...managementInputs,
  ].filter((i) => i.applicable && i.field.sentiment !== 'unavailable');

  const biggestStrengths = allFields
    .filter((i) => i.field.sentiment === 'strong')
    .sort((a, bItem) => bItem.score01 - a.score01)
    .slice(0, 4)
    .map((i) => `${i.field.label}: ${i.field.formatted}`);

  const biggestWeaknesses = allFields
    .filter((i) => i.field.sentiment === 'weak')
    .sort((a, bItem) => a.score01 - bItem.score01)
    .slice(0, 4)
    .map((i) => `${i.field.label}: ${i.field.formatted}`);

  if (biggestStrengths.length === 0) {
    biggestStrengths.push('No standout top-quartile fundamental metrics reported in the current period.');
  }
  if (biggestWeaknesses.length === 0) {
    biggestWeaknesses.push('No acute fundamental red flags detected among reported metrics.');
  }

  const financialHealthAssessment = isBank
    ? `Bank balance-sheet evaluation (${benchmarkLabel}): Equity/Assets is ${fmtPct(raw.equityToAssetsPct)}, ROE is ${fmtPct(raw.roePct)}, and Debt-to-Equity stands at ${fmtMultiple(raw.debtToEquityRatio)}. Financial Health scores ${healthCat.score}/${healthCat.maxScore} (${healthCat.pct}%).`
    : `${raw.name} scores ${healthCat.score}/${healthCat.maxScore} on Financial Health. Free Cash Flow is ${formatCompactCurrency(raw.freeCashFlow, raw.currency)}, Debt/EBITDA is ${raw.ebitda !== null && raw.ebitda <= 0 ? 'negative EBITDA' : fmtMultiple(raw.debtToEbitda)}, Current Ratio is ${fmtMultiple(raw.currentRatio)}, and Cash-to-Debt is ${raw.totalDebt === 0 && raw.totalCash && raw.totalCash > 0 ? 'Debt-Free' : fmtMultiple(raw.cashToDebtRatio)}.`;

  const earningsGrowthSustainability =
    `Trailing YoY revenue growth is ${fmtPct(raw.revenueGrowthYoYPct, 1, true)}${raw.revenueCagr5yPct !== null ? ` (${raw.revenueCagrYears ?? 3}Y CAGR ${fmtPct(raw.revenueCagr5yPct, 1, true)})` : ''}, while YoY EPS growth is ${fmtPct(raw.epsGrowthYoYPct, 1, true)} and consensus Forward EPS growth is ${fmtPct(raw.forwardEpsGrowthPct, 1, true)}. ` +
    (raw.freeCashFlow !== null && raw.freeCashFlow > 0 && (raw.operatingMarginPct ?? 0) > 10
      ? 'Positive operating margins and cash generation support earnings durability.'
      : raw.freeCashFlow !== null && raw.freeCashFlow <= 0
      ? 'Negative free cash flow raises sustainability concerns until cash conversion turns positive.'
      : 'Growth sustainability should be monitored alongside upcoming quarterly margin trends.');

  const valuationAssessment =
    raw.negativeTrailingEarnings && !(isReit && raw.priceToFfo !== null)
      ? `Trailing earnings are negative (P/E and PEG N/A). Valuation relies on Price/Sales (${fmtMultiple(raw.priceToSales)}) and Price/Book (${fmtMultiple(raw.priceToBook)}), scoring ${valuationCat.score}/${valuationCat.maxScore} under ${benchmarkLabel}.`
      : valuationCat.pct >= 68
      ? `Appears attractively valued relative to ${benchmarkLabel} benchmarks (Score ${valuationCat.score}/${valuationCat.maxScore}): ${effectivePeLabel} ${fmtMultiple(effectivePeVal)}, Forward P/E ${fmtMultiple(raw.forwardPE)}, PEG ${fmtMultiple(raw.pegRatio)}.`
      : valuationCat.pct >= 45
      ? `Fairly valued relative to sector growth and quality (Score ${valuationCat.score}/${valuationCat.maxScore}): ${effectivePeLabel} ${fmtMultiple(effectivePeVal)}, Forward P/E ${fmtMultiple(raw.forwardPE)}, EV/EBITDA ${fmtMultiple(raw.evToEbitda)}.`
      : `Trades at a premium / stretched valuation relative to current fundamentals (Score ${valuationCat.score}/${valuationCat.maxScore}): ${effectivePeLabel} ${fmtMultiple(effectivePeVal)}, Forward P/E ${fmtMultiple(raw.forwardPE)}, EV/FCF ${fmtMultiple(raw.evToFcf)}.`;

  const potentialRisks: string[] = [];
  if (raw.negativeTrailingEarnings || raw.negativeForwardEarnings) {
    potentialRisks.push('Unprofitable trailing or forward earnings increase sensitivity to capital markets and dilution.');
  }
  if (raw.freeCashFlow !== null && raw.freeCashFlow < 0 && !isBank) {
    potentialRisks.push(`Negative Free Cash Flow (${formatCompactCurrency(raw.freeCashFlow, raw.currency)}) reduces self-funding capacity.`);
  }
  if (!isBank && !isReit && raw.debtToEbitda !== null && raw.debtToEbitda > 3.5) {
    potentialRisks.push(`Elevated leverage (Debt/EBITDA ${raw.debtToEbitda.toFixed(2)}x) heightens refinancing and rate risk.`);
  }
  if (raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct > 3.0) {
    potentialRisks.push(`Meaningful shareholder dilution (+${raw.shareDilutionYoYPct.toFixed(1)}% YoY share count growth).`);
  }
  if (valuationCat.pct < 40 && !raw.negativeTrailingEarnings) {
    potentialRisks.push('Rich valuation multiples leave limited margin of safety if growth decelerates.');
  }
  if (raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct < 0) {
    potentialRisks.push(`Top-line contraction (${raw.revenueGrowthYoYPct.toFixed(1)}% YoY revenue) pressures operating leverage.`);
  }
  if (missingMetrics.length > 5) {
    potentialRisks.push(`${missingMetrics.length} fundamental metrics were unavailable from live feeds; review primary filings.`);
  }
  if (potentialRisks.length === 0) {
    potentialRisks.push('Standard sector cyclicality, macro interest-rate sensitivity, and execution vs forward consensus estimates.');
  }

  let competitorComparisonSummary = 'No industry peers loaded for direct comparison.';
  if (peers.length > 0) {
    const avgPeerScore = peers.reduce((a, p) => a + p.fundamentalScore, 0) / peers.length;
    const diff = totalScore - avgPeerScore;
    competitorComparisonSummary = `${raw.symbol} scores ${totalScore.toFixed(1)}/100 versus a peer average of ${avgPeerScore.toFixed(1)}/100 across ${peers.length} industry competitors (${peers.map((p) => p.symbol).join(', ')}), ranking ${diff >= 4 ? 'ahead of' : diff <= -4 ? 'behind' : 'in line with'} sector peers.`;
  }

  const overallVerdict = `${raw.name} (${raw.symbol}) earns ${totalScore.toFixed(1)}/100 (${classification}) under the ${benchmarkLabel} framework, resulting in a ${verdictClass} research classification. Profitability scores ${profitabilityCat.score}/25, Growth ${growthCat.score}/25, Financial Health ${healthCat.score}/20, Valuation ${valuationCat.score}/20, and Management ${managementCat.score}/10.`;

  const rankingReasons: string[] = [
    ...biggestStrengths.slice(0, 2).map((s) => `+ ${s}`),
    ...biggestWeaknesses.slice(0, 1).map((w) => `- ${w}`),
  ];

  return {
    raw,
    benchmarkProfile: profile,
    benchmarkLabel,
    totalScore,
    classification,
    categories: {
      profitability: profitabilityCat,
      growth: growthCat,
      financialHealth: healthCat,
      valuation: valuationCat,
      management: managementCat,
    },
    pillars: {
      valuation: valuationInputs.map((i) => i.field),
      profitability: profitabilityInputs.map((i) => i.field),
      growth: growthInputs.map((i) => i.field),
      financialHealth: healthInputs.map((i) => i.field),
      management: managementInputs.map((i) => i.field),
    },
    competitiveAdvantage,
    explanation: {
      verdictClass,
      overallVerdict,
      biggestStrengths,
      biggestWeaknesses,
      financialHealthAssessment,
      earningsGrowthSustainability,
      valuationAssessment,
      competitiveAdvantageAssessment: competitiveAdvantage.competitivePositioning,
      potentialRisks,
      competitorComparisonSummary,
      disclaimer:
        'Fundamental research classification for informational analysis only — not personalized financial advice or a guaranteed trading recommendation.',
    },
    peers,
    missingMetrics,
    dataCoveragePct,
    rankingReasons,
  };
}
