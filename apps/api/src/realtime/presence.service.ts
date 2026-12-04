import { Injectable } from '@nestjs/common';
import { MemoryPresenceStore, PresenceStore, RedisPresenceStore } from './presence.store';
import { RedisService } from '../redis/redis.service';

export type PresenceSnapshot = {
  online: number;
  store: 'redis' | 'memory';
  updatedAt: string;
};

/**
 * Mantém a contagem de shinobis online. Cada conexão Socket.IO é registrada
 * individualmente para que abas duplicadas não inflem o contador e para que o
 * jogador só saia do mundo quando a última aba for fechada.
 *
 * Cada conexão tem a sua chave com TTL no Redis (issue #26): sem heartbeat
 * a presença expira sozinha, então um processo morto não deixa fantasma. A
 * remoção é por conexão, nunca do usuário inteiro — fechar uma aba não tira
 * da contagem quem segue online em outra instância (issue #27).
 *
 * A contagem é "melhor esforço": se o Redis ficar indisponível no meio da
 * sessão, a fonte passa a ser a memória local desta instância.
 */
@Injectable()
export class PresenceService {
  private readonly connections = new Map<string, Set<string>>();
  private readonly memoryStore = new MemoryPresenceStore();
  private readonly redisStore: RedisPresenceStore;

  constructor(private readonly redis: RedisService) {
    this.redisStore = new RedisPresenceStore(redis);
  }

  async join(userId: string, connectionId: string): Promise<PresenceSnapshot> {
    const sessions = this.connections.get(userId) ?? new Set<string>();
    sessions.add(connectionId);
    this.connections.set(userId, sessions);
    // Registra cada conexão individualmente no store ativo.
    await this.activeStore().add(userId, connectionId);
    return this.snapshot();
  }

  async leave(userId: string, connectionId: string): Promise<PresenceSnapshot> {
    const sessions = this.connections.get(userId);
    if (!sessions) return this.snapshot();
    sessions.delete(connectionId);
    if (sessions.size === 0) this.connections.delete(userId);
    // Remove só a chave desta conexão, das duas fontes: a ativa pode ter
    // mudado durante a sessão. O DEL é idempotente e não toca as outras
    // conexões do mesmo usuário.
    await Promise.all([
      this.redisStore.remove(userId, connectionId),
      this.memoryStore.remove(userId, connectionId),
    ]);
    return this.snapshot();
  }

  /**
   * Renova o TTL da presença desta conexão (heartbeat, issue #26). Sem
   * renovação a chave expira e o jogador some da contagem sozinho. O
   * heartbeat vai para o store ativo, o que também recupera a presença
   * quando a fonte muda no meio da sessão (ex.: o Redis volta ao ar).
   */
  async heartbeat(userId: string, connectionId: string): Promise<void> {
    await this.activeStore().heartbeat(userId, connectionId);
  }

  async snapshot(): Promise<PresenceSnapshot> {
    return {
      online: await this.activeStore().count(),
      store: this.redis.isAvailable() ? 'redis' : 'memory',
      updatedAt: new Date().toISOString(),
    };
  }

  /** Jogadores online nesta instância, independente da fonte compartilhada. */
  localPlayers(): number {
    return this.connections.size;
  }

  private activeStore(): PresenceStore {
    return this.redis.isAvailable() ? this.redisStore : this.memoryStore;
  }
}
