import { Injectable } from '@nestjs/common';

/**
 * Limites de tentativas de autenticação (issue #18).
 *
 * Os contadores vivem em memória, por instância da API: com várias réplicas,
 * cada uma aplica seus próprios limites. É uma proteção proporcional para a
 * fundação atual — em produção com múltiplas instâncias, o ideal é mover
 * esses contadores para o Redis.
 */

export const LOGIN_ATTEMPT_LIMIT = 5;
export const LOGIN_ATTEMPT_WINDOW_MS = 60_000;
export const LOGIN_IP_ATTEMPT_LIMIT = 20;
export const LOGIN_FAILURE_WINDOW_MS = 10 * 60_000;
export const LOGIN_FAILURES_BEFORE_LOCKOUT = 5;
export const LOGIN_LOCKOUT_BASE_MS = 60_000;
export const LOGIN_LOCKOUT_MAX_MS = 15 * 60_000;
export const REGISTER_ATTEMPT_LIMIT = 3;
export const REGISTER_ATTEMPT_WINDOW_MS = 60_000;
export const VERIFY_ATTEMPT_LIMIT = 10;
export const VERIFY_ATTEMPT_WINDOW_MS = 60_000;
export const RESEND_ATTEMPT_LIMIT = 3;
export const RESEND_ATTEMPT_WINDOW_MS = 60_000;
export const PASSWORD_CHANGE_ATTEMPT_LIMIT = 5;
export const PASSWORD_CHANGE_ATTEMPT_WINDOW_MS = 60_000;
export const RESET_REQUEST_ATTEMPT_LIMIT = 3;
export const RESET_REQUEST_ATTEMPT_WINDOW_MS = 60_000;
export const RESET_CONFIRM_ATTEMPT_LIMIT = 5;
export const RESET_CONFIRM_ATTEMPT_WINDOW_MS = 60_000;

/** Limite de chaves guardadas em memória, para um cliente não inflar o mapa sem fim. */
const MAX_TRACKED_KEYS = 10_000;

export interface ThrottleCheck {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function authThrottleKey(kind: 'login' | 'register' | 'verify' | 'resend' | 'password-change' | 'reset-request' | 'reset-confirm', ip: string, email?: string): string {
  const safeIp = (ip || 'unknown').trim() || 'unknown';
  if (kind === 'register') return `register:${safeIp}`;
  if (kind === 'verify') return `verify:${safeIp}`;
  if (kind === 'password-change') return `password-change:${safeIp}`;
  if (kind === 'reset-confirm') return `reset-confirm:${safeIp}`;
  if (kind === 'resend') {
    const safeEmail = (email ?? '').trim().toLowerCase() || 'unknown';
    return `resend:${safeIp}:${safeEmail}`;
  }
  if (kind === 'reset-request') {
    const safeEmail = (email ?? '').trim().toLowerCase() || 'unknown';
    return `reset-request:${safeIp}:${safeEmail}`;
  }
  const safeEmail = (email ?? '').trim().toLowerCase() || 'unknown';
  return `login:${safeIp}:${safeEmail}`;
}

interface FailureState {
  failures: number[];
  lockedUntil: number;
  lockouts: number;
}

@Injectable()
export class AuthThrottleService {
  private readonly attempts = new Map<string, number[]>();
  private readonly failures = new Map<string, FailureState>();

  /**
   * Janela deslizante: registra a tentativa e diz se ela está dentro do limite.
   * Usado pelo guard antes de login/registro.
   */
  checkAttempt(key: string, limit: number, windowMs: number, now = Date.now()): ThrottleCheck {
    const timestamps = this.prune(this.attempts.get(key) ?? [], now, windowMs);
    if (timestamps.length >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((timestamps[0] + windowMs - now) / 1000));
      this.attempts.set(key, timestamps);
      return { allowed: false, retryAfterSeconds };
    }
    timestamps.push(now);
    this.attempts.set(key, timestamps);
    this.sweepStale(now, windowMs);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Segundos restantes de bloqueio por falhas repetidas, ou 0 quando não há bloqueio. */
  lockoutRemainingSeconds(key: string, now = Date.now()): number {
    const state = this.failures.get(key);
    if (!state || state.lockedUntil <= now) return 0;
    return Math.max(1, Math.ceil((state.lockedUntil - now) / 1000));
  }

  /**
   * Registra uma falha de login. A cada 5 falhas em 10 minutos, bloqueia a
   * chave (IP + e-mail) por um período progressivo: 1 min, 2 min, 4 min...
   * até 15 min. Tentativas durante o bloqueio não estendem o bloqueio.
   */
  recordFailure(key: string, now = Date.now()): void {
    let state = this.failures.get(key);
    if (!state) {
      state = { failures: [], lockedUntil: 0, lockouts: 0 };
      this.failures.set(key, state);
    }
    if (state.lockedUntil > now) return;
    state.failures = this.prune(state.failures, now, LOGIN_FAILURE_WINDOW_MS);
    state.failures.push(now);
    if (state.failures.length >= LOGIN_FAILURES_BEFORE_LOCKOUT) {
      const lockoutMs = Math.min(LOGIN_LOCKOUT_MAX_MS, LOGIN_LOCKOUT_BASE_MS * 2 ** state.lockouts);
      state.lockedUntil = now + lockoutMs;
      state.lockouts += 1;
      state.failures = [];
    }
  }

  /** Login com sucesso: zera falhas e bloqueio da chave. */
  recordSuccess(key: string): void {
    this.failures.delete(key);
    this.attempts.delete(key);
  }

  private prune(timestamps: number[], now: number, windowMs: number): number[] {
    const cutoff = now - windowMs;
    let start = 0;
    while (start < timestamps.length && timestamps[start] <= cutoff) start += 1;
    return start === 0 ? timestamps : timestamps.slice(start);
  }

  private sweepStale(now: number, windowMs: number): void {
    if (this.attempts.size <= MAX_TRACKED_KEYS) return;
    for (const [key, timestamps] of this.attempts) {
      const kept = this.prune(timestamps, now, windowMs);
      if (kept.length === 0) this.attempts.delete(key);
      else this.attempts.set(key, kept);
      if (this.attempts.size <= MAX_TRACKED_KEYS) return;
    }
  }
}
