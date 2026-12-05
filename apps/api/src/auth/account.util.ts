import { AccountStatus } from '@prisma/client';
import { resolveWebOrigin } from '../config/env';

/**
 * Nome do cookie de sessão (issue #30, B2). Em produção o cookie usa o
 * prefixo `__Host-`, que o navegador só aceita com `Secure` — e em
 * desenvolvimento (http://localhost) um cookie `__Host-` com `Secure` seria
 * rejeitado e quebraria o login local. Por isso o nome depende do ambiente:
 * `__Host-sf_session` + `Secure` em produção (ou com `sameSite: none`),
 * e `sf_session` sem `Secure` só em desenvolvimento. A leitura aceita os
 * dois nomes, para a transição não derrubar sessões existentes no deploy.
 */
export const SESSION_COOKIE_NAME = 'sf_session';
export const SESSION_COOKIE_HOST_NAME = '__Host-sf_session';

export function useHostSessionCookie(): boolean {
  const sameSite = (process.env.AUTH_COOKIE_SAME_SITE ?? 'lax').toLowerCase();
  return process.env.NODE_ENV === 'production' || sameSite === 'none';
}

export function sessionCookieName(): string {
  return useHostSessionCookie() ? SESSION_COOKIE_HOST_NAME : SESSION_COOKIE_NAME;
}

export const SESSION_DURATION_MS = 2 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Contexto de auditoria (issue #30, M10): IP e user-agent de onde veio a
 * tentativa, e um detalhe sem senha (ex.: o e-mail de um login falho para
 * conta inexistente, que não tem userId para registrar). Melhor esforço —
 * quando não há IP/UA, o evento é registrado sem eles.
 */
export type AuditContext = {
  ipAddress?: string;
  userAgent?: string;
  detail?: string;
};

export type PublicAccount = {
  id: string;
  status: AccountStatus;
  emailVerifiedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
};

export function toPublicAccount(account: PublicAccount): PublicAccount {
  return {
    id: account.id,
    status: account.status,
    emailVerifiedAt: account.emailVerifiedAt,
    lastLoginAt: account.lastLoginAt,
    createdAt: account.createdAt,
  };
}

export function readSessionCookie(cookieHeader?: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';').map((part) => part.trim());
  for (const name of [SESSION_COOKIE_HOST_NAME, SESSION_COOKIE_NAME]) {
    const prefix = `${name}=`;
    const entry = parts.find((part) => part.startsWith(prefix));
    if (entry) return entry.slice(prefix.length) || null;
  }
  return null;
}

export function sessionCookieOptions() {
  const configured = (process.env.AUTH_COOKIE_SAME_SITE ?? 'lax').toLowerCase();
  if (!['lax', 'strict', 'none'].includes(configured)) {
    throw new Error('AUTH_COOKIE_SAME_SITE deve ser lax, strict ou none.');
  }
  const sameSite = configured as 'lax' | 'strict' | 'none';
  return {
    httpOnly: true,
    // `__Host-` exige Secure; fora dele, Secure só em produção ou com none.
    secure: useHostSessionCookie() || sameSite === 'none',
    sameSite,
    path: '/',
    maxAge: SESSION_DURATION_MS,
  };
}

/**
 * Origem do frontend, normalizada uma única vez no boot (`resolveWebOrigin`)
 * e reutilizada aqui, no CORS e no guard — antes cada um normalizava (ou
 * não) por conta própria e divergia.
 */
export function trustedFrontendOrigin(): string {
  return resolveWebOrigin();
}
