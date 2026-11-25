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
