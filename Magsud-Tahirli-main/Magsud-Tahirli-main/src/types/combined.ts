import {
  EvaluationResult,
  ExecutionOrderType,
  ScreenerOrderTypeFilter,
  SignalType,
  TradeStyle,
  ConvictionGrade,
  SetupType,
} from './market';
import {
  FundamentalAnalysisResult,
  FundamentalQualityClass,
  FundamentalQualityFilter,
  FundamentalVerdictClass,
  MarketCapBucket,
} from './fundamental';

export type CombinedVerdictClass =
  | 'HIGH-CONVICTION BUY'
  | 'BULLISH ALIGNED'
  | 'MIXED / SELECTIVE'
  | 'BEARISH / WEAK'
  | 'AVOID / HIGH RISK';

export type CombinedAlignmentLabel =
  | 'ALIGNED BULLISH'
  | 'ALIGNED BEARISH'
  | 'DIVERGENT (TECH BULL / FUND WEAK)'
  | 'DIVERGENT (FUND STRONG / TECH WAIT)'
  | 'NEUTRAL';

export type CombinedSortBy =
  | 'combined_desc'
  | 'fundamental_desc'
  | 'technical_desc'
  | 'growth_desc'
  | 'valuation_desc'
  | 'profitability_desc';

export interface CombinedAnalysisResult {
  symbol: string;
  name: string;
  sector: string;
  industry: string;
  price: number;
  holdDays: number;
  holdLabel: string;
  techWeightPct: number;
  fundWeightPct: number;
  technicalScore100: number;
  fundamentalScore100: number;
  combinedScore: number;
  combinedVerdict: CombinedVerdictClass;
  alignmentLabel: CombinedAlignmentLabel;
  alignmentSummary: string;
  actionablePlan: string;
  technical: EvaluationResult;
  fundamental: FundamentalAnalysisResult;
}

export interface CombinedScreenerFilters {
  // Holding duration
  holdDays: number;
  // Regular (Technical) filters
  priceFilterEnabled: boolean;
  minPrice: number;
  maxPrice: number;
  sector: string;
  signalChoice: '1' | '2' | '3' | '4' | '5' | '6' | '7';
  orderTypeFilter: ScreenerOrderTypeFilter;
  limitPrice: number | null;
  minAvgVolume: number;
  targetProfitPct: number;
  volatilityRatings?: number[];
  // Fundamental filters
  qualityFilter: FundamentalQualityFilter;
  marketCap: MarketCapBucket;
  minFundamentalScore: number | null;
  maxFundamentalScore: number | null;
  minRevenueGrowthPct: number | null;
  maxPE: number | null;
  minROIC: number | null;
  maxDebtToEbitda: number | null;
  // Execution & Sort
  sortBy: CombinedSortBy;
  universeScope?: 'whole_market' | 'benchmark';
  maxScan?: number;
  startOffset?: number;
  chunkMs?: number;
}

export interface CombinedScreenerRow {
  symbol: string;
  name: string;
  sector: string;
  industry: string;
  price: number;
  marketCap: number | null;
  holdDays: number;
  holdLabel: string;
  // Combined
  combinedScore: number;
  combinedVerdict: CombinedVerdictClass;
  alignmentLabel: CombinedAlignmentLabel;
  // Regular (Technical)
  technicalScore100: number;
  signal: SignalType;
  tradeStyle: TradeStyle;
  setupType: SetupType;
  confidence: number;
  grade: ConvictionGrade;
  winRate: number;
  orderType?: ExecutionOrderType;
  limitPrice?: number | null;
  orderInstruction?: string;
  tpPct: number | null;
  slPct: number | null;
  riskReward: number | null;
  rankScore: number;
  // Fundamental
  fundamentalScore: number;
  classification: FundamentalQualityClass;
  verdictClass: FundamentalVerdictClass;
  valuationScore: number;
  profitabilityScore: number;
  growthScore: number;
  financialHealthScore: number;
  managementScore: number;
  peRatio: number | null;
  revenueGrowthYoYPct: number | null;
  roicPct: number | null;
  debtToEbitda: number | null;
  mainReasons: string[];
}
