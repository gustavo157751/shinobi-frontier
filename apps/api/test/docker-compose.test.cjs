const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
const compose = fs.readFileSync(path.join(repositoryRoot, 'docker-compose.yml'), 'utf8');
const envExample = fs.readFileSync(path.join(repositoryRoot, '.env.example'), 'utf8');

// Variáveis que carregam segredos: o valor de exemplo tem que ser só um
// marcador, nunca uma senha real ou fraca.
const SECRET_KEYS = [
  'POSTGRES_PASSWORD',
  'DATABASE_URL',
  'REDIS_PASSWORD',
  'REDIS_URL',
  'JWT_SECRET',
];

test('portas do Postgres e do Redis publicadas só no loopback', () => {
  assert.match(compose, /127\.0\.0\.1:5432:5432/);
  assert.match(compose, /127\.0\.0\.1:6379:6379/);
  for (const line of compose.split('\n')) {
    if (/(5432|6379):(5432|6379)/.test(line)) {
      assert.match(line, /127\.0\.0\.1/, `porta exposta fora do loopback: ${line.trim()}`);
    }
  }
});

test('senhas do compose vêm do .env e o Redis exige senha', () => {
  assert.match(compose, /\$\{POSTGRES_PASSWORD:\?/);
  assert.match(compose, /\$\{REDIS_PASSWORD:\?/);
  assert.match(compose, /redis-server --requirepass/);
  for (const line of compose.split('\n')) {
    if (/POSTGRES_PASSWORD|REDIS_PASSWORD/.test(line)) {
      assert.match(line, /\$\{/, `senha fixa no compose: ${line.trim()}`);
    }
  }
});

test('.env.example traz só marcadores CHANGE_ME nos segredos', () => {
  for (const key of SECRET_KEYS) {
    const line = envExample
      .split('\n')
      .find((entry) => entry.startsWith(`${key}=`));
    assert.ok(line, `.env.example deve declarar ${key}`);
    assert.match(line, /CHANGE_ME/, `${key} no .env.example não pode ter valor real`);
  }
});
