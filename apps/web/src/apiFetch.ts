/**
 * Cliente HTTP centralizado do web (issue #30, B5/M24).
 *
 * Antes, cada tela fazia `response.json()` ANTES de testar o status —
 * um 401 (ou 500) com corpo não-JSON estourava no parse e o erro real
 * nunca chegava ao tratamento de sessão. Agora o status é testado
 * primeiro, o corpo só é lido como JSON quando o `Content-Type` diz
 * que é JSON, e o 401 vira logout através de `onUnauthorized`.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const message = (data as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
    if (Array.isArray(message) && typeof message[0] === 'string' && message[0]) return message[0];
  }
  return fallback;
}

function isJson(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('application/json');
}

export async function apiFetch<T>(
  api: string,
  path: string,
  init: RequestInit = {},
  onUnauthorized?: () => void,
): Promise<T> {
  const response = await fetch(api + path, { credentials: 'include', ...init });

  if (response.status === 401) {
    onUnauthorized?.();
    throw new ApiError('Sua sessão expirou. Entre novamente.', 401);
  }

  if (!response.ok) {
    let message = 'Não foi possível completar a solicitação.';
    if (isJson(response)) {
      try {
        message = errorMessage(await response.json(), message);
      } catch {
        // Corpo JSON inválido: fica a mensagem genérica.
      }
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204 || !isJson(response)) {
    return undefined as T;
  }
  return (await response.json()) as T;
}
