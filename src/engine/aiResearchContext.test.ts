import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isFundamentalNewsQuestion,
  isTechnicalAnalysisQuestion,
} from './aiResearchContext';

test('identifies company fundamentals and news questions for context retrieval', () => {
  assert.equal(isFundamentalNewsQuestion("Explain Apple's latest earnings"), true);
  assert.equal(isFundamentalNewsQuestion('What does this SEC filing mean for AAPL?'), true);
  assert.equal(isFundamentalNewsQuestion('How do I reverse a linked list?'), false);
});

test('identifies app technical-analysis questions independently from news questions', () => {
  assert.equal(isTechnicalAnalysisQuestion('Explain AAPL RSI, MACD, and support levels'), true);
  assert.equal(isTechnicalAnalysisQuestion('What are the latest AAPL headlines?'), false);
  assert.equal(
    isFundamentalNewsQuestion('Explain the latest AAPL news and technical signal'),
    true
  );
  assert.equal(
    isTechnicalAnalysisQuestion('Explain the latest AAPL news and technical signal'),
    true
  );
});
