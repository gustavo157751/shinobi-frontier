/**
 * Limite de mensagens por conexão no gateway Socket.IO (`/game`, issue #18).
 *
 * Classe pura, sem dependência do Nest, para poder ser testada diretamente.
 * Cada evento tem sua própria janela deslizante de 1 segundo por socket.
 * Mensagens acima do limite são descartadas; violações repetidas (20 em
 * 1 minuto) derrubam a conexão. O aviso `world:rate-limited` é emitido no
 * máximo uma vez por segundo por socket, para o próprio aviso não virar
 * amplificação.
 */

export type WsThrottleEvent = 'world:ping' | 'world:presence' | 'world:join-map' | 'world:move';

export const WS_THROTTLE_LIMITS: Record<WsThrottleEvent, { limit: number; windowMs: number }> = {
  'world:ping': { limit: 10, windowMs: 1000 },
  'world:presence': { limit: 10, windowMs: 1000 },
  'world:join-map': { limit: 5, windowMs: 1000 },
  'world:move': { limit: 20, windowMs: 1000 },
};

const MAX_VIOLATIONS = 20;
const VIOLATION_WINDOW_MS = 60_000;
const NOTIFY_WINDOW_MS = 1000;

export interface WsThrottleResult {
  decision: 'ok' | 'limited' | 'disconnect';
  notify: boolean;
}

export class WsThrottle {
  private readonly attempts = new Map<string, number[]>();
  private readonly violations = new Map<string, number[]>();
  private readonly lastNotifiedAt = new Map<string, number>();

  check(socketId: string, event: WsThrottleEvent, now = Date.now()): WsThrottleResult {
    const { limit, windowMs } = WS_THROTTLE_LIMITS[event];
    const key = `${socketId}:${event}`;
    const timestamps = this.prune(this.attempts.get(key) ?? [], now, windowMs);
    if (timestamps.length >= limit) {
      this.attempts.set(key, timestamps);
      return this.registerViolation(socketId, now);
    }
    timestamps.push(now);
    this.attempts.set(key, timestamps);
    return { decision: 'ok', notify: false };
  }

  /** Libera o estado do socket na desconexão, para não vazar memória. */
  remove(socketId: string): void {
    const prefix = `${socketId}:`;
    for (const key of [...this.attempts.keys()]) {
      if (key.startsWith(prefix)) this.attempts.delete(key);
    }
    this.violations.delete(socketId);
    this.lastNotifiedAt.delete(socketId);
  }

  private registerViolation(socketId: string, now: number): WsThrottleResult {
    const list = this.prune(this.violations.get(socketId) ?? [], now, VIOLATION_WINDOW_MS);
    list.push(now);
    this.violations.set(socketId, list);
    const lastNotified = this.lastNotifiedAt.get(socketId) ?? 0;
    const notify = lastNotified + NOTIFY_WINDOW_MS <= now;
    if (notify) this.lastNotifiedAt.set(socketId, now);
    if (list.length >= MAX_VIOLATIONS) return { decision: 'disconnect', notify };
    return { decision: 'limited', notify };
  }

  private prune(timestamps: number[], now: number, windowMs: number): number[] {
    const cutoff = now - windowMs;
    let start = 0;
    while (start < timestamps.length && timestamps[start] <= cutoff) start += 1;
    return start === 0 ? timestamps : timestamps.slice(start);
  }
}
