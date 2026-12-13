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
 *
 * Failover/failback (issue #30, M5): o mapa local `connections` é a fonte
 * da verdade desta instância. Quando o store ativo muda (Redis cai ou
 * volta), o novo store é repopulado a partir dele — antes, o `join` só
 * escrevia no store ativo do momento e a troca de fonte deixava a
 * contagem furada até o próximo heartbeat de cada conexão. O `snapshot`
 * ainda usa o maior entre a contagem do store e os jogadores locais,
 * para não subcontar durante a transição.
 */
@Injectable()
export class PresenceService {
  private readonly connections = new Map<string, Set<string>>();
  private readonly memoryStore = new MemoryPresenceStore();
  private readonly redisStore: RedisPresenceStore;
  private lastActiveStore: 'redis' | 'memory' | null = null;

  constructor(private readonly redis: RedisService) {
    this.redisStore = new RedisPresenceStore(redis);
  }

  async join(userId: string, connectionId: string): Promise<PresenceSnapshot> {
    const sessions = this.connections.get(userId) ?? new Set<string>();
    sessions.add(connectionId);
    this.connections.set(userId, sessions);
    // Registra cada conexão individualmente no store ativo.
    await (await this.activeStore()).add(userId, connectionId);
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
    await (await this.activeStore()).heartbeat(userId, connectionId);
  }

  async snapshot(): Promise<PresenceSnapshot> {
    const store = await this.activeStore();
    const counted = await store.count();
    return {
      // Durante a transição entre fontes o store pode ainda não ter
      // todas as conexões locais (a repopulação é assíncrona): o piso
      // é o que esta instância sabe que está online. O Redis conta
      // todas as instâncias, por isso o máximo — nunca a soma.
      online: Math.max(counted, this.localPlayers()),
      store: this.redis.isAvailable() ? 'redis' : 'memory',
      updatedAt: new Date().toISOString(),
    };
  }

  /** Jogadores online nesta instância, independente da fonte compartilhada. */
  localPlayers(): number {
    return this.connections.size;
  }

  /**
   * Store ativo no momento, repopulado a partir do mapa local quando a
   * fonte muda. A repopulação re-registra cada conexão viva desta
   * instância no novo store; uma falha aqui não derruba o `join` nem o
   * `snapshot` — o próximo heartbeat completa a recuperação.
   */
  private async activeStore(): Promise<PresenceStore> {
    const label: 'redis' | 'memory' = this.redis.isAvailable() ? 'redis' : 'memory';
    const store = label === 'redis' ? this.redisStore : this.memoryStore;
    if (label !== this.lastActiveStore) {
      this.lastActiveStore = label;
      await this.repopulate(store);
    }
    return store;
  }

  private async repopulate(store: PresenceStore): Promise<void> {
    for (const [userId, connectionIds] of this.connections) {
      for (const connectionId of connectionIds) {
        try {
          await store.add(userId, connectionId);
        } catch {
          // Melhor esforço: o heartbeat de cada conexão repõe o resto.
        }
      }
    }
  }
}
