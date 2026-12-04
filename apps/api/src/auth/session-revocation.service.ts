import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/** Prefixo das chaves de tokens revogados no Redis. */
export const REVOKED_TOKEN_KEY_PREFIX = 'sf:revoked:';
/** Limite de revogações guardadas em memória, para um cliente não inflar o mapa sem fim. */
const MAX_REVOKED_KEYS = 10_000;

/**
 * Revogação de sessão (issue #20).
 *
 * Cada JWT carrega um `jti` (id único do token). Ao sair, o `jti` entra numa
 * denylist no Redis (`sf:revoked:<jti>`, com TTL igual à vida restante do
 * token), checada pelo guard HTTP e pelo gateway `/game`. Sem Redis, a
 * revogação é guardada em memória na instância, para a revogação nunca
 * depender de uma única fonte indisponível.
 */
@Injectable()
export class SessionRevocationService {
  private readonly logger = new Logger(SessionRevocationService.name);
  /** jti -> expiração (ms desde epoch). Usado quando o Redis está indisponível. */
  private readonly revokedLocal = new Map<string, number>();

  constructor(private readonly redis: RedisService) {}

  /**
   * Revoga um token (jti) até ele expirar. TTL menor ou igual a zero não
   * revoga nada: o token já expirou sozinho.
   */
  async revoke(jti: string, ttlMs: number, now = Date.now()): Promise<void> {
    if (!jti || ttlMs <= 0) return;
    this.rememberLocal(jti, now + ttlMs, now);
    await this.redis.withClient((client) =>
      client.set(`${REVOKED_TOKEN_KEY_PREFIX}${jti}`, '1', 'PX', Math.floor(ttlMs)),
    );
  }

  /** Verdadeiro quando o token (jti) foi revogado e ainda não expirou. */
  async isRevoked(jti: string, now = Date.now()): Promise<boolean> {
    if (!jti) return false;
    const localExpiry = this.revokedLocal.get(jti);
    if (localExpiry !== undefined) {
      if (localExpiry > now) return true;
      this.revokedLocal.delete(jti);
    }
    const exists = await this.redis.withClient((client) =>
      client.exists(`${REVOKED_TOKEN_KEY_PREFIX}${jti}`),
    );
    return (exists ?? 0) > 0;
  }

  private rememberLocal(jti: string, expiresAt: number, now: number): void {
    for (const [key, expiry] of this.revokedLocal) {
      if (expiry <= now) this.revokedLocal.delete(key);
    }
    if (this.revokedLocal.size >= MAX_REVOKED_KEYS) {
      const oldest = this.revokedLocal.keys().next().value;
      if (oldest !== undefined) this.revokedLocal.delete(oldest);
    }
    this.revokedLocal.set(jti, expiresAt);
  }
}
