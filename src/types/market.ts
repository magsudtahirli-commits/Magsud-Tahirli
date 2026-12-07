export type MarketType = 'stocks';

export type Timeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';

export type TradeStyle = 'swing' | 'daytrade';

export type SignalType =
  | 'STRONG BUY'
  | 'BUY / BULLISH BIAS'
  | 'NEUTRAL / WAIT'
  | 'SELL / BEARISH BIAS'
  | 'STRONG SELL';

export interface OHLCV {
  time: number; // Unix timestamp in ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FibLevels {
  levels: Record<string, number>;
  high: number;
  low: number;
  upswing: boolean;
}

export interface VolumeProfileResult {
  POC: number;
  VAH: number;
  VAL: number;
  isTickEstimated?: boolean;
  bin_edges?: number[];
  bin_vol?: number[];
  profile?: { price: number; volume: number }[];
}

export interface CandlestickPatterns {
  bullishEngulfing: boolean;
  bearishEngulfing: boolean;
  hammer: boolean;
  shootingStar: boolean;
  doji: boolean;
  invertedHammer?: boolean;
  hangingMan?: boolean;
  morningStar?: boolean;
  eveningStar?: boolean;
  bullishHarami?: boolean;
  bearishHarami?: boolean;
  piercingLine?: boolean;
  darkCloudCover?: boolean;
  threeWhiteSoldiers?: boolean;
  threeBlackCrows?: boolean;
  bullishMarubozu?: boolean;
  bearishMarubozu?: boolean;
  insideBar?: boolean;
}

export interface ChartPatternSignal {
  name: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  status: 'BREAKOUT_CONFIRMED' | 'FORMING' | 'UNCONFIRMED_LOW_VOL';
  neckline?: number;
  confidence: number;
  volumeConfirmed: boolean;
}

export type MarketRegime = 'STRONG TREND' | 'DEVELOPING TREND' | 'CHOPPY / RANGE';

export type DetailedMarketRegime =
  | 'STRONG BULLISH TREND'
  | 'STRONG BEARISH TREND'
  | 'SIDEWAYS / RANGE'
  | 'CONSOLIDATION / SQUEEZE'
  | 'BREAKOUT EXPANSION'
  | 'HIGH VOLATILITY'
  | 'LOW VOLATILITY'
  | 'TREND REVERSAL'
  | 'UNUSUAL / DISLOCATED';

export type ConvictionGrade = 'A+' | 'A' | 'B' | 'C' | 'D';
export type HTFBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type SetupType = 'BREAKOUT' | 'PULLBACK' | 'REVERSAL' | 'TREND';

export interface DataIntegrityReport {
  isValid: boolean;
  totalBars: number;
  droppedBars: number;
  repairedBars: number;
  gapCount: number;
  hasRealVolume: boolean;
  isFormingBar: boolean;
  qualityScore: number; // 0-100
  issues: string[];
}

export interface StructureZone {
  low: number;
  high: number;
  mid: number;
  touches: number;
  strength: number;
}

export interface MarketStructureAnalysis {
  swingTrend: 'BULLISH_HH_HL' | 'BEARISH_LH_LL' | 'MIXED_RANGE';
  bos: 'BULLISH' | 'BEARISH' | 'NONE';
  choch: 'BULLISH' | 'BEARISH' | 'NONE';
  liquiditySweep: 'BULLISH_SWEEP' | 'BEARISH_SWEEP' | 'NONE';
  falseBreakout: 'FAILED_BULL_BREAKOUT' | 'FAILED_BEAR_BREAKDOWN' | 'NONE';
  nearestSupport: number | null;
  nearestResistance: number | null;
  distToSupportAtr: number | null;
  distToResistanceAtr: number | null;
  demandZones: StructureZone[];
  supplyZones: StructureZone[];
  buySideLiquidityZones?: StructureZone[];
  sellSideLiquidityZones?: StructureZone[];
  chartPatterns?: ChartPatternSignal[];
  activeChartPattern?: string | null;
  inDemandZone: boolean;
  inSupplyZone: boolean;
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
}

export interface TimeframeBiasSnapshot {
  timeframe: Timeframe | '1w' | '1M';
  role: 'LTF' | 'PRIMARY' | 'HTF_MID' | 'HTF_MACRO';
  bias: HTFBias;
  trendStrength: number; // 0-100
  supertrendBull: boolean;
  emaAligned: boolean;
  fromLiveFeed: boolean;
}

export interface MTFAnalysis {
  timeframes: TimeframeBiasSnapshot[];
  macroBias: HTFBias;
  agreementScore: number; // -1 to +1
  conflictDetected: boolean;
  confidencePenalty: number; // 0-25
  validatedReversalAllowed: boolean;
  summary: string;
}

export interface RegimeWeights {
  trend: number;
  momentum: number;
  volume: number;
  structure: number;
  mtf: number;
  meanReversion: number;
  noTradeBias: number;
}

export interface RegimeAnalysis {
  coarseRegime: MarketRegime;
  detailedRegime: DetailedMarketRegime;
  volatilityRatio: number; // HV10 / HV30 or ATR ratio
  histVolatilityPct: number; // annualized %
  bbBandwidthPct: number;
  ttmSqueeze: boolean;
  efficiencyRatio: number;
  volatilityRating?: number; // 1-10 calibrated scale
  volatilityLabel?: string;
  weights: RegimeWeights;
  rationale: string;
}

export interface SignalProbabilities {
  buyProbability: number; // 0-100 calibrated %
  sellProbability: number; // 0-100 calibrated %
  noTradeProbability: number; // 0-100 calibrated %
  predictedDirection: 'BUY' | 'SELL' | 'NO TRADE';
  expectedMovePct: number; // cost-adjusted expected % move
  potentialMaxMovePct?: number | null; // structural ceiling / TP2 %
  probabilityOfTargetPct?: number; // calibrated % probability of hitting target
  predictionMaePct?: number | null; // causal empirical MAE %
  signalStrength: number; // 0-100
  buyScore: number; // 0-100 separate long composite
  sellScore: number; // 0-100 separate short composite
  noTradeScore: number; // 0-100
  supportingEvidence: string[];
  conflictingEvidence: string[];
}

export interface FeatureImportanceItem {
  name: string;
  importance: number; // normalized 0-100%
  direction: 'bullish' | 'bearish' | 'neutral';
}

export interface MLPredictionMetrics {
  enabled: boolean;
  modelType: string;
  sampleCount: number;
  oosSamples: number;
  oosAccuracy: number; // 0-100%
  inSampleAccuracy: number; // 0-100%
  overfittingGap: number; // inSample - oos
  overfitRisk: 'LOW' | 'MODERATE' | 'HIGH';
  brierScore: number; // lower is better (0..1)
  mlBuyProb: number; // raw ensemble OOS calibrated prob 0-100
  mlSellProb: number; // 0-100
  mlNoTradeProb: number; // 0-100
  topFeatures: FeatureImportanceItem[];
}

export interface FalseSignalReport {
  passed: boolean;
  entryQualityScore: number; // 0-100
  entryTimingLabel:
    | 'OPTIMAL PULLBACK'
    | 'BREAKOUT TRIGGER'
    | 'EXTENDED / LATE'
    | 'BLOCKED'
    | 'TIMING UNVERIFIED';
  rejectionReasons: string[];
  cautionFlags: string[];
  estimatedRoundTripCostPct: number;
  netEdgePct: number;
}

export interface IndicatorRow {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema5?: number;
  ema9?: number;
  ema19?: number;
  ema20?: number;
  emaFast?: number; // EMA21
  emaMid?: number; // EMA50
  ema100?: number;
  emaSlow?: number; // EMA200
  sma20?: number;
  sma50?: number;
  sma100?: number;
  sma200?: number;
  supertrend?: number;
  supertrendBull?: boolean;
  vwap?: number; // Rolling session/swing VWAP
  buyerVwap?: number; // Buyer-initiated VWAP
  sellerVwap?: number; // Seller-initiated VWAP
  buyVolPct?: number; // Rolling buyer-initiated volume share (%)
  rsi?: number;
  stochRsiK?: number;
  stochRsiD?: number;
  roc10?: number;
  momAccel?: number;
  atr?: number;
  adx?: number;
  diPlus?: number;
  diMinus?: number;
  bbUpper?: number;
  bbMid?: number;
  bbLower?: number;
  bbZ?: number;
  keltnerUpper?: number;
  keltnerMid?: number;
  keltnerLower?: number;
  ttmSqueeze?: boolean;
  histVol?: number;
  obv?: number;
  obvEma?: number;
  macd?: number;
  macdSig?: number;
  macdHist?: number;
  donU?: number;
  donL?: number;
  donM?: number;
  brkUp?: boolean;
  brkDn?: boolean;
  volMa?: number;
  volSpike?: boolean;
  relVol?: number;
  distanceFrom52wHigh?: number;
  momentum12_1?: number;
  patterns: CandlestickPatterns;
}

export interface RegimePerformanceBreakdown {
  regime: string;
  trades: number;
  winRate: number;
  expectancyPct: number;
}

export interface ConfidenceCalibrationBucket {
  range: string;
  minProb: number;
  maxProb: number;
  samples: number;
  wins: number;
  empiricalWinRate: number;
  meanPredictedProb: number;
  calibrationErrorPct: number;
}

export interface ConfidenceCalibrationReport {
  enabled: boolean;
  calibratedConfidence: number;
  rawConfidence: number;
  oosSamples: number;
  expectedCalibrationErrorPct: number;
  brierScore: number;
  reliabilityLabel: 'WARMUP' | 'HIGH' | 'MODERATE' | 'LOW';
  buckets: ConfidenceCalibrationBucket[];
  lastRecalibratedAtBar: number;
}

export type AdaptiveMarketCondition = 'TRENDING' | 'RANGING' | 'VOLATILE' | 'REVERSING';

export type IndicatorWeightCategory =
  | 'marketStructure'
  | 'trendConfirmation'
  | 'volumeAnalysis'
  | 'momentum'
  | 'volatility'
  | 'candlestickPatterns';

export interface WeightedCategoryScore {
  category: IndicatorWeightCategory;
  label: string;
  baseWeight: number;
  activeWeight: number;
  rawScore: number;
  deduplicatedScore: number;
  weightedContribution: number;
  redundancyNote?: string;
}

export interface WeightedIndicatorBreakdown {
  regimeMode: AdaptiveMarketCondition;
  compositeScore: number;
  weightsSource: 'prior' | 'causally_tuned' | 'rolled_back';
  categories: WeightedCategoryScore[];
  weightAdjustments: Record<IndicatorWeightCategory, number>;
}

export interface ProjectedMoveBreakdown {
  expectedMovePct: number;
  potentialMaxMovePct: number | null;
  tp1MovePct: number | null;
  downsideRiskPct: number | null;
  probabilityOfTargetPct: number;
  predictionMaePct: number | null;
  historicalBiasPct: number | null;
  horizonDays: number;
  horizonLabel: string;
}

export interface SelfLearningIteration {
  iteration: number;
  proposedChange: string;
  validationWinRateBefore: number;
  validationWinRateAfter: number;
  validationMaeBefore: number;
  validationMaeAfter: number;
  adopted: boolean;
  reason: string;
}

export interface SelfLearningHoldoutMetrics {
  signals: number;
  executableTrades: number;
  winRate: number;
  directionalAccuracy: number;
  netAfterCostAccuracy: number;
  maePct: number;
  expectancyPct: number;
  note: string;
}

export interface SelfLearningReport {
  splitSummary: {
    trainBars: number;
    validationBars: number;
    holdoutTestBars: number;
  };
  errorAttribution: {
    topWeakCategory: string;
    falseBreakoutRatePct: number;
    trendErrorRatePct: number;
    notes: string[];
  };
  iterations: SelfLearningIteration[];
  adoptedAdjustments: boolean;
  validationMetrics: {
    signals: number;
    winRate: number;
    maePct: number;
    expectancyPct: number;
  };
  holdoutTestMetrics: SelfLearningHoldoutMetrics;
}

export interface SignalTypePerformanceBreakdown {
  signal: SignalType;
  signals: number;
  executableTrades: number;
  winRate: number;
  avgProjectedMovePct: number;
  avgActualMovePct: number;
  avgErrorPct: number;
  avgNetReturnPct: number;
}

export interface IndicatorAttributionBreakdown {
  category: string;
  samples: number;
  directionalWinRate: number;
  avgContribution: number;
}

export interface BacktestResult {
  strategyReturn: number; // percentage e.g. 24.5
  buyHoldReturn: number; // percentage e.g. 15.2
  tradesCount: number;
  winningTrades?: number;
  losingTrades?: number;
  totalSignals?: number;
  limitSignalsCount?: number;
  limitFilledCount?: number;
  limitUnfilledCount?: number;
  directionalAccuracy?: number;
  executableAccuracy?: number;
  netAfterCostAccuracy?: number;
  avgProjectedMovePct?: number;
  avgActualMovePct?: number;
  avgPredictionErrorPct?: number;
  falseSignalRate?: number;
  confidenceBuckets?: ConfidenceCalibrationBucket[];
  bySignalType?: SignalTypePerformanceBreakdown[];
  byIndicator?: IndicatorAttributionBreakdown[];
  holdoutValidation?: SelfLearningHoldoutMetrics;
  scoreThreshold: number;
  winRate: number; // 0-100%
  profitFactor: number; // gross profit / gross loss
  maxDrawdown: number; // negative percentage e.g. -8.4
  avgRR: number; // realized average R-multiple
  avgWinPct?: number;
  avgLossPct?: number;
  expectancyPct?: number;
  /** Mean trade return / its standard error. ~1.0 means the edge is about one standard error above zero. */
  expectancyTStat?: number;
  /** Wilson lower bound (80% two-sided) on the true win rate, 0-100%. Small samples are penalised. */
  winRateLowerBound?: number;
  sharpeRatio?: number;
  transactionCostBps?: number;
  byRegime?: RegimePerformanceBreakdown[];
  parameterOptimization?: {
    applied: boolean;
    baselineOosSharpe: number;
    candidateOosSharpe: number;
    rolledBack: boolean;
    selectedMinScore: number;
  };
}

export interface DeskSummary {
  verdict: string;
  executionPlan: string;
  riskWarning: string;
  source: 'quant-engine' | 'gemini-ai';
}

export type ExecutionOrderType = 'MARKET' | 'LIMIT' | 'WAIT';
export type ScreenerOrderTypeFilter = 'all' | 'market' | 'limit';

export interface OrderExecutionZoneStrategy {
  trigger: string;
  priceLocation: 'IN_DEMAND' | 'IN_SUPPLY' | 'IN_POC' | 'BELOW_ZONE' | 'ABOVE_ZONE' | 'BETWEEN_ZONES';
  rsiState: 'OVERSOLD' | 'OVERBOUGHT' | 'NEUTRAL';
  rsiValue: number;
  pocPrice: number | null;
  activeZoneLow: number | null;
  activeZoneHigh: number | null;
  summary: string;
}

export interface OrderExecutionRecommendation {
  orderType: ExecutionOrderType;
  action: 'BUY' | 'SELL' | 'WAIT';
  executionPrice: number | null;
  distancePct: number | null;
  limitRiskReward: number | null;
  pocTakeProfit?: number | null;
  zoneStrategy?: OrderExecutionZoneStrategy;
  label: string;
  instruction: string;
  reason: string;
}

export type TimeZoneMode = 'ET' | 'LOCAL' | 'UTC';

export interface BacktestTimeConfig {
  enabled: boolean;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM (24h)
  timezone: TimeZoneMode;
  asOfMs: number | null;
}

export interface ForwardOutcomeReport {
  asOfTime: number;
  entryPrice: number;
  holdDays: number;
  windowEndTime: number;
  barsTracked: number;
  endPrice: number;
  returnPct: number;
  maxHigh: number;
  minLow: number;
  maxGainPct: number;
  maxDrawdownPct: number;
  signalDirection: 'BUY' | 'SELL' | 'NEUTRAL';
  directionalHit: boolean | null;
}

export interface FrameworkPillarStatus {
  alignedBull: boolean;
  alignedBear: boolean;
  scoreDelta: number;
  summary: string;
}

export type PocZoneState =
  | 'AT_POC_REVERSAL'
  | 'BELOW_POC_OVERSOLD'
  | 'ABOVE_POC_OVERBOUGHT'
  | 'WAIT_FOR_RSI_EXTREME';

export interface ReversalSignalDetails {
  pocZoneState?: PocZoneState;
  pocTarget?: number | null;
  ema200Cross: 'BULLISH' | 'BEARISH' | 'NONE';
  buyerSellerVwapBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  volumeExhaustion: 'BULLISH_REVERSAL' | 'BEARISH_REVERSAL' | 'NONE';
  momentumExhaustion: 'BULLISH_REVERSAL' | 'BEARISH_REVERSAL' | 'NONE';
  activeSignals: string[];
}

export interface FrameworkBreakdown {
  entry: FrameworkPillarStatus; // Fibonacci retracement + Volume Profile (POC/VAH/VAL)
  trend: FrameworkPillarStatus; // VWAP + Supertrend + EMA (1/9/19/21) + Donchian Channels
  supportResistance: FrameworkPillarStatus; // EMA200 + RSI
  trendReversal: FrameworkPillarStatus & {
    bullComponents: number; // MACD, Volume, Breakout, Candlestick (+ RSI, EMA200 Cross, Buyer/Seller VWAP, VP POC+RSI, Exhaustion)
    bearComponents: number;
    signals?: string[];
    pocZoneState?: PocZoneState;
    pocTarget?: number | null;
  };
  bullAlignedCount: number;
  bearAlignedCount: number;
}

export type MarketRegimeState = 'RISK_ON' | 'NEUTRAL' | 'RISK_OFF';

export interface MarketContext {
  regime: MarketRegimeState;
  spyAboveEma200: boolean | null;
  spyAboveEma50?: boolean | null;
  spyEma50Rising: boolean | null;
  vixAboveAvg20: boolean | null;
  spyClose?: number;
  spyEma200?: number;
  spyEma50?: number;
  spyRsi2?: number;
  spyRsi5?: number;
  spyRet3Pct?: number;
  vixClose?: number;
  vixAvg20?: number;
  vixSpikeRatio?: number;
  asOfTime?: number;
}

export interface EvaluationResult {
  symbol: string;
  name?: string;
  sector?: string;
  industry?: string;
  market: MarketType;
  timeframe: Timeframe;
  tradeStyle: TradeStyle;
  dataSource: 'live' | 'simulated';
  asOfTime?: number;
  asOfLabel?: string;
  forwardOutcome?: ForwardOutcomeReport | null;
  price: number;
  signal: SignalType;
  score: number;
  rawScore: number;
  confidence: number; // 0-100 calibrated certainty / reliability (distinct from raw win rate)
  grade: ConvictionGrade;
  regime: MarketRegime;
  detailedRegime?: DetailedMarketRegime;
  regimeAnalysis?: RegimeAnalysis;
  marketContext?: MarketContext;
  relativeStrengthScore?: number;
  relativeStrengthExcessPct?: number;
  relativeStrengthRatioHigh?: boolean;
  distanceFrom52wHigh?: number;
  momentum12_1?: number;
  setupType: SetupType;
  adx: number;
  htfBias: HTFBias;
  htfAligned: boolean;
  mtf?: MTFAnalysis;
  marketStructure?: MarketStructureAnalysis;
  probabilities?: SignalProbabilities;
  mlMetrics?: MLPredictionMetrics;
  falseSignalReport?: FalseSignalReport;
  dataIntegrity?: DataIntegrityReport;
  orderExecution?: OrderExecutionRecommendation;
  framework?: FrameworkBreakdown;
  reversalDetails?: ReversalSignalDetails;
  relVol: number;
  bbSqueeze: boolean;
  divergence: 'bullish' | 'bearish' | 'none';
  rsi: number;
  atr: number;
  volatilityRating?: number;
  volatilityLabel?: string;
  vwap?: number;
  buyerVwap?: number;
  sellerVwap?: number;
  buyVolPct?: number;
  emaMid?: number;
  entryZone: { low: number; high: number } | null;
  takeProfit: number | null;
  takeProfit2: number | null;
  tpPct: number | null; // % move from current price to TP1
  tp2Pct: number | null; // % move from current price to TP2
  stopLoss: number | null;
  slPct: number | null; // % risk distance from current price to SL
  riskReward: number | null;
  estHigh: number;
  entryConfluence: boolean;
  inFib: boolean;
  inVa: boolean;
  fib: FibLevels | null;
  vp: VolumeProfileResult | null;
  reasons: string[];
  warnings: string[];
  weightedIndicators?: WeightedIndicatorBreakdown;
  confidenceCalibration?: ConfidenceCalibrationReport;
  selfLearning?: SelfLearningReport;
  deskSummary: DeskSummary;
  backtest: BacktestResult;
  candles: OHLCV[];
  indicators: IndicatorRow[];
}

export type PrecisionMode = 'standard';

export interface SniperChecklist {
  qualified95: boolean;
  sniperQualified: boolean;
  metCount: number;
  totalChecks: number;
  checks: {
    strongDirectional: boolean;
    htfAligned: boolean;
    trendRegime: boolean;
    highConfidence: boolean;
    cleanRisk: boolean;
    frameworkConfluence?: boolean;
    historicalWinRate95: boolean;
    historicalWinRate85: boolean;
    sufficientTrades: boolean;
    positiveExpectancy?: boolean;
    falseSignalClear?: boolean;
    marketRegimeOk?: boolean;
  };
}

export type WatchlistTriggerMode = 'ANY_CHANGE' | SignalType;

export interface WatchlistItem {
  id: string;
  symbol: string;
  market: MarketType;
  holdDays: number;
  triggerMode: WatchlistTriggerMode;
  paused: boolean;
  lastSignal: SignalType | null;
  lastPrice: number | null;
  lastOrderType?: ExecutionOrderType;
  lastOrderInstruction?: string;
  lastCheckedAt: string | null;
  createdAt: string;
  lastNotifiedAt: string | null;
  lastNotifiedSignal?: SignalType | null;
}

export interface WatchlistNotification {
  id: string;
  watchlistId: string;
  symbol: string;
  market: MarketType;
  holdDays: number;
  triggerMode: WatchlistTriggerMode;
  fromSignal: SignalType | null;
  toSignal: SignalType;
  price: number;
  orderInstruction?: string;
  message: string;
  triggeredAt: string;
  read: boolean;
}

export interface WatchlistSettings {
  countryCode: string;
  phoneNumber: string;
  pushTarget: string;
  soundEnabled: boolean;
}

export interface NotificationDeliveryReceipt {
  channel: 'push' | 'sms' | 'in_app';
  target: string;
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
}

export type WorkspaceTabKind =
  | 'screener'
  | 'analyzer'
  | 'watchlist'
  | 'fundamental_screener'
  | 'fundamental_analyzer'
  | 'premarket_news';

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  symbol?: string;
  market?: MarketType;
  holdDays?: number;
}

export interface ScreenerRow {
  Ticker: string;
  Name: string;
  Sector: string;
  Industry: string;
  Market: string;
  Timeframe: string;
  TradeStyle: TradeStyle;
  Price: number;
  Signal: SignalType;
  OrderType?: ExecutionOrderType;
  LimitPrice?: number | null;
  LimitDistancePct?: number | null;
  OrderInstruction?: string;
  OrderReason?: string;
  Score: number;
  Confidence: number;
  Grade: ConvictionGrade;
  Regime: MarketRegime;
  DetailedRegime?: DetailedMarketRegime;
  SetupType: SetupType;
  HTFAligned: boolean;
  ADX: number;
  RSI: number;
  RelVol: number;
  BBSqueeze: boolean;
  BuyProb?: number;
  SellProb?: number;
  NoTradeProb?: number;
  PredictedDirection?: 'BUY' | 'SELL' | 'NO TRADE';
  ExpectedMovePct?: number;
  MLAccuracy?: number;
  ExpectancyPct?: number;
  SharpeRatio?: number;
  EntryLow: number | null;
  EntryHigh: number | null;
  TP: number | null;
  TP2: number | null;
  TPPct: number | null;
  TP2Pct: number | null;
  SL: number | null;
  SLPct: number | null;
  RiskReward: number | null;
  EstHigh: number;
  WinRate: number;
  BacktestTrades: number;
  ProfitFactor: number;
  VolatilityRating?: number;
  AsOfTime?: number;
  ActualReturnPct?: number | null;
  ActualPeakPct?: number | null;
  ActualPeakPrice?: number | null;
  ActualHit?: boolean | null;
  Confluence: boolean;
  SniperQualified: boolean;
  WarningsCount: number;
  RankScore: number;
  Reasons: string;
}

export interface ScreenerFilterOptions {
  universeScope: 'active_market' | 'whole_market' | 'sp500' | 'tech_giants';
  markets: MarketType[];
  timeframe: Timeframe;
  holdDays?: number;
  tradeStyle?: TradeStyle;
  asOfMs?: number | null;
  asOfLabel?: string;
  priceFilterEnabled: boolean;
  minPrice: number;
  maxPrice: number;
  sector: string; // 'ALL' or specific sector name or keyword
  signalChoice: '1' | '2' | '3' | '4' | '5' | '6' | '7'; // matches signal filter modes ('7' = max strength STRONG BUY/SELL)
  orderTypeFilter?: ScreenerOrderTypeFilter; // 'all' | 'market' | 'limit'
  limitPrice?: number | null; // explicit limit price target when orderTypeFilter === 'limit'
  minAvgVolume: number;
  minConfidence?: number; // e.g., 75 for max-strength Grade A/A+ mode
  minWinRate?: number; // minimum historical backtest win rate %
  precisionMode?: PrecisionMode; // 'standard' precision filter mode
  targetProfitPct?: number; // minimum expected % move or target gain
  maxRiskPct?: number; // maximum allowed stop-loss risk %
  volatilityRatings?: number[]; // multi-select 1-10 volatility ratings
  minVolatility?: number; // 1-10 volatility rating lower bound
  maxVolatility?: number; // 1-10 volatility rating upper bound
  maxAnalyze?: number;
  startOffset?: number;
  chunkMs?: number;
}
