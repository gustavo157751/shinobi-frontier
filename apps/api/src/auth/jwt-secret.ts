import { ConfigService } from '@nestjs/config';

export const JWT_ALGORITHM = 'HS256' as const;
export const MIN_JWT_SECRET_LENGTH = 32;

/**
 * Resolve o segredo usado para assinar e verificar os JWTs de sessão.
 *
 * Não existe segredo padrão nem fallback: sem um JWT_SECRET com ao menos
 * 32 caracteres a API falha no boot, em qualquer ambiente. Gere um com:
 * `openssl rand -base64 48` e guarde-o em gerenciador de segredos ou no
 * `.env` local — nunca no código.
 */
export function resolveJwtSecret(config: ConfigService): string {
  const secret = (config.get<string>('JWT_SECRET') ?? '').trim();
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      'JWT_SECRET ausente ou com menos de 32 caracteres. ' +
        'Gere um segredo com `openssl rand -base64 48` e defina JWT_SECRET.',
    );
  }
  return secret;
}
