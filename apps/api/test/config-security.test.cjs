const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const {
  DEV_WEB_ORIGIN,
  envFilePaths,
  resolveApiPort,
  resolveWebOrigin,
  validateEnv,
} = require('../dist/config/env');
const { SECURITY_HEADERS, securityHeadersMiddleware } = require('../dist/config/security-headers');
const { sessionCookieName, useHostSessionCookie } = require('../dist/auth/account.util');

/**
 * Validação de env no boot e headers/cookie de segurança (issue #30,
 * M11/M12/M13/B2): a API deve falhar rápido com configuração inválida em
 * vez de subir com fallback fraco, e nunca expor a origem errada.
 */
const savedNodeEnv = process.env.NODE_ENV;
const savedSameSite = process.env.AUTH_COOKIE_SAME_SITE;

afterEach(() => {
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
  if (savedSameSite === undefined) delete process.env.AUTH_COOKIE_SAME_SITE;
  else process.env.AUTH_COOKIE_SAME_SITE = savedSameSite;
});

test('resolveApiPort: padrão 3000, aceita porta válida e rejeita inválida', () => {
  assert.equal(resolveApiPort({}), 3000);
  assert.equal(resolveApiPort({ API_PORT: '8080' }), 8080);
  assert.throws(() => resolveApiPort({ API_PORT: 'abc' }), /API_PORT inválido/);
  assert.throws(() => resolveApiPort({ API_PORT: '0' }), /API_PORT inválido/);
  assert.throws(() => resolveApiPort({ API_PORT: '65536' }), /API_PORT inválido/);
  assert.throws(() => resolveApiPort({ API_PORT: '3000.5' }), /API_PORT inválido/);
});

test('resolveWebOrigin: normaliza uma só vez e descarta caminho/query', () => {
  assert.equal(resolveWebOrigin({}), DEV_WEB_ORIGIN);
  assert.equal(DEV_WEB_ORIGIN, 'http://localhost:5173');
  assert.equal(
    resolveWebOrigin({ WEB_ORIGIN: 'https://app.exemplo.com/caminho?x=1' }),
    'https://app.exemplo.com',
  );
  assert.equal(resolveWebOrigin({ WEB_ORIGIN: 'https://app.exemplo.com:8443/' }), 'https://app.exemplo.com:8443');
  assert.throws(() => resolveWebOrigin({ WEB_ORIGIN: 'ftp://app.exemplo.com' }), /WEB_ORIGIN inválido/);
  assert.throws(() => resolveWebOrigin({ WEB_ORIGIN: 'não-é-url' }), /WEB_ORIGIN inválido/);
});

test('resolveWebOrigin: em produção exige origem pública, sem localhost', () => {
  assert.throws(
    () => resolveWebOrigin({ NODE_ENV: 'production' }),
    /WEB_ORIGIN ausente/,
  );
  assert.throws(
    () => resolveWebOrigin({ NODE_ENV: 'production', WEB_ORIGIN: 'http://localhost:5173' }),
    /localhost em produção/,
  );
  assert.equal(
    resolveWebOrigin({ NODE_ENV: 'production', WEB_ORIGIN: 'https://app.exemplo.com' }),
    'https://app.exemplo.com',
  );
});

test('validateEnv: valida porta e origem juntas no boot', () => {
  assert.deepEqual(validateEnv({}), { apiPort: 3000, webOrigin: DEV_WEB_ORIGIN });
  assert.deepEqual(
    validateEnv({ API_PORT: '4000', WEB_ORIGIN: 'https://app.exemplo.com' }),
    { apiPort: 4000, webOrigin: 'https://app.exemplo.com' },
  );
  assert.throws(() => validateEnv({ API_PORT: 'NaN' }), /API_PORT inválido/);
});

test('envFilePaths: caminhos relativos ao arquivo, não ao diretório de execução', () => {
  const paths = envFilePaths();
  assert.equal(paths.length, 2);
  assert.ok(paths[0].endsWith('/apps/api/.env'));
  assert.ok(paths[1].endsWith('/.env'));
  assert.ok(!paths[1].endsWith('/apps/api/.env'));
});

test('securityHeadersMiddleware: aplica HSTS, nosniff, DENY e no-referrer', () => {
  const headers = {};
  let nextCalled = false;
  securityHeadersMiddleware({}, { setHeader: (name, value) => { headers[name] = value; } }, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(headers['Strict-Transport-Security'], SECURITY_HEADERS['Strict-Transport-Security']);
  assert.match(headers['Strict-Transport-Security'], /^max-age=63072000/);
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['Cross-Origin-Opener-Policy'], 'same-origin');
});

test('sessionCookieName: sf_session em dev, __Host-sf_session em produção', () => {
  delete process.env.NODE_ENV;
  delete process.env.AUTH_COOKIE_SAME_SITE;
  assert.equal(useHostSessionCookie(), false);
  assert.equal(sessionCookieName(), 'sf_session');

  process.env.NODE_ENV = 'production';
  assert.equal(useHostSessionCookie(), true);
  assert.equal(sessionCookieName(), '__Host-sf_session');
});

test('sessionCookieName: sameSite none também usa __Host- mesmo fora de produção', () => {
  delete process.env.NODE_ENV;
  process.env.AUTH_COOKIE_SAME_SITE = 'none';
  assert.equal(useHostSessionCookie(), true);
  assert.equal(sessionCookieName(), '__Host-sf_session');
});
