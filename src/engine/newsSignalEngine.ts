import {
  ConvictionGrade,
  DeskSummary,
  EvaluationResult,
  NewsCatalystItem,
  NewsCombinedSignalReport,
  SignalProbabilities,
  SignalType,
} from '../types/market';
import { PreMarketNewsItem } from '../types/premarketNews';

export interface CombineNewsSignalOptions {
  lookbackHours?: number;
  asOfMs?: number | null;
  companyName?: string;
  nowMs?: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundPrice(val: number): number {
  if (!Number.isFinite(val)) return val;
  const ax = Math.abs(val);
  if (ax >= 100) return Number(val.toFixed(2));
  if (ax >= 1) return Number(val.toFixed(4));
  return Number(val.toFixed(6));
}

function classifyCombinedGrade(confidence: number, absScore: number): ConvictionGrade {
  if (confidence >= 80 && absScore >= 3) return 'A+';
  if (confidence >= 70 && absScore >= 2) return 'A';
  if (confidence >= 58) return 'B';
  if (confidence >= 45) return 'C';
  return 'D';
}

export function extractCompanyKeyword(companyName?: string): string {
  if (!companyName) return '';
  return companyName
    .replace(
      /\b(the|inc|incorporated|corp|corporation|co|company|holdings?|holding|plc|ltd|limited|group|technologies|technology|systems|therapeutics|pharmaceuticals|platforms?|trust)\b\.?/gi,
      ' '
    )
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isDirectTickerNewsItem(
  item: Pick<PreMarketNewsItem, 'title' | 'summary' | 'sourceFeed' | 'companyName'>,
  symbol: string,
  companyNameHint?: string
): boolean {
  if (item.sourceFeed === 'SEC EDGAR 8-K') return true;
  const text = `${item.title} ${item.summary}`;
  const cleanSym = symbol.trim().toUpperCase();
  const escapedSym = cleanSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symRegex = new RegExp(`(?:\\$|\\(|\\b)${escapedSym}(?:\\)|\\b)`, 'i');
  if (symRegex.test(text)) return true;

  const companyKw = extractCompanyKeyword(companyNameHint || item.companyName);
  if (companyKw.length >= 4) {
    const escapedKw = companyKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const kwRegex = new RegExp(`\\b${escapedKw}\\b`, 'i');
    if (kwRegex.test(text)) return true;

    const firstToken = companyKw.split(' ')[0];
    if (firstToken && firstToken.length >= 5) {
      const firstRegex = new RegExp(`\\b${firstToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (firstRegex.test(text)) return true;
    }
  }

  return false;
}

function getCatalystTypeWeight(catalystType: string): number {
  switch (catalystType) {
    case 'EARNINGS':
    case 'GUIDANCE':
    case 'FDA / CLINICAL':
    case 'M&A / DEAL':
      return 1.65;
    case 'ANALYST RATING':
    case 'CONTRACT / PRODUCT':
      return 1.25;
    case 'SEC FILING':
      return 1.05;
    default:
      return 0.85;
  }
}

function getRecencyWeight(ageHours: number): number {
  if (ageHours <= 3) return 1.25;
  if (ageHours <= 8) return 1.1;
  if (ageHours <= 16) return 0.95;
  if (ageHours <= 30) return 0.8;
  return 0.6;
}

function toNewsCatalystItem(item: PreMarketNewsItem, directMention: boolean): NewsCatalystItem {
  return {
    id: item.id,
    title: item.title,
    summary: item.summary,
    publisher: item.publisher,
    sourceFeed: item.sourceFeed,
    link: item.link,
    publishedMs: item.publishedMs,
    publishedAtEt: item.publishedAtEt,
    session: item.session,
    catalystType: item.catalystType,
    sentiment: item.sentiment,
    catalystScore: item.catalystScore,
    directMention,
    preMarketChangePct: item.preMarketChangePct,
  };
}

function mapScoreToCombinedSignal(
  score: number,
  confidence: number,
  alignment: NewsCombinedSignalReport['alignment']
): SignalType {
  const canStrongTrigger = alignment !== 'DIVERGES_FROM_TECHNICAL';
  if (score >= 3 && canStrongTrigger && confidence >= 38) {
    return 'STRONG BUY';
  }
  if (score >= 1) return 'BUY / BULLISH BIAS';
  if (score <= -3 && canStrongTrigger && confidence >= 38) {
    return 'STRONG SELL';
  }
  if (score <= -1) return 'SELL / BEARISH BIAS';
  return 'NEUTRAL / WAIT';
}

function adjustProbabilitiesForCombinedSignal(
  probabilities: SignalProbabilities | undefined,
  combinedSignal: SignalType,
  newsBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL',
  newsScoreDelta: number,
  alignment: NewsCombinedSignalReport['alignment'],
  newsImpactLevel: 'HIGH' | 'MODERATE' | 'LOW' | 'NONE',
  priceReactionPct: number | null,
  topHeadline?: string
): SignalProbabilities | undefined {
  if (!probabilities) return undefined;

  let buy = probabilities.buyProbability;
  let sell = probabilities.sellProbability;
  let noTrade = probabilities.noTradeProbability;

  const baseShift = Math.round(Math.abs(newsScoreDelta) * (alignment === 'NEWS_CATALYST_OVERRIDE' ? 8 : 5));
  const shift = clamp(baseShift, 4, alignment === 'NEWS_CATALYST_OVERRIDE' ? 24 : 15);

  if (alignment === 'DIVERGES_FROM_TECHNICAL' && combinedSignal === 'NEUTRAL / WAIT') {
    const takeBuy = Math.min(Math.max(0, buy - 5), Math.round(shift * 0.6));
    const takeSell = Math.min(Math.max(0, sell - 5), Math.round(shift * 0.4));
    if (takeBuy > 0) {
      buy -= takeBuy;
      noTrade += takeBuy;
    }
    if (takeSell > 0) {
      sell -= takeSell;
      noTrade += takeSell;
    }
  } else if (newsBias === 'BULLISH') {
    const fromSell = Math.min(Math.max(0, sell - 4), Math.round(shift * 0.55));
    const fromNoTrade = Math.min(Math.max(0, noTrade - 4), shift - fromSell);
    sell -= fromSell;
    noTrade -= fromNoTrade;
    buy += fromSell + fromNoTrade;
  } else if (newsBias === 'BEARISH') {
    const fromBuy = Math.min(Math.max(0, buy - 4), Math.round(shift * 0.55));
    const fromNoTrade = Math.min(Math.max(0, noTrade - 4), shift - fromBuy);
    buy -= fromBuy;
    noTrade -= fromNoTrade;
    sell += fromBuy + fromNoTrade;
  }

  buy = Math.max(1, Math.round(buy));
  sell = Math.max(1, Math.round(sell));
  noTrade = Math.max(1, Math.round(noTrade));
  const total = buy + sell + noTrade;
  if (total !== 100) {
    const diff = 100 - total;
    if (combinedSignal.includes('BUY')) buy = Math.max(1, buy + diff);
    else if (combinedSignal.includes('SELL')) sell = Math.max(1, sell + diff);
    else noTrade = Math.max(1, noTrade + diff);
  }

  const predictedDirection: 'BUY' | 'SELL' | 'NO TRADE' = combinedSignal.includes('BUY')
    ? 'BUY'
    : combinedSignal.includes('SELL')
    ? 'SELL'
    : 'NO TRADE';

  const supportingEvidence = [...(probabilities.supportingEvidence || [])];
  const conflictingEvidence = [...(probabilities.conflictingEvidence || [])];
  if (topHeadline && newsBias !== 'NEUTRAL') {
    const reactNote =
      alignment === 'NEWS_CATALYST_OVERRIDE'
        ? `Breaking News Override (${newsBias})`
        : `Live News Catalyst (${newsBias})`;
    const note = `${reactNote}: ${topHeadline.slice(0, 72)}`;
    if (alignment === 'DIVERGES_FROM_TECHNICAL') {
      conflictingEvidence.unshift(note);
    } else {
      supportingEvidence.unshift(note);
    }
  }

  let expectedMovePct = probabilities.expectedMovePct;
  let projectedPricePct = probabilities.projectedPricePct;
  let potentialMaxMovePct = probabilities.potentialMaxMovePct;
  let projectedTargetSource = probabilities.projectedTargetSource;

  if (
    combinedSignal !== 'NEUTRAL / WAIT' &&
    typeof expectedMovePct === 'number' &&
    Number.isFinite(expectedMovePct) &&
    expectedMovePct > 0
  ) {
    const isLong = combinedSignal.includes('BUY');
    const sign = isLong ? 1 : -1;
    const isExpanding =
      alignment === 'CONFIRMS_TECHNICAL' ||
      alignment === 'BREAKS_NEUTRAL_TIE' ||
      alignment === 'NEWS_CATALYST_OVERRIDE';

    if (isExpanding) {
      let expandFactor = newsImpactLevel === 'HIGH' ? 1.22 : newsImpactLevel === 'MODERATE' ? 1.1 : 1.03;
      if (
        priceReactionPct !== null &&
        Number.isFinite(priceReactionPct) &&
        Math.sign(priceReactionPct) === sign &&
        Math.abs(priceReactionPct) >= 2.5
      ) {
        expandFactor += Math.min(0.25, Math.abs(priceReactionPct) / 40);
      }
      expectedMovePct = Number(clamp(expectedMovePct * expandFactor, 0.5, 45).toFixed(2));
      projectedPricePct = Number((sign * expectedMovePct).toFixed(2));
      if (typeof potentialMaxMovePct === 'number' && Number.isFinite(potentialMaxMovePct)) {
        potentialMaxMovePct = Number(
          Math.max(expectedMovePct * 1.18, potentialMaxMovePct * expandFactor).toFixed(2)
        );
      }
      projectedTargetSource =
        alignment === 'NEWS_CATALYST_OVERRIDE'
          ? 'Breaking News + ATR Target'
          : 'Technical + News Catalyst';
    } else if (
      typeof projectedPricePct === 'number' &&
      Number.isFinite(projectedPricePct) &&
      Math.sign(projectedPricePct) !== sign
    ) {
      projectedPricePct = Number((sign * Math.abs(expectedMovePct)).toFixed(2));
    }
  }

  const strengthDelta =
    alignment === 'DIVERGES_FROM_TECHNICAL'
      ? -8
      : alignment === 'NEWS_CATALYST_OVERRIDE'
      ? 12
      : newsBias === 'NEUTRAL'
      ? 0
      : newsImpactLevel === 'HIGH'
      ? 12
      : 8;

  return {
    ...probabilities,
    buyProbability: buy,
    sellProbability: sell,
    noTradeProbability: noTrade,
    predictedDirection,
    expectedMovePct,
    projectedPricePct,
    potentialMaxMovePct,
    projectedTargetSource,
    signalStrength: clamp(Math.round((probabilities.signalStrength ?? 50) + strengthDelta), 5, 100),
    supportingEvidence: supportingEvidence.slice(0, 8),
    conflictingEvidence: conflictingEvidence.slice(0, 8),
  };
}

export function combineTechnicalAndNewsSignal(
  evaluation: EvaluationResult,
  rawNewsItems: PreMarketNewsItem[],
  options: CombineNewsSignalOptions = {}
): EvaluationResult {
  const lookbackHours = options.lookbackHours ?? 72;
  const nowMs = options.nowMs ?? Date.now();
  const companyNameHint = options.companyName || evaluation.name;

  if (options.asOfMs != null) {
    const regularReport: NewsCombinedSignalReport = {
      mode: 'REGULAR_REGIME',
      hasNews: false,
      lookbackHours,
      newsCount: 0,
      directNewsCount: 0,
      catalystStrength: 0,
      newsBias: 'NEUTRAL',
      newsScoreDelta: 0,
      confidenceDelta: 0,
      newsImpactLevel: 'NONE',
      reactionLabel: 'Historical As-Of Backtest',
      priceReactionPct: null,
      technicalSignal: evaluation.signal,
      technicalScore: evaluation.score,
      technicalConfidence: evaluation.confidence,
      technicalGrade: evaluation.grade,
      technicalBuyProb: evaluation.probabilities?.buyProbability,
      technicalSellProb: evaluation.probabilities?.sellProbability,
      technicalNoTradeProb: evaluation.probabilities?.noTradeProbability,
      combinedSignal: evaluation.signal,
      combinedScore: evaluation.score,
      combinedConfidence: evaluation.confidence,
      combinedGrade: evaluation.grade,
      alignment: 'NO_NEWS_REGULAR_REGIME',
      summary:
        'Historical as-of backtest active — using pure regular quantitative regime without future/live news.',
      catalysts: [],
    };
    return { ...evaluation, newsSignal: regularReport };
  }

  const maxAgeMs = lookbackHours * 3_600_000;
  const recentItems = (rawNewsItems || []).filter((item) => {
    const ageMs = nowMs - item.publishedMs;
    return Number.isFinite(item.publishedMs) && ageMs >= -60_000 && ageMs <= maxAgeMs;
  });

  const tagged = recentItems.map((item) => ({
    item,
    directMention: isDirectTickerNewsItem(item, evaluation.symbol, companyNameHint),
  }));
  const directItems = tagged.filter((entry) => entry.directMention);

  if (directItems.length === 0) {
    const regularReport: NewsCombinedSignalReport = {
      mode: 'REGULAR_REGIME',
      hasNews: false,
      lookbackHours,
      newsCount: 0,
      directNewsCount: 0,
      catalystStrength: 0,
      newsBias: 'NEUTRAL',
      newsScoreDelta: 0,
      confidenceDelta: 0,
      newsImpactLevel: 'NONE',
      reactionLabel: 'Pure Technical Regime',
      priceReactionPct: null,
      technicalSignal: evaluation.signal,
      technicalScore: evaluation.score,
      technicalConfidence: evaluation.confidence,
      technicalGrade: evaluation.grade,
      technicalBuyProb: evaluation.probabilities?.buyProbability,
      technicalSellProb: evaluation.probabilities?.sellProbability,
      technicalNoTradeProb: evaluation.probabilities?.noTradeProbability,
      combinedSignal: evaluation.signal,
      combinedScore: evaluation.score,
      combinedConfidence: evaluation.confidence,
      combinedGrade: evaluation.grade,
      alignment: 'NO_NEWS_REGULAR_REGIME',
      summary: `No recent direct news found for ${evaluation.symbol} in the past ${lookbackHours}h — signal remains on the regular ${evaluation.detailedRegime || evaluation.regime} quantitative regime.`,
      catalysts: [],
    };
    return { ...evaluation, newsSignal: regularReport };
  }

  let weightedDirSum = 0;
  let maxCatalystScore = 0;
  let priceReactionPct: number | null = null;
  let freshestAgeHours = Infinity;

  for (const { item } of directItems) {
    const ageHours = Math.max(0, (nowMs - item.publishedMs) / 3_600_000);
    if (ageHours < freshestAgeHours) freshestAgeHours = ageHours;

    const catW = getCatalystTypeWeight(item.catalystType);
    const recW = getRecencyWeight(ageHours);
    let sentSign = 0;
    if (item.sentiment === 'BULLISH') sentSign = 1;
    else if (item.sentiment === 'BEARISH') sentSign = -1;
    else if (
      item.preMarketChangePct !== null &&
      Number.isFinite(item.preMarketChangePct) &&
      Math.abs(item.preMarketChangePct) >= 2.5
    ) {
      sentSign = item.preMarketChangePct > 0 ? 0.45 : -0.45;
    }

    weightedDirSum += sentSign * catW * recW;
    if (item.catalystScore > maxCatalystScore) {
      maxCatalystScore = item.catalystScore;
    }
    if (
      item.preMarketChangePct !== null &&
      Number.isFinite(item.preMarketChangePct) &&
      (priceReactionPct === null || Math.abs(item.preMarketChangePct) > Math.abs(priceReactionPct))
    ) {
      priceReactionPct = item.preMarketChangePct;
    }
  }

  // Amplify score delta when real-time extended/pre-market price moves meaningfully confirm breaking news
  if (priceReactionPct !== null && Math.abs(priceReactionPct) >= 2.5) {
    const moveSign = Math.sign(priceReactionPct);
    if (Math.abs(weightedDirSum) >= 0.38 && Math.sign(weightedDirSum) === moveSign) {
      weightedDirSum += moveSign * clamp((Math.abs(priceReactionPct) / 10) * 0.9, 0.25, 1.15);
    } else if (Math.abs(weightedDirSum) < 0.38 && Math.abs(priceReactionPct) >= 4.0) {
      weightedDirSum += moveSign * clamp(0.5 + (Math.abs(priceReactionPct) - 4) * 0.12, 0.5, 1.35);
    }
  }

  const newsBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    weightedDirSum >= 0.38 ? 'BULLISH' : weightedDirSum <= -0.38 ? 'BEARISH' : 'NEUTRAL';

  const newsScoreDelta =
    newsBias === 'NEUTRAL'
      ? 0
      : Number(clamp(weightedDirSum * 1.05, -3.5, 3.5).toFixed(1));

  const priceMoveBonus =
    priceReactionPct !== null && Math.abs(priceReactionPct) >= 3
      ? Math.min(16, Math.round(Math.abs(priceReactionPct) * 1.6))
      : 0;

  const catalystStrength = clamp(
    Math.round(
      Math.max(
        maxCatalystScore * 0.76 + (freshestAgeHours <= 4 ? 8 : 0),
        Math.min(100, directItems.length * 14 + Math.abs(weightedDirSum) * 26 + priceMoveBonus)
      )
    ),
    15,
    100
  );

  const newsImpactLevel: 'HIGH' | 'MODERATE' | 'LOW' =
    catalystStrength >= 72 ||
    (maxCatalystScore >= 78 && Math.abs(newsScoreDelta) >= 1.6) ||
    (priceReactionPct !== null && Math.abs(priceReactionPct) >= 5.0 && Math.abs(newsScoreDelta) >= 1.4)
      ? 'HIGH'
      : Math.abs(newsScoreDelta) >= 0.85 || catalystStrength >= 50
      ? 'MODERATE'
      : 'LOW';

  const techScore = evaluation.score;
  const techSignal = evaluation.signal;
  const techConfidence = evaluation.confidence;
  const techGrade = evaluation.grade;

  let alignment: NewsCombinedSignalReport['alignment'] = 'NEUTRAL_CATALYST';
  let combinedScore = techScore;
  let confidenceDelta = 0;
  let combinedConfidence = techConfidence;
  let combinedSignal: SignalType = techSignal;

  if (newsBias !== 'NEUTRAL') {
    if (techScore === 0) {
      alignment = 'BREAKS_NEUTRAL_TIE';
      confidenceDelta = clamp(Math.round(Math.abs(newsScoreDelta) * 7), 6, 18);
    } else if (
      (techScore > 0 && newsBias === 'BULLISH') ||
      (techScore < 0 && newsBias === 'BEARISH')
    ) {
      alignment = 'CONFIRMS_TECHNICAL';
      confidenceDelta = clamp(Math.round(Math.abs(newsScoreDelta) * 5.5), 4, 15);
    } else {
      const priceConflictsWithNews =
        priceReactionPct !== null &&
        ((newsBias === 'BULLISH' && priceReactionPct <= -2.0) ||
          (newsBias === 'BEARISH' && priceReactionPct >= 2.0));
      const priceConfirmsNews =
        priceReactionPct !== null &&
        ((newsBias === 'BULLISH' && priceReactionPct >= 3.0) ||
          (newsBias === 'BEARISH' && priceReactionPct <= -3.0));

      const canOverrideMildTech =
        Math.abs(techScore) <= 2 && Math.abs(newsScoreDelta) >= 2.1 && newsImpactLevel === 'HIGH';
      const canOverrideStrongTech =
        Math.abs(techScore) >= 3 &&
        Math.abs(newsScoreDelta) >= 3.1 &&
        newsImpactLevel === 'HIGH' &&
        priceConfirmsNews;

      if (!priceConflictsWithNews && (canOverrideMildTech || canOverrideStrongTech)) {
        alignment = 'NEWS_CATALYST_OVERRIDE';
        confidenceDelta = priceConfirmsNews
          ? clamp(Math.round(Math.abs(newsScoreDelta) * 2.5), 4, 10)
          : 2;
      } else {
        alignment = 'DIVERGES_FROM_TECHNICAL';
        confidenceDelta = -clamp(Math.round(Math.abs(newsScoreDelta) * 6), 5, 14);
      }
    }

    if (alignment === 'NEWS_CATALYST_OVERRIDE') {
      const newsSign = newsBias === 'BULLISH' ? 1 : -1;
      const netMagnitude = Math.max(
        1,
        Math.round(Math.abs(newsScoreDelta) - Math.abs(techScore) * 0.35 + (newsImpactLevel === 'HIGH' ? 0.6 : 0))
      );
      combinedScore = newsSign * Math.min(6, netMagnitude);
    } else {
      const rawCombined = clamp(techScore + newsScoreDelta, -6, 6);
      combinedScore =
        Math.abs(rawCombined) < 0.75
          ? 0
          : Math.sign(rawCombined) * Math.min(6, Math.max(1, Math.round(Math.abs(rawCombined))));
    }

    combinedConfidence = clamp(Math.round(techConfidence + confidenceDelta), 20, 95);
    combinedSignal = mapScoreToCombinedSignal(combinedScore, combinedConfidence, alignment);
  }

  const combinedGrade = classifyCombinedGrade(combinedConfidence, Math.abs(combinedScore));

  let reactionLabel = 'Monitor Neutral Headlines';
  if (alignment === 'NEWS_CATALYST_OVERRIDE') {
    reactionLabel = 'Breaking News Override';
  } else if (alignment === 'CONFIRMS_TECHNICAL') {
    reactionLabel = newsImpactLevel === 'HIGH' ? 'High-Impact Catalyst Surge' : 'Catalyst + Technical Alignment';
  } else if (alignment === 'BREAKS_NEUTRAL_TIE') {
    reactionLabel = newsImpactLevel === 'HIGH' ? 'News-Driven Breakout' : 'News Breaks Tie';
  } else if (alignment === 'DIVERGES_FROM_TECHNICAL') {
    reactionLabel = 'News-Technical Conflict';
  }

  const orderedCatalysts: NewsCatalystItem[] = [
    ...directItems.map((d) => toNewsCatalystItem(d.item, true)),
    ...tagged.filter((t) => !t.directMention).slice(0, 2).map((d) => toNewsCatalystItem(d.item, false)),
  ].slice(0, 8);

  const topHeadline = directItems[0].item.title;
  const topCatType = directItems[0].item.catalystType;
  const priceTag =
    priceReactionPct !== null && Math.abs(priceReactionPct) >= 1.5
      ? ` (extended reaction ${priceReactionPct > 0 ? '+' : ''}${priceReactionPct.toFixed(1)}%)`
      : '';

  let summary = '';
  if (alignment === 'NEWS_CATALYST_OVERRIDE') {
    summary = `High-impact breaking ${newsBias.toLowerCase()} catalyst (${topCatType})${priceTag} overrode the lagging ${techSignal} technical setup → Combined ${combinedSignal} (${combinedScore > 0 ? `+${combinedScore}` : combinedScore}, ${combinedConfidence}% conf).`;
  } else if (alignment === 'CONFIRMS_TECHNICAL') {
    summary = `${directItems.length} direct ${newsBias.toLowerCase()} news catalyst(s) (${topCatType})${priceTag} reinforce the ${techSignal} technical setup → Combined ${combinedSignal} (${combinedScore > 0 ? `+${combinedScore}` : combinedScore}, ${combinedConfidence}% conf).`;
  } else if (alignment === 'BREAKS_NEUTRAL_TIE') {
    summary = `Technical indicators alone are balanced (${techSignal}), so ${directItems.length} recent ${newsBias.toLowerCase()} catalyst(s)${priceTag} drive the Combined Signal to ${combinedSignal} (${combinedScore > 0 ? `+${combinedScore}` : combinedScore}).`;
  } else if (alignment === 'DIVERGES_FROM_TECHNICAL') {
    summary = `${newsBias} news catalyst (${topCatType}) conflicts with the ${techSignal} technical posture → Combined ${combinedSignal} with moderated conviction (${combinedConfidence}%).`;
  } else {
    summary = `${directItems.length} recent company news item(s) detected with neutral directional consensus; Combined Signal holds the ${combinedSignal} technical reading.`;
  }

  const updatedProbs = adjustProbabilitiesForCombinedSignal(
    evaluation.probabilities,
    combinedSignal,
    newsBias,
    newsScoreDelta,
    alignment,
    newsImpactLevel,
    priceReactionPct,
    topHeadline
  );

  let entryZone = evaluation.entryZone;
  let stopLoss = evaluation.stopLoss;
  let takeProfit = evaluation.takeProfit;
  let takeProfit2 = evaluation.takeProfit2;
  let tpPct = evaluation.tpPct;
  let tp2Pct = evaluation.tp2Pct;
  let slPct = evaluation.slPct;
  let riskReward = evaluation.riskReward;
  let finalProbs = updatedProbs;
  let executionPlan = evaluation.deskSummary?.executionPlan || '';

  if (combinedSignal === 'NEUTRAL / WAIT') {
    if (techSignal !== 'NEUTRAL / WAIT') {
      entryZone = null;
      stopLoss = null;
      takeProfit = null;
      takeProfit2 = null;
      tpPct = null;
      tp2Pct = null;
      slPct = null;
      riskReward = null;
      if (finalProbs) {
        finalProbs = {
          ...finalProbs,
          expectedMovePct: 0,
          projectedPricePct: 0,
        };
      }
      executionPlan =
        'Stand aside (NO TRADE) — technical setup and live news catalyst are in direct conflict; await confirmation.';
    }
  } else {
    const isLong = combinedSignal.includes('BUY');
    const levelsWrongDirection =
      takeProfit !== null &&
      evaluation.price > 0 &&
      ((isLong && takeProfit <= evaluation.price) || (!isLong && takeProfit >= evaluation.price));

    if ((!entryZone || stopLoss === null || takeProfit === null || levelsWrongDirection) && evaluation.price > 0) {
      const safeAtr = evaluation.atr > 0 ? evaluation.atr : evaluation.price * 0.025;
      const volMult = newsImpactLevel === 'HIGH' ? 1.25 : 1.0;
      if (isLong) {
        entryZone = {
          low: roundPrice(Math.max(0.01, evaluation.price - 0.35 * safeAtr)),
          high: roundPrice(evaluation.price + 0.15 * safeAtr),
        };
        stopLoss = roundPrice(Math.max(0.01, evaluation.price - 1.5 * safeAtr * volMult));
        takeProfit = roundPrice(evaluation.price + 2.6 * safeAtr * volMult);
        takeProfit2 = roundPrice(evaluation.price + 4.2 * safeAtr * volMult);
        tpPct = Number((((takeProfit - evaluation.price) / evaluation.price) * 100).toFixed(2));
        tp2Pct = Number((((takeProfit2 - evaluation.price) / evaluation.price) * 100).toFixed(2));
        slPct = Number((((evaluation.price - stopLoss) / evaluation.price) * 100).toFixed(2));
      } else {
        entryZone = {
          low: roundPrice(Math.max(0.01, evaluation.price - 0.15 * safeAtr)),
          high: roundPrice(evaluation.price + 0.35 * safeAtr),
        };
        stopLoss = roundPrice(evaluation.price + 1.5 * safeAtr * volMult);
        takeProfit = roundPrice(Math.max(0.01, evaluation.price - 2.6 * safeAtr * volMult));
        takeProfit2 = roundPrice(Math.max(0.01, evaluation.price - 4.2 * safeAtr * volMult));
        tpPct = Number((((evaluation.price - takeProfit) / evaluation.price) * 100).toFixed(2));
        tp2Pct = Number((((evaluation.price - takeProfit2) / evaluation.price) * 100).toFixed(2));
        slPct = Number((((stopLoss - evaluation.price) / evaluation.price) * 100).toFixed(2));
      }
      riskReward = slPct && slPct > 0 && tpPct ? Number((tpPct / slPct).toFixed(2)) : 1.73;
    }

    if (
      finalProbs &&
      ((finalProbs.projectedPricePct ?? 0) === 0 ||
        (isLong && (finalProbs.projectedPricePct ?? 0) < 0) ||
        (!isLong && (finalProbs.projectedPricePct ?? 0) > 0))
    ) {
      const estMove = tpPct && tpPct > 0 ? Number((tpPct * 0.65).toFixed(2)) : 2.5;
      finalProbs = {
        ...finalProbs,
        expectedMovePct: estMove,
        projectedPricePct: Number(((isLong ? 1 : -1) * estMove).toFixed(2)),
        projectedTargetSource:
          alignment === 'NEWS_CATALYST_OVERRIDE'
            ? 'Breaking News + ATR Target'
            : 'ATR + News Catalyst Target',
      };
    }

    if ((techSignal === 'NEUTRAL / WAIT' || alignment === 'NEWS_CATALYST_OVERRIDE') && entryZone && takeProfit !== null) {
      executionPlan = `${alignment === 'NEWS_CATALYST_OVERRIDE' ? '[News Override] ' : ''}${isLong ? 'Long' : 'Short'} catalyst setup entry ${entryZone.low} – ${entryZone.high} (stop ${stopLoss}, TP1 ${takeProfit}, ${isLong ? '+' : '-'}${Math.abs(tpPct ?? 0)}%).`;
    }
  }

  const newsReason =
    newsBias !== 'NEUTRAL'
      ? `${reactionLabel} (${newsBias}, ${newsImpactLevel} impact, ${directItems.length} direct headline${directItems.length > 1 ? 's' : ''}, delta ${newsScoreDelta > 0 ? `+${newsScoreDelta}` : newsScoreDelta}): "${topHeadline.slice(0, 90)}"`
      : `Live News Monitor (${directItems.length} direct headline${directItems.length > 1 ? 's' : ''}, Neutral consensus): "${topHeadline.slice(0, 90)}"`;

  const updatedReasons = [newsReason, ...(evaluation.reasons || [])];
  const updatedWarnings = [...(evaluation.warnings || [])];
  if (alignment === 'DIVERGES_FROM_TECHNICAL') {
    updatedWarnings.unshift(
      `News Divergence: ${newsBias} headline flow conflicts with ${techSignal} technicals — size cautiously.`
    );
  } else if (alignment === 'NEWS_CATALYST_OVERRIDE') {
    updatedWarnings.unshift(
      `Technical Lag Override: Breaking ${newsBias.toLowerCase()} catalyst overrode prior ${techSignal} technical posture — expect elevated headline volatility.`
    );
  }

  const deskSummary: DeskSummary = {
    ...(evaluation.deskSummary || { verdict: '', executionPlan: '', riskWarning: '', source: 'quant-engine' }),
    verdict: `${evaluation.symbol} (${reactionLabel}): ${techSignal} technicals (score ${techScore > 0 ? `+${techScore}` : techScore}) + ${newsBias} live news (${directItems.length} catalyst${directItems.length > 1 ? 's' : ''}) → Combined ${combinedSignal} (Grade ${combinedGrade}, ${combinedConfidence}% conf).`,
    executionPlan,
    riskWarning:
      alignment === 'DIVERGES_FROM_TECHNICAL' || alignment === 'NEWS_CATALYST_OVERRIDE'
        ? updatedWarnings[0]
        : evaluation.deskSummary?.riskWarning ||
          'Monitor incoming headline volatility alongside structural pivot invalidation.',
  };

  const combinedReport: NewsCombinedSignalReport = {
    mode: 'COMBINED_TECHNICAL_NEWS',
    hasNews: true,
    lookbackHours,
    newsCount: orderedCatalysts.length,
    directNewsCount: directItems.length,
    catalystStrength,
    newsBias,
    newsScoreDelta,
    confidenceDelta,
    newsImpactLevel,
    reactionLabel,
    priceReactionPct,
    technicalSignal: techSignal,
    technicalScore: techScore,
    technicalConfidence: techConfidence,
    technicalGrade: techGrade,
    technicalBuyProb: evaluation.probabilities?.buyProbability,
    technicalSellProb: evaluation.probabilities?.sellProbability,
    technicalNoTradeProb: evaluation.probabilities?.noTradeProbability,
    combinedSignal,
    combinedScore,
    combinedConfidence,
    combinedGrade,
    alignment,
    summary,
    catalysts: orderedCatalysts,
  };

  return {
    ...evaluation,
    signal: combinedSignal,
    score: combinedScore,
    confidence: combinedConfidence,
    grade: combinedGrade,
    probabilities: finalProbs,
    entryZone,
    stopLoss,
    takeProfit,
    takeProfit2,
    tpPct,
    tp2Pct,
    slPct,
    riskReward,
    reasons: updatedReasons,
    warnings: updatedWarnings,
    deskSummary,
    newsSignal: combinedReport,
  };
}
