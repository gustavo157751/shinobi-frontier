import { resolve } from 'node:path';

/** Origem do frontend em desenvolvimento (Vite). Fora de dev não há fallback. */
export const DEV_WEB_ORIGIN = 'http://localhost:5173';

export function isProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production';
}

/**
 * Porta da API: precisa ser um inteiro válido (1-65535). O antigo
 * `Number(process.env.API_PORT ?? 3000)` virava NaN em silêncio e o boot
 * falhava depois, sem dizer o porquê — aqui o boot falha rápido, com a
 * causa na mensagem.
 */
export function resolveApiPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.API_PORT ?? '3000').trim();
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `API_PORT inválido (${JSON.stringify(raw)}): defina uma porta entre 1 e 65535.`,
    );
  }
  return port;
}

/**
 * Origem do frontend, normalizada uma única vez no boot (`new URL().origin`)
 * e reutilizada pelo CORS e pelo TrustedFrontendGuard — antes cada um
 * normalizava (ou não) por conta própria e divergia. Em produção WEB_ORIGIN
 * é obrigatória e não pode ser localhost; em dev, sem WEB_ORIGIN, vale o
 * endereço do Vite. Caminhos, query e fragmento são descartados pela
 * normalização, e só http/https são aceitos.
 */
export function resolveWebOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.WEB_ORIGIN ?? '').trim();
  if (!raw) {
    if (isProduction(env)) {
      throw new Error(
        'WEB_ORIGIN ausente: em produção defina a origem do frontend (ex.: https://app.exemplo.com).',
      );
    }
    return DEV_WEB_ORIGIN;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      `WEB_ORIGIN inválido (${JSON.stringify(raw)}): defina uma URL válida (ex.: https://app.exemplo.com).`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `WEB_ORIGIN inválido (${JSON.stringify(raw)}): só http/https são aceitos.`,
    );
  }
  if (isProduction(env) && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1')) {
    throw new Error(
      'WEB_ORIGIN aponta para localhost em produção: defina a origem pública do frontend.',
    );
  }
  return url.origin;
}

/**
 * Valida o ambiente no boot (sem nova dependência — Joi/Zod não estão
 * instalados e o lockfile não pode ser atualizado via API). O JWT_SECRET já
 * é exigido pela issue #17 (`resolveJwtSecret`, sem fallback); aqui ficam
 * API_PORT e WEB_ORIGIN. Lança antes do `listen`, então a API não sobe
 * com configuração inválida.
 */
export function validateEnv(env: NodeJS.ProcessEnv = process.env): {
  apiPort: number;
  webOrigin: string;
} {
  return { apiPort: resolveApiPort(env), webOrigin: resolveWebOrigin(env) };
}

/**
 * Caminhos do `.env` relativos a este arquivo — não a `process.cwd()`, que
 * muda conforme de onde a API é iniciada. Vale tanto para `src/` quanto
 * para `dist/` (os dois estão dois níveis abaixo de `apps/api/`).
 */
export function envFilePaths(): string[] {
  return [
    resolve(__dirname, '..', '..', '.env'),
    resolve(__dirname, '..', '..', '..', '..', '.env'),
  ];
}
