import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { normalizeEmail } from './account.util';
import {
  AuthThrottleService,
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_ATTEMPT_WINDOW_MS,
  LOGIN_IP_ATTEMPT_LIMIT,
  PASSWORD_CHANGE_ATTEMPT_LIMIT,
  PASSWORD_CHANGE_ATTEMPT_WINDOW_MS,
  REGISTER_ATTEMPT_LIMIT,
  REGISTER_ATTEMPT_WINDOW_MS,
  RESEND_ATTEMPT_LIMIT,
  RESEND_ATTEMPT_WINDOW_MS,
  RESET_CONFIRM_ATTEMPT_LIMIT,
  RESET_CONFIRM_ATTEMPT_WINDOW_MS,
  RESET_REQUEST_ATTEMPT_LIMIT,
  RESET_REQUEST_ATTEMPT_WINDOW_MS,
  VERIFY_ATTEMPT_LIMIT,
  VERIFY_ATTEMPT_WINDOW_MS,
  authThrottleKey,
} from './auth-throttle.service';

export const AUTH_THROTTLE_KIND_KEY = 'auth-throttle-kind';

export type AuthThrottleKind = 'login' | 'register' | 'verify' | 'resend' | 'password-change' | 'reset-request' | 'reset-confirm';

/** Marca o handler com o tipo de limite a aplicar. */
export const AuthThrottle = (kind: AuthThrottleKind) => SetMetadata(AUTH_THROTTLE_KIND_KEY, kind);

export interface ClientRequest {
  ip?: string;
  socket?: { remoteAddress?: string } | null;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

/**
 * IP do cliente a partir da conexão direta. O `X-Forwarded-For` é ignorado
 * de propósito: a API não confia em proxy reverso, e aceitar o cabeçalho
 * deixaria um atacante forjar o IP e furar o limite.
 */
export function requestClientIp(request: ClientRequest): string {
  return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
}

/**
 * User-agent do cliente, limitado para não gravar cabeçalhos gigantes na
 * auditoria (issue #30, M10). Sem user-agent, devolve undefined.
 */
const MAX_USER_AGENT_LENGTH = 512;

export function requestUserAgent(request: ClientRequest): string | undefined {
  const header = request.headers?.['user-agent'];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_USER_AGENT_LENGTH) : undefined;
}

const TOO_MANY_MESSAGE = 'Muitas tentativas. Tente novamente em instantes.';

/**
 * Guard de rate limiting para login e registro. Roda antes da validação do
 * DTO, então conta também requisições malformadas — o que é aceitável, pois
 * o limite (5/min no login) é generoso para uso legítimo.
 */
@Injectable()
export class AuthThrottleGuard implements CanActivate {
  constructor(
    private readonly throttle: AuthThrottleService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const kind = this.reflector.get<AuthThrottleKind | undefined>(AUTH_THROTTLE_KIND_KEY, context.getHandler());
    if (!kind) return true;

    const request = context.switchToHttp().getRequest<ClientRequest>();
    const response = context.switchToHttp().getResponse<{ setHeader?: (name: string, value: string) => void }>();
    const ip = requestClientIp(request);
    const body = (request.body ?? {}) as { email?: unknown };
    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : undefined;
    const key = authThrottleKey(kind, ip, email);

    const lockedSeconds = this.throttle.lockoutRemainingSeconds(key);
    if (lockedSeconds > 0) this.deny(response, lockedSeconds);

    if (kind === 'login') {
      const perIp = this.throttle.checkAttempt(`login-ip:${ip}`, LOGIN_IP_ATTEMPT_LIMIT, LOGIN_ATTEMPT_WINDOW_MS);
      if (!perIp.allowed) this.deny(response, perIp.retryAfterSeconds);
    }

    const { limit, windowMs } =
      kind === 'login'
        ? { limit: LOGIN_ATTEMPT_LIMIT, windowMs: LOGIN_ATTEMPT_WINDOW_MS }
        : kind === 'register'
          ? { limit: REGISTER_ATTEMPT_LIMIT, windowMs: REGISTER_ATTEMPT_WINDOW_MS }
          : kind === 'verify'
            ? { limit: VERIFY_ATTEMPT_LIMIT, windowMs: VERIFY_ATTEMPT_WINDOW_MS }
            : kind === 'password-change'
              ? { limit: PASSWORD_CHANGE_ATTEMPT_LIMIT, windowMs: PASSWORD_CHANGE_ATTEMPT_WINDOW_MS }
              : kind === 'reset-request'
                ? { limit: RESET_REQUEST_ATTEMPT_LIMIT, windowMs: RESET_REQUEST_ATTEMPT_WINDOW_MS }
                : kind === 'reset-confirm'
                  ? { limit: RESET_CONFIRM_ATTEMPT_LIMIT, windowMs: RESET_CONFIRM_ATTEMPT_WINDOW_MS }
                  : { limit: RESEND_ATTEMPT_LIMIT, windowMs: RESEND_ATTEMPT_WINDOW_MS };
    const check = this.throttle.checkAttempt(key, limit, windowMs);
    if (!check.allowed) this.deny(response, check.retryAfterSeconds);

    return true;
  }

  private deny(response: { setHeader?: (name: string, value: string) => void } | undefined, retryAfterSeconds: number): never {
    response?.setHeader?.('Retry-After', String(retryAfterSeconds));
    throw new HttpException(
      { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: TOO_MANY_MESSAGE, retryAfterSeconds },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
