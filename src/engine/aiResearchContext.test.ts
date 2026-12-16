import assert from 'node:assert/strict';
import test from 'node:test';
import { isFundamentalNewsQuestion } from './aiResearchContext';

test('identifies company fundamentals and news questions for context retrieval', () => {
  assert.equal(isFundamentalNewsQuestion("Explain Apple's latest earnings"), true);
  assert.equal(isFundamentalNewsQuestion('What does this SEC filing mean for AAPL?'), true);
  assert.equal(isFundamentalNewsQuestion('How do I reverse a linked list?'), false);
});
