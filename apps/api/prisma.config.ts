import { defineConfig, env } from 'prisma/config';

// Prisma 7: a URL do datasource saiu do schema.prisma (erro P1012) e passou
// a viver aqui, para os comandos da CLI (generate/migrate). Quem define
// DATABASE_URL continua sendo o scripts/prisma-dev.cjs: ele lê o .env,
// aplica as proteções de desenvolvimento (rejeita o marcador CHANGE_ME e o
// fallback fora de dev) e exporta a variável antes de chamar a CLI. Por
// isso não há import de dotenv aqui — o Prisma 7 não carrega .env sozinho,
// e duplicar a leitura furaria aquelas proteções.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
