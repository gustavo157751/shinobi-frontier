const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  AuthThrottleService,
  authThrottleKey,
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_ATTEMPT_WINDOW_MS,
  LOGIN_FAILURES_BEFORE_LOCKOUT,
  LOGIN_LOCKOUT_BASE_MS,
  REGISTER_ATTEMPT_LIMIT,
  REGISTER_ATTEMPT_WINDOW_MS,
} = require('../dist/auth/auth-throttle.service');
const { WsThrottle } = require('../dist/realtime/ws-throttle');

const NOW = 1_700_000_000_000;

test('login: permite 5 tentativas por minuto por IP + e-mail e barra a 6ª', () => {
  const throttle = new AuthThrottleService();
  const key = authThrottleKey('login', '203.0.113.10', 'aoi@example.com');
  for (let i = 0; i < LOGIN_ATTEMPT_LIMIT; i += 1) {
    assert.equal(throttle.checkAttempt(key, LOGIN_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS, NOW + i * 1000).allowed, true);
  }
  const blocked = throttle.checkAttempt(key, LOGIN_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS, NOW + 5000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= 60);
  // A janela reabre depois de 1 minuto.
  assert.equal(throttle.checkAttempt(key, LOGIN_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS, NOW + 61_000).allowed, true);
});

test('login: 5 falhas em 10 minutos bloqueiam, e o bloqueio não é estendido por tentativas bloqueadas', () => {
  const throttle = new AuthThrottleService();
  const key = authThrottleKey('login', '203.0.113.10', 'aoi@example.com');
  for (let i = 0; i < LOGIN_FAILURES_BEFORE_LOCKOUT; i += 1) {
    throttle.recordFailure(key, NOW + i * 1000);
  }
  assert.ok(throttle.lockoutRemainingSeconds(key, NOW + 5000) > 0);
  // Tentativa durante o bloqueio não reinicia o relógio.
  throttle.recordFailure(key, NOW + 10_000);
  assert.ok(throttle.lockoutRemainingSeconds(key, NOW + 10_000) <= LOGIN_LOCKOUT_BASE_MS / 1000);
  // Bloqueio expira. O bloqueio começa na 5ª falha (NOW + 4000), não na 1ª.
  assert.equal(
    throttle.lockoutRemainingSeconds(
      key,
      NOW + (LOGIN_FAILURES_BEFORE_LOCKOUT - 1) * 1000 + LOGIN_LOCKOUT_BASE_MS + 1000,
    ),
    0,
  );
});

test('login: bloqueio progressivo dobra a cada sequência de falhas e sucesso limpa tudo', () => {
  const throttle = new AuthThrottleService();
  const key = authThrottleKey('login', '203.0.113.10', 'aoi@example.com');
  const lock = (start) => {
    for (let i = 0; i < LOGIN_FAILURES_BEFORE_LOCKOUT; i += 1) throttle.recordFailure(key, start + i * 1000);
    // Mede no instante da 5ª falha, quando o bloqueio começa: o restante é
    // a duração cheia (60s, depois 120s), não 59s/119s.
    return throttle.lockoutRemainingSeconds(key, start + (LOGIN_FAILURES_BEFORE_LOCKOUT - 1) * 1000);
  };
  assert.equal(lock(NOW), LOGIN_LOCKOUT_BASE_MS / 1000);
  assert.equal(lock(NOW + 120_000), (LOGIN_LOCKOUT_BASE_MS * 2) / 1000);
  throttle.recordSuccess(key);
  assert.equal(throttle.lockoutRemainingSeconds(key, NOW + 300_000), 0);
  assert.equal(lock(NOW + 300_000), LOGIN_LOCKOUT_BASE_MS / 1000);
});

test('login: falhas de um e-mail não bloqueiam outro e-mail do mesmo IP', () => {
  const throttle = new AuthThrottleService();
  const keyA = authThrottleKey('login', '203.0.113.10', 'aoi@example.com');
  const keyB = authThrottleKey('login', '203.0.113.10', 'ren@example.com');
  for (let i = 0; i < LOGIN_FAILURES_BEFORE_LOCKOUT; i += 1) throttle.recordFailure(keyA, NOW + i * 1000);
  assert.ok(throttle.lockoutRemainingSeconds(keyA, NOW + 5000) > 0);
  assert.equal(throttle.lockoutRemainingSeconds(keyB, NOW + 5000), 0);
  assert.equal(authThrottleKey('login', '203.0.113.10', '  AOI@Example.com '), keyA);
});

test('registro: permite 3 tentativas por minuto por IP', () => {
  const throttle = new AuthThrottleService();
  const key = authThrottleKey('register', '203.0.113.20');
  for (let i = 0; i < REGISTER_ATTEMPT_LIMIT; i += 1) {
    assert.equal(throttle.checkAttempt(key, REGISTER_ATTEMPT_LIMIT, REGISTER_ATTEMPT_WINDOW_MS, NOW + i * 1000).allowed, true);
  }
  assert.equal(throttle.checkAttempt(key, REGISTER_ATTEMPT_LIMIT, REGISTER_ATTEMPT_WINDOW_MS, NOW + 5000).allowed, false);
});

test('websocket: limita world:move a 20/s e world:ping a 10/s por socket', () => {
  const throttle = new WsThrottle();
  for (let i = 0; i < 20; i += 1) {
    assert.equal(throttle.check('socket-1', 'world:move', NOW + i * 10).decision, 'ok');
  }
  assert.equal(throttle.check('socket-1', 'world:move', NOW + 250).decision, 'limited');
  for (let i = 0; i < 10; i += 1) {
    assert.equal(throttle.check('socket-1', 'world:ping', NOW + i * 10).decision, 'ok');
  }
  assert.equal(throttle.check('socket-1', 'world:ping', NOW + 150).decision, 'limited');
  // Outro socket não é afetado.
  assert.equal(throttle.check('socket-2', 'world:move', NOW + 300).decision, 'ok');
});

test('websocket: violações repetidas derrubam a conexão e remove() limpa o estado', () => {
  const throttle = new WsThrottle();
  let decision = 'ok';
  for (let i = 0; i < 20; i += 1) {
    for (let j = 0; j < 20; j += 1) {
      assert.equal(throttle.check('socket-1', 'world:move', NOW + i * 2000 + j).decision, 'ok');
    }
    decision = throttle.check('socket-1', 'world:move', NOW + i * 2000 + 100).decision;
    if (i < 19) assert.equal(decision, 'limited');
  }
  assert.equal(decision, 'disconnect');
  throttle.remove('socket-1');
  assert.equal(throttle.check('socket-1', 'world:move', NOW + 100_000).decision, 'ok');
});

test('websocket: aviso de rate-limited é emitido no máximo uma vez por segundo', () => {
  const throttle = new WsThrottle();
  for (let i = 0; i < 20; i += 1) throttle.check('socket-1', 'world:move', NOW + i * 10);
  const first = throttle.check('socket-1', 'world:move', NOW + 250);
  const second = throttle.check('socket-1', 'world:move', NOW + 500);
  assert.equal(first.decision, 'limited');
  assert.equal(first.notify, true);
  assert.equal(second.notify, false);
});
