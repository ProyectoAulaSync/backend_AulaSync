const assert = require('node:assert/strict');
const test = require('node:test');
const {
  RATE_LIMIT_MAX_EVENTS,
  RATE_LIMIT_WINDOW_MS,
  clearSocketRateLimit,
  consumeRateLimit,
  consumeSocketRateLimit,
} = require('../dist/rateLimit.js');

test('allows rapid events up to the named limit and rejects the next event', () => {
  let timestamps = [];
  for (let index = 0; index < RATE_LIMIT_MAX_EVENTS; index += 1) {
    const result = consumeRateLimit(timestamps, index);
    assert.equal(result.allowed, true);
    timestamps = result.timestamps;
  }

  const limited = consumeRateLimit(timestamps, RATE_LIMIT_MAX_EVENTS);
  assert.equal(limited.allowed, false);
  assert.equal(limited.retryAfterMs, RATE_LIMIT_WINDOW_MS - RATE_LIMIT_MAX_EVENTS);
});

test('accepts events after the rolling window expires', () => {
  const fullWindow = Array.from({ length: RATE_LIMIT_MAX_EVENTS }, (_, index) => index);
  const result = consumeRateLimit(fullWindow, RATE_LIMIT_WINDOW_MS);
  assert.equal(result.allowed, true);
});

test('socket history can be cleared repeatedly without retaining the socket', () => {
  assert.equal(consumeSocketRateLimit('socket-test', 0).allowed, true);
  assert.equal(clearSocketRateLimit('socket-test'), true);
  assert.equal(clearSocketRateLimit('socket-test'), false);
});
