import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

export type RedisStatus = 'connected' | 'disabled' | 'unavailable';

/** Par de clientes Redis do adapter Socket.IO: um publica, o outro assina. */
export interface RedisAdapterClients {
  pubClient: Redis;
  subClient: Redis;
}

/**
 * Backoff de reconexão do Redis (issue #30, M4): exponencial com teto de
 * 30s e SEM corte definitivo. Antes, `retryStrategy` retornava `null`
 * após 3 tentativas e o ioredis parava de reconectar para sempre — o
 * status ficava em `unavailable` até o próximo restart, mesmo com o
 * Redis de volta ao ar.
 */
export const REDIS_RECONNECT_BASE_DELAY_MS = 250;
export const REDIS_MAX_RETRY_DELAY_MS = 30_000;

export function redisRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt) || 1);
  return Math.min(REDIS_RECONNECT_BASE_DELAY_MS * 2 ** (safeAttempt - 1), REDIS_MAX_RETRY_DELAY_MS);
}

/**
 * Conexão Redis opcional. Redis é infraestrutura auxiliar (presença, cache e
 * filas): se `REDIS_URL` não estiver definida ou o servidor estiver fora do ar,
 * a API continua funcionando com os recursos locais em memória.
 *
 * Recuperação (issue #30, M4): o `retryStrategy` nunca devolve `null`, então
 * o ioredis segue tentando sozinho; além disso, o evento `ready` restaura o
 * status para `connected` e uma falha no boot (ou no meio da operação)
 * agenda uma nova tentativa com backoff. Recriar o adapter Socket.IO ao
 * recuperar NÃO faz parte deste PR: isso toca `main.ts`, que a PR #47
 * (aberta) modifica — fica como follow-up após o merge dela.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private status: RedisStatus = 'disabled';
  private lastError: string | null = null;
  private redisUrl: string | null = null;
  private adapterClients: RedisAdapterClients | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private destroyed = false;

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
      retryStrategy: (attempt) => redisRetryDelayMs(attempt),
    });
    client.on('error', (error: Error) => {
      this.lastError = error.message;
    });
    // O ioredis reconecta sozinho (retryStrategy sem corte); o `ready`
    // é o que traz o status de volta para `connected` — antes só havia
    // o `end` marcando `unavailable`, sem nada no caminho de volta.
    client.on('ready', () => {
      this.reconnectAttempts = 0;
      if (this.status !== 'connected') {
        this.status = 'connected';
        this.logger.log('Conexão Redis (re)estabelecida.');
      }
    });
    client.on('end', () => {
      if (this.status === 'connected') this.status = 'unavailable';
      this.scheduleReconnect();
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
      this.scheduleReconnect();
    }
  }

  async onModuleDestroy() {
    this.destroyed = true;
    this.clearReconnectTimer();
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
   * reconexão não têm mais corte definitivo (issue #30, M4).
   */
  createAdapterClients(): RedisAdapterClients | null {
    if (this.adapterClients) return this.adapterClients;
    if (!this.redisUrl || this.status !== 'connected') return null;
    const pubClient = new Redis(this.redisUrl, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: (attempt) => redisRetryDelayMs(attempt),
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
   * degradam a conexão em vez de derrubar a requisição que a originou, e
   * agendam a recuperação em vez de deixar o status travado em `unavailable`.
   */
  async withClient<T>(operation: (client: Redis) => Promise<T>): Promise<T | null> {
    if (!this.client || this.status !== 'connected') return null;
    try {
      return await operation(this.client);
    } catch (error) {
      this.status = 'unavailable';
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Falha ao operar no Redis (${this.lastError}); degradando para memória local.`);
      this.scheduleReconnect();
      return null;
    }
  }

  async health(): Promise<{ status: RedisStatus; error?: string }> {
    if (!this.client || this.status === 'disabled') return { status: 'disabled' };
    const pong = await this.withClient((client) => client.ping());
    if (pong === 'PONG') return { status: 'connected' };
    return { status: 'unavailable', ...(this.lastError ? { error: this.lastError } : {}) };
  }

  /**
   * Agenda uma tentativa de reconexão com backoff (teto de 30s). Não faz
   * nada quando o Redis nunca foi configurado, quando já há um timer
   * pendente ou quando o serviço foi destruído. Se o ioredis já estiver
   * reconectando por conta própria, a tentativa é dispensada.
   */
  private scheduleReconnect(): void {
    if (!this.redisUrl || !this.client || this.destroyed || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const delayMs = redisRetryDelayMs(this.reconnectAttempts);
    this.logger.warn(`Tentando reconectar ao Redis em ${delayMs}ms (tentativa ${this.reconnectAttempts}).`);
    const timer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnect();
    }, delayMs);
    // Não segura o processo (nem os testes) só por causa do timer.
    if (typeof timer.unref === 'function') timer.unref();
    this.reconnectTimer = timer;
  }

  private async attemptReconnect(): Promise<void> {
    if (this.destroyed || !this.client) return;
    // O ioredis já está no meio de uma reconexão: o `ready` dele resolve.
    if (['connecting', 'reconnecting', 'ready'].includes(this.client.status)) return;
    try {
      await this.client.connect();
      await this.client.ping();
      this.reconnectAttempts = 0;
      this.status = 'connected';
      this.logger.log('Conexão Redis restabelecida após falha.');
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.scheduleReconnect();
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
