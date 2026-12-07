import type { DeskSummary } from '../types/market';

export type NdjsonLineParseResult =
  | { ok: true; data: any }
  | { ok: false; isHtml: boolean };

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes('text/html') || lower.includes('application/xhtml');
}

export function looksLikeHtmlPayload(text: string): boolean {
  const trimmed = text.trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<')
  );
}

export function safeParseNdjsonLine(line: string): NdjsonLineParseResult {
  const trimmed = line.trim();
  if (!trimmed) {
    return { ok: false, isHtml: false };
  }
  if (looksLikeHtmlPayload(trimmed)) {
    return { ok: false, isHtml: true };
  }
  try {
    return { ok: true, data: JSON.parse(trimmed) };
  } catch {
    return { ok: false, isHtml: looksLikeHtmlPayload(trimmed) };
  }
}

export async function safeReadJsonResponse<T = any>(res: Response): Promise<T | null> {
  const contentType = res.headers.get('content-type') || '';
  if (isHtmlContentType(contentType)) {
    return null;
  }
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed || looksLikeHtmlPayload(trimmed)) {
    return null;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

/**
 * Parses partial or complete streaming Gemini output structured with
 * VERDICT:, EXECUTION_PLAN:, and RISK_WARNING: headers into a DeskSummary.
 */
export function parseStreamingDeskSummary(rawText: string): DeskSummary {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\*\*\s*(VERDICT|EXECUTION[ _]PLAN|RISK[ _]WARNING)\s*:?\s*\*\*/gi, '$1:');

  const headerRegex = /(?:^|\n)\s*(?:[-*#]+\s*)?(VERDICT|EXECUTION[ _]PLAN|RISK[ _]WARNING)\s*:\s*/gi;
  const matches: Array<{ key: 'verdict' | 'executionPlan' | 'riskWarning'; contentStart: number; headerStart: number }> = [];

  let m: RegExpExecArray | null;
  while ((m = headerRegex.exec(cleaned)) !== null) {
    const label = m[1].toUpperCase().replace(/\s+/g, '_');
    const key =
      label === 'VERDICT'
        ? 'verdict'
        : label === 'EXECUTION_PLAN'
        ? 'executionPlan'
        : 'riskWarning';
    matches.push({
      key,
      headerStart: m.index,
      contentStart: m.index + m[0].length,
    });
  }

  const out: DeskSummary = {
    verdict: '',
    executionPlan: '',
    riskWarning: '',
    source: 'gemini-ai',
  };

  if (matches.length === 0) {
    out.verdict = cleaned.trim();
    return out;
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].headerStart : cleaned.length;
    const body = cleaned.slice(cur.contentStart, nextStart).trim();
    if (body) {
      out[cur.key] = body;
    }
  }

  return out;
}

