const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  configureDatabaseUrl,
  findPrismaCli,
  readDatabaseUrl,
} = require('../scripts/prisma-dev.cjs');

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');

// O .env de desenvolvimento fica fora do repositório, mas, se existir um
// .env local com DATABASE_URL, o fallback do .env.example nem é alcançado:
// nesses casos os testes de rejeição são pulados, não falhados.
function localEnvHasDatabaseUrl() {
  return ['.env', path.join('apps', 'api', '.env')].some(
    (relative) => readDatabaseUrl(path.join(repositoryRoot, relative)) !== undefined,
  );
}

function withEnv(overrides, run) {
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('finds the Prisma CLI through its installed package bin entry', () => {
  const cliPath = findPrismaCli();
  assert.ok(cliPath, 'Prisma CLI should be installed by npm ci');
  assert.equal(fs.existsSync(cliPath), true);
});

test('readDatabaseUrl lê a DATABASE_URL, remove aspas e ignora outras chaves', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prisma-dev-test-'));
  try {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, 'OUTRA=1\nDATABASE_URL="postgres://x:5432/db"\n');
    assert.equal(readDatabaseUrl(file), 'postgres://x:5432/db');
    assert.equal(readDatabaseUrl(path.join(dir, 'inexistente')), undefined);
    fs.writeFileSync(file, 'SEM_URL=1\n');
    assert.equal(readDatabaseUrl(file), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('configureDatabaseUrl mantém uma DATABASE_URL explícita, em qualquer ambiente', () => {
  withEnv({ DATABASE_URL: 'postgres://explicita:5432/db', NODE_ENV: 'production' }, () => {
    configureDatabaseUrl();
    assert.equal(process.env.DATABASE_URL, 'postgres://explicita:5432/db');
  });
});

test('configureDatabaseUrl rejeita o fallback fora de dev', (t) => {
  if (localEnvHasDatabaseUrl()) {
    t.skip('há um .env local com DATABASE_URL; o fallback nem seria alcançado');
    return;
  }
  withEnv({ DATABASE_URL: undefined, NODE_ENV: 'test' }, () => {
    assert.throws(
      () => configureDatabaseUrl(),
      /Defina DATABASE_URL explicitamente fora do ambiente de desenvolvimento/,
    );
  });
});

test('configureDatabaseUrl rejeita o marcador CHANGE_ME do .env.example em dev', (t) => {
  if (localEnvHasDatabaseUrl()) {
    t.skip('há um .env local com DATABASE_URL; o fallback nem seria alcançado');
    return;
  }
  // O .env.example do repositório só traz marcadores: a URL de exemplo
  // nunca pode virar a DATABASE_URL efetiva.
  const exampleUrl = readDatabaseUrl(path.join(repositoryRoot, '.env.example'));
  assert.ok(exampleUrl, '.env.example deve declarar DATABASE_URL');
  assert.match(exampleUrl, /CHANGE_ME/);
  withEnv({ DATABASE_URL: undefined, NODE_ENV: 'development' }, () => {
    assert.throws(() => configureDatabaseUrl(), /DATABASE_URL ausente/);
  });
});
