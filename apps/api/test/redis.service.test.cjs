const assert = require('node:assert/strict');
const { test } = require('node:test');

// Backoff de reconexão do Redis (issue #30, M4): a função é pura e vive em
// `redis.service.ts`, exportada para ser testável sem subir cliente nenhum.
const {
  redisRetryDelayMs,
  REDIS_RECONNECT_BASE_DELAY_MS,
  REDIS_MAX_RETRY_DELAY_MS,
} = require('../dist/redis/redis.service');

test('backoff começa em 250 ms e dobra a cada tentativa', () => {
  assert.equal(REDIS_RECONNECT_BASE_DELAY_MS, 250);
  assert.equal(redisRetryDelayMs(1), 250);
  assert.equal(redisRetryDelayMs(2), 500);
  assert.equal(redisRetryDelayMs(3), 1000);
  assert.equal(redisRetryDelayMs(4), 2000);
  assert.equal(redisRetryDelayMs(5), 4000);
  assert.equal(redisRetryDelayMs(6), 8000);
  assert.equal(redisRetryDelayMs(7), 16000);
});

test('backoff tem teto de 30 s e nunca retorna null', () => {
  assert.equal(REDIS_MAX_RETRY_DELAY_MS, 30_000);
  assert.equal(redisRetryDelayMs(8), 30_000);
  assert.equal(redisRetryDelayMs(9), 30_000);
  assert.equal(redisRetryDelayMs(100), 30_000);
  assert.equal(redisRetryDelayMs(1000), 30_000);
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const delay = redisRetryDelayMs(attempt);
    assert.equal(typeof delay, 'number', `tentativa ${attempt} deve devolver número`);
    assert.ok(delay !== null && delay > 0 && delay <= 30_000);
  }
});

test('tentativas inválidas caem no primeiro atraso em vez de quebrar', () => {
  assert.equal(redisRetryDelayMs(0), 250);
  assert.equal(redisRetryDelayMs(-3), 250);
  assert.equal(redisRetryDelayMs(1.5), 250);
});
