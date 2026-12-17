import { FundamentalAnalysisResult } from '../types/fundamental';
import { PreMarketNewsItem } from '../types/premarketNews';

export function isFundamentalNewsQuestion(text: string): boolean {
  return /\b(fundamental|fundamentals|financial statement|earnings|revenue|profit|cash flow|valuation|news|headline|filing|guidance|clinical trial|fda|acquisition|merger|analyst rating|business update)\b/i.test(text);
}

export function isTechnicalAnalysisQuestion(text: string): boolean {
  return /\b(technical(?:s| analysis)?|indicator|indicators|rsi|macd|adx|vwap|support|resistance|chart pattern|price action|trend|entry|stop[- ]loss|take[- ]profit|breakout|signal|setup)\b/i.test(
    text
  );
}

export function buildCompactFundamentalNewsContext(
  symbol: string,
  analysis: FundamentalAnalysisResult | null,
  newsItems: PreMarketNewsItem[]
): string {
  const financialMetrics = analysis
    ? Object.entries(analysis.sections).flatMap(([section, metrics]) =>
        metrics.slice(0, 3).map((metric) => ({
          section,
          label: metric.label,
          value: metric.displayValue,
          period: metric.periodLabel,
          benchmark: metric.benchmarkNote.slice(0, 160),
        }))
      )
    : [];

  return JSON.stringify({
    symbol,
    fundamentals: analysis
      ? {
          companyName: analysis.companyName,
          fetchedAt: analysis.fetchedAt,
          latestReportingPeriod: analysis.latestReportingPeriod,
          dataSource: analysis.dataSource,
          sourceNotes: analysis.sourceNotes.slice(0, 5),
          overallScore: analysis.overallScore,
          classification: analysis.classification,
          verdict: analysis.verdict,
          dataCompletenessPct: analysis.dataCompletenessPct,
          categories: Object.values(analysis.categories).map((category) => ({
            label: category.label,
            score: category.score,
            maxScore: category.weight,
            summary: category.summary,
          })),
          thesis: {
            headline: analysis.thesis.headline,
            strengths: analysis.thesis.biggestStrengths.slice(0, 3),
            weaknesses: analysis.thesis.biggestWeaknesses.slice(0, 3),
            keyRisks: analysis.thesis.keyRisks.slice(0, 4),
          },
          metrics: financialMetrics.slice(0, 15),
        }
      : { status: 'unavailable' },
    recentNews: newsItems.length
      ? newsItems.slice(0, 6).map((item) => ({
          publishedAt: item.publishedAtEt,
          publisher: item.publisher,
          source: item.sourceFeed,
          headline: item.title,
          summary: item.summary.slice(0, 500),
          catalystType: item.catalystType,
          sentimentLabel: item.sentiment,
          sourceUrl: item.link,
        }))
      : { status: 'no recent headlines available' },
  });
}
