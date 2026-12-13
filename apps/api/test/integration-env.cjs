'use strict';

/**
 * Ambiente dos testes de integração (issue #30, B10).
 *
 * Localmente, sem `DATABASE_URL`/`REDIS_URL`, os testes de integração pulam
 * (`skip: !databaseAvailable`) para a suíte rodar sem Postgres/Redis de pé.
 * No CI isso é um risco: uma regressão de env transformaria a suíte em
 * "verde vazio", pulando tudo sem ninguém notar. Por isso, com `CI` setado
 * (o GitHub Actions sempre define `CI=true`), variável ausente lança erro
 * na carga do arquivo e falha a suíte inteira, de forma barulhenta.
 */

const inCi = Boolean(process.env.CI) && process.env.CI !== 'false';

function integrationEnvAvailable(name) {
  if (process.env[name]) return true;
  if (inCi) {
    throw new Error(
      `${name} não definida no CI: os testes de integração pulariam ` +
        'silenciosamente e a suíte ficaria verde sem testar nada ' +
        '(issue #30, B10). Defina a variável no workflow ou corrija o passo de testes.',
    );
  }
  return false;
}

const databaseAvailable = integrationEnvAvailable('DATABASE_URL');
const redisAvailable = integrationEnvAvailable('REDIS_URL');

module.exports = { databaseAvailable, redisAvailable };
