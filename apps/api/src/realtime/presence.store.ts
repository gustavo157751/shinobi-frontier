import { RedisService } from '../redis/redis.service';

/** Tempo de vida de cada chave de presença por conexão (issue #26). */
export const PRESENCE_TTL_SECONDS = 60;

/** Prefixo das chaves de presença por conexão no Redis. */
export const PRESENCE_KEY_PREFIX = 'sf:presence:conn';

/**
 * Armazenamento da presença de jogadores. Cada conexão Socket.IO tem a sua
 * própria chave com TTL: várias abas do mesmo jogador contam como um único
 * shinobi online, e uma presença sem heartbeat expira sozinha — se o processo
 * morrer ou a conexão cair sem disconnect limpo, não sobra fantasma no Redis.
 *
 * A remoção também é por conexão e idempotente: fechar uma aba só apaga a
 * chave daquela conexão, nunca a de outra sessão do mesmo usuário — nem a de
 * outra instância (o SREM global que causava a subcontagem da issue #27).
 */
export interface PresenceStore {
  add(userId: string, connectionId: string): Promise<void>;
  heartbeat(userId: string, connectionId: string): Promise<void>;
  remove(userId: string, connectionId: string): Promise<void>;
  count(): Promise<number>;
}

function connectionKey(prefix: string, userId: string, connectionId: string): string {
  return `${prefix}:${userId}:${connectionId}`;
}

function userIdFromKey(prefix: string, key: string): string | null {
  const rest = key.slice(prefix.length + 1);
  const userId = rest.split(':')[0];
  return userId ? userId : null;
}

export class MemoryPresenceStore implements PresenceStore {
  private readonly connections = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    ttlMs: number = PRESENCE_TTL_SECONDS * 1000,
    now: () => number = () => Date.now(),
  ) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  async add(userId: string, connectionId: string): Promise<void> {
    this.connections.set(
      connectionKey(PRESENCE_KEY_PREFIX, userId, connectionId),
      this.now() + this.ttlMs,
    );
  }

  async heartbeat(userId: string, connectionId: string): Promise<void> {
    await this.add(userId, connectionId);
  }

  async remove(userId: string, connectionId: string): Promise<void> {
    this.connections.delete(connectionKey(PRESENCE_KEY_PREFIX, userId, connectionId));
  }

  async count(): Promise<number> {
    this.prune();
    const users = new Set<string>();
    for (const key of this.connections.keys()) {
      const userId = userIdFromKey(PRESENCE_KEY_PREFIX, key);
      if (userId) users.add(userId);
    }
    return users.size;
  }

  private prune(): void {
    const now = this.now();
    for (const [key, expiresAt] of this.connections) {
      if (expiresAt <= now) this.connections.delete(key);
    }
  }
}

/**
 * Fonte compartilhada entre instâncias da API. Se o Redis cair durante a
 * operação, a escrita é ignorada e a contagem degrada para `0` em vez de
 * lançar erro — presença nunca deve impedir o jogador de entrar no mundo.
 */
export class RedisPresenceStore implements PresenceStore {
  constructor(
    private readonly redis: RedisService,
    private readonly keyPrefix: string = PRESENCE_KEY_PREFIX,
    private readonly ttlSeconds: number = PRESENCE_TTL_SECONDS,
  ) {}

  async add(userId: string, connectionId: string): Promise<void> {
    await this.redis.withClient((client) =>
      client.set(this.keyFor(userId, connectionId), '1', 'EX', this.ttlSeconds),
    );
  }

  async heartbeat(userId: string, connectionId: string): Promise<void> {
    await this.add(userId, connectionId);
  }

  async remove(userId: string, connectionId: string): Promise<void> {
    await this.redis.withClient((client) => client.del(this.keyFor(userId, connectionId)));
  }

  async count(): Promise<number> {
    const users = await this.redis.withClient(async (client) => {
      const found = new Set<string>();
      let cursor = '0';
      do {
        const [next, keys] = await client.scan(cursor, 'MATCH', `${this.keyPrefix}:*`, 'COUNT', 100);
        cursor = next;
        for (const key of keys) {
          const userId = userIdFromKey(this.keyPrefix, key);
          if (userId) found.add(userId);
        }
      } while (cursor !== '0');
      return found.size;
    });
    return users ?? 0;
  }

  private keyFor(userId: string, connectionId: string): string {
    return connectionKey(this.keyPrefix, userId, connectionId);
  }
}
