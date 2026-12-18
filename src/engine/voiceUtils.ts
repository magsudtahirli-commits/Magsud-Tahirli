/**
 * Cleans Markdown formatting so browser Text-to-Speech reads AI replies naturally.
 */
export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown) return '';

  let text = markdown;

  // Replace fenced code blocks with a brief spoken note
  text = text.replace(/```[\s\S]*?```/g, ' Code snippet omitted. ');

  // Remove HTML tags if any
  text = text.replace(/<[^>]+>/g, ' ');

  // Replace markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1');

  // Remove bare URLs
  text = text.replace(/https?:\/\/\S+/g, '');

  // Simplify markdown table separator lines (| --- | --- |)
  text = text.replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/gm, '');

  // Clean table row pipes into readable pauses
  text = text.replace(/^\s*\|(.+)\|\s*$/gm, (_m, inner: string) => {
    const cells = inner
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean);
    return cells.length > 0 ? `${cells.join(', ')}. ` : '';
  });

  // Remove heading markers, blockquotes, horizontal rules
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*([-*_]){3,}\s*$/gm, ' ');

  // Replace list bullets with gentle sentence separation
  text = text.replace(/^\s*[-*•]\s+/gm, '');
  text = text.replace(/^\s*\d+\.\s+/gm, '');

  // Strip inline emphasis/code markers
  text = text.replace(/(\*\*|__|\*|_)/g, '');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/~~([^~]*)~~/g, '$1');

  // Remove pictographic emojis and variation selectors while keeping math/currency/text symbols
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');

  // Normalize punctuation spacing and line breaks into natural pauses
  text = text.replace(/\n{2,}/g, '. ');
  text = text.replace(/\n/g, '. ');
  text = text.replace(/\.\s*\./g, '.');
  text = text.replace(/\s+\./g, '.');
  text = text.replace(/\s{2,}/g, ' ');

  return text.trim();
}

export function pickPreferredSpeechVoice<T extends Pick<SpeechSynthesisVoice, 'name' | 'lang'>>(
  voices: readonly T[]
): T | null {
  const preferredNames = [
    'Microsoft Guy',
    'Microsoft David',
    'Google UK English Male',
    'Google US English',
    'Daniel',
    'Alex',
  ];
  for (const target of preferredNames) {
    const match = voices.find((voice) => voice.name.toLowerCase().includes(target.toLowerCase()));
    if (match) return match;
  }
  return (
    voices.find((voice) => voice.lang.toLowerCase() === 'en-us') ||
    voices.find((voice) => voice.lang.toLowerCase().startsWith('en')) ||
    voices[0] ||
    null
  );
}

/**
 * Splits spoken text into sentence-aware chunks so browser speechSynthesis never
 * truncates long responses mid-sentence.
 */
export function chunkTextForSpeech(text: string, maxLen = 220): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const sentences = cleaned.match(/[^.!?]+[.!?]*\s*/g) || [cleaned];
  const chunks: string[] = [];
  let current = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

    if (!current) {
      if (sentence.length <= maxLen) {
        current = sentence;
      } else {
        // Hard-split exceptionally long run-on sentences on spaces
        const words = sentence.split(/\s+/);
        for (const word of words) {
          if (!current) {
            current = word;
          } else if (current.length + 1 + word.length <= maxLen) {
            current += ` ${word}`;
          } else {
            chunks.push(current);
            current = word;
          }
        }
      }
    } else if (current.length + 1 + sentence.length <= maxLen) {
      current += ` ${sentence}`;
    } else {
      chunks.push(current);
      if (sentence.length <= maxLen) {
        current = sentence;
      } else {
        current = '';
        const words = sentence.split(/\s+/);
        for (const word of words) {
          if (!current) {
            current = word;
          } else if (current.length + 1 + word.length <= maxLen) {
            current += ` ${word}`;
          } else {
            chunks.push(current);
            current = word;
          }
        }
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}
