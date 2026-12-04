import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

export type RedisStatus = 'connected' | 'disabled' | 'unavailable';

/** Par de clientes Redis do adapter Socket.IO: um publica, o outro assina. */
export interface RedisAdapterClients {
  pubClient: Redis;
  subClient: Redis;
}

const MAX_CONNECT_ATTEMPTS = 3;

/**
 * Conexão Redis opcional. Redis é infraestrutura auxiliar (presença, cache e
 * filas): se `REDIS_URL` não estiver definida ou o servidor estiver fora do ar,
 * a API continua funcionando com os recursos locais em memória.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private status: RedisStatus = 'disabled';
  private lastError: string | null = null;
  private redisUrl: string | null = null;
  private adapterClients: RedisAdapterClients | null = null;

  async onModuleInit() {
    const url = process.env.REDIS_URL?.trim();
    this.redisUrl = url ?? null;
    if (!url) {
      this.status = 'disabled';
      this.logger.log('REDIS_URL não definida; recursos compartilhados usam memória local.');
      return;
    }

    const client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: (attempt) => (attempt > MAX_CONNECT_ATTEMPTS ? null : attempt * 250),
    });
    client.on('error', (error: Error) => {
      this.lastError = error.message;
    });
    client.on('end', () => {
      if (this.status === 'connected') this.status = 'unavailable';
    });
    this.client = client;

    try {
      await client.connect();
      await client.ping();
      this.status = 'connected';
      this.logger.log('Conexão Redis estabelecida.');
    } catch (error) {
      this.status = 'unavailable';
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Redis indisponível (${this.lastError}); seguindo com memória local.`);
    }
  }

  async onModuleDestroy() {
    if (this.adapterClients) {
      for (const adapterClient of [this.adapterClients.pubClient, this.adapterClients.subClient]) {
        adapterClient.removeAllListeners();
        adapterClient.disconnect();
      }
      this.adapterClients = null;
    }
    if (!this.client) return;
    this.client.removeAllListeners();
    this.client.disconnect();
    this.client = null;
    this.status = 'disabled';
  }

  isAvailable(): boolean {
    return this.status === 'connected' && this.client !== null;
  }

  getStatus(): RedisStatus {
    return this.status;
  }

  /**
   * Cria o par de clientes pub/sub do adapter Socket.IO (issue #28), a partir
   * da mesma REDIS_URL do cliente principal. O adapter exige duas conexões:
   * um cliente em modo assinante não pode publicar. Retorna null quando o
   * Redis não está disponível no boot — nesse caso o servidor sobe sem
   * adapter (modo single-instance). O par é criado uma só vez e reutilizado;
   * os clientes são fechados no onModuleDestroy.
   *
   * Os clientes conectam sozinhos (sem lazyConnect, como nos exemplos
   * oficiais do adapter) e têm listener de 'error' para uma queda do Redis
   * não derrubar o processo com exceção não tratada. As tentativas de
   * reconexão são limitadas como no cliente principal.
   */
  createAdapterClients(): RedisAdapterClients | null {
    if (this.adapterClients) return this.adapterClients;
    if (!this.redisUrl || this.status !== 'connected') return null;
    const pubClient = new Redis(this.redisUrl, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: (attempt) => (attempt > MAX_CONNECT_ATTEMPTS ? null : attempt * 250),
    });
    const onError = (error: Error) => {
      this.logger.warn(`Adapter Redis indisponível (${error.message}); broadcasts ficam na instância local.`);
    };
    pubClient.on('error', onError);
    const subClient = pubClient.duplicate();
    subClient.on('error', onError);
    this.adapterClients = { pubClient, subClient };
    return this.adapterClients;
  }

  /**
   * Executa uma operação apenas quando o Redis está disponível. Falhas de rede
   * degradam a conexão em vez de derrubar a requisição que a originou.
   */
  async withClient<T>(operation: (client: Redis) => Promise<T>): Promise<T | null> {
    if (!this.client || this.status !== 'connected') return null;
    try {
      return await operation(this.client);
    } catch (error) {
      this.status = 'unavailable';
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Falha ao operar no Redis (${this.lastError}); degradando para memória local.`);
      return null;
    }
  }

  async health(): Promise<{ status: RedisStatus; error?: string }> {
    if (!this.client || this.status === 'disabled') return { status: 'disabled' };
    const pong = await this.withClient((client) => client.ping());
    if (pong === 'PONG') return { status: 'connected' };
    return { status: 'unavailable', ...(this.lastError ? { error: this.lastError } : {}) };
  }
}
