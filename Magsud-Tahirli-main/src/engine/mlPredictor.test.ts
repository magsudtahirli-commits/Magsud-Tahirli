import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateDirectionalExpectedMovePct } from './mlPredictor';

test('directional expected move discounts weak direction edge and no-trade probability', () => {
  const weak = estimateDirectionalExpectedMovePct({
    buyProbability: 45, sellProbability: 40, noTradeProbability: 15,
    expectedMoveAbsPct: 5, roundTripCostPct: 0.2,
  });
  const strong = estimateDirectionalExpectedMovePct({
    buyProbability: 80, sellProbability: 10, noTradeProbability: 10,
    expectedMoveAbsPct: 5, roundTripCostPct: 0.2,
  });
  assert.equal(weak, 0);
  assert.ok(strong > 0);
  assert.ok(strong < 5);
});

test('directional expected move is zero when direction has no edge or trade is all no-trade', () => {
  assert.equal(estimateDirectionalExpectedMovePct({
    buyProbability: 50, sellProbability: 50, noTradeProbability: 0,
    expectedMoveAbsPct: 4, roundTripCostPct: 0.1,
  }), 0);
  assert.equal(estimateDirectionalExpectedMovePct({
    buyProbability: 0, sellProbability: 0, noTradeProbability: 100,
    expectedMoveAbsPct: 4, roundTripCostPct: 0.1,
  }), 0);
});
