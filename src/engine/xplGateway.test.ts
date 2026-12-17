import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatXplGatewayError,
  isGatewayKeyDatabaseUnavailable,
  shouldRetryXplGatewayRequest,
} from './xplGateway';

test('treats a gateway key-database outage as temporary rather than key rejection', () => {
  const message =
    'The gateway cannot reach its key database; the key has not been rejected. Retry shortly.';

  assert.equal(isGatewayKeyDatabaseUnavailable(message), true);
  assert.equal(shouldRetryXplGatewayRequest(401, message), true);
  assert.match(formatXplGatewayError(message), /key has not been rejected/i);
  assert.match(
    formatXplGatewayError('The gateway cannot reach its key database.'),
    /does not confirm whether your key is valid/i
  );
});

test('retries transient gateway statuses but does not retry explicit invalid-key errors', () => {
  assert.equal(shouldRetryXplGatewayRequest(503, 'Service unavailable'), true);
  assert.equal(shouldRetryXplGatewayRequest(429, 'Rate limited'), true);
  assert.equal(shouldRetryXplGatewayRequest(401, 'API key is invalid'), false);
  assert.equal(isGatewayKeyDatabaseUnavailable('API key is invalid'), false);
});
