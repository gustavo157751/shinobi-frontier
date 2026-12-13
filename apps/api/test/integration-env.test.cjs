'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');

/**
 * Testes do helper de ambiente de integração (issue #30, B10).
 *
 * O helper lê `process.env` na carga do módulo, então cada cenário roda num
 * processo filho com o env controlado, sem depender do env da suíte atual
 * (que no CI já tem DATABASE_URL/REDIS_URL definidos).
 */

const SCRIPT =
  "const env = require('./integration-env.cjs');" +
  'process.stdout.write(JSON.stringify(env));';

function loadHelper(env) {
  try {
    const stdout = execFileSync(process.execPath, ['-e', SCRIPT], {
      cwd: __dirname,
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, flags: JSON.parse(stdout) };
  } catch (error) {
    return { ok: false, stderr: String(error.stderr ?? '') };
  }
}

test('sem CI e sem DATABASE_URL/REDIS_URL, os testes de integração pulam', () => {
  const result = loadHelper({});
  assert.equal(result.ok, true);
  assert.deepEqual(result.flags, {
    databaseAvailable: false,
    redisAvailable: false,
  });
});

test('sem CI e com as variáveis definidas, a integração está disponível', () => {
  const result = loadHelper({
    DATABASE_URL: 'postgresql://localhost:5432/teste',
    REDIS_URL: 'redis://localhost:6379',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.flags, {
    databaseAvailable: true,
    redisAvailable: true,
  });
});

test('no CI, DATABASE_URL ausente falha a carga em vez de pular', () => {
  const result = loadHelper({ CI: 'true', REDIS_URL: 'redis://localhost:6379' });
  assert.equal(result.ok, false);
  assert.match(result.stderr, /DATABASE_URL não definida no CI/);
});

test('no CI, REDIS_URL ausente falha a carga em vez de pular', () => {
  const result = loadHelper({
    CI: 'true',
    DATABASE_URL: 'postgresql://localhost:5432/teste',
  });
  assert.equal(result.ok, false);
  assert.match(result.stderr, /REDIS_URL não definida no CI/);
});

test('no CI com as variáveis definidas, a integração está disponível', () => {
  const result = loadHelper({
    CI: 'true',
    DATABASE_URL: 'postgresql://localhost:5432/teste',
    REDIS_URL: 'redis://localhost:6379',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.flags, {
    databaseAvailable: true,
    redisAvailable: true,
  });
});
