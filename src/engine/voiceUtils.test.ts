import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkTextForSpeech, stripMarkdownForSpeech } from './voiceUtils.ts';

test('stripMarkdownForSpeech removes markdown syntax, links, tables, code blocks, and emojis cleanly', () => {
  const input = [
    '## NVDA Setup 🚀',
    '**STRONG BUY** at `$135.40` with [live source](https://example.com/news).',
    '| Metric | Value |',
    '| --- | --- |',
    '| Target | +12.5% |',
    '| Stop | -4.2% |',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');

  const out = stripMarkdownForSpeech(input);
  assert.ok(!out.includes('##'));
  assert.ok(!out.includes('**'));
  assert.ok(!out.includes('`'));
  assert.ok(!out.includes('https://'));
  assert.ok(!out.includes('|'));
  assert.ok(!out.includes('🚀'));
  assert.ok(out.includes('NVDA Setup'));
  assert.ok(out.includes('STRONG BUY'));
  assert.ok(out.includes('$135.40'));
  assert.ok(out.includes('live source'));
  assert.ok(out.includes('Target, +12.5%'));
  assert.ok(out.includes('Code snippet omitted.'));
});

test('chunkTextForSpeech preserves full text and respects maxLen at sentence boundaries', () => {
  const longText = [
    'First sentence with NVDA trading higher on strong volume.',
    'Second sentence covers support near one hundred thirty dollars.',
    'Third sentence explains resistance and the fourteen day projected target.',
    'Fourth sentence summarizes key macro and earnings risks to monitor closely.',
  ].join(' ');

  const chunks = chunkTextForSpeech(longText, 120);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.length <= 120, `Chunk exceeded maxLen: ${c.length}`);
  }
  assert.equal(chunks.join(' '), longText);
});

test('chunkTextForSpeech handles single very long sentence without dropping words', () => {
  const runOn = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const chunks = chunkTextForSpeech(runOn, 50);
  assert.ok(chunks.length > 3);
  assert.equal(chunks.join(' '), runOn);
});
