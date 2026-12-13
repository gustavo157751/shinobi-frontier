import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    // Prisma 7: o client não tem mais driver embutido nem lê a URL do
    // schema — a conexão é do driver adapter (@prisma/adapter-pg), com a
    // mesma DATABASE_URL de antes. O ConfigModule já carregou o .env em
    // process.env quando este provider é instanciado (ver main.ts). Sem a
    // variável, falha rápido com a causa, em vez de o pg tentar os padrões
    // dele (localhost/usuário do SO) em silêncio.
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL ausente: defina-a no ambiente ou no arquivo .env antes de subir a API.',
      );
    }
    super({ adapter: new PrismaPg({ connectionString }) });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
