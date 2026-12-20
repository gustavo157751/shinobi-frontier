import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch } from './apiFetch';

// Issue #30, M21b: contrato do cliente HTTP centralizado (B5/M24).
// O status é testado antes do corpo, o corpo só é lido como JSON
// quando o Content-Type diz que é JSON, e 401 vira logout.

const API = 'http://localhost:3000/api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiFetch', () => {
  it('devolve o JSON em sucesso e manda credentials include', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch(API, '/auth/me')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(`${API}/auth/me`, {
      credentials: 'include',
    });
  });

  it('401 chama onUnauthorized e lança ApiError com status 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(401, { message: 'x' })));
    const onUnauthorized = vi.fn();

    const error = await apiFetch(API, '/auth/me', {}, onUnauthorized).catch(
      (caught: unknown) => caught,
    );

    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
  });

  it('usa a message string do corpo de erro JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(403, { message: 'Confirme seu e-mail.' })),
    );

    await expect(apiFetch(API, '/auth/login', { method: 'POST' })).rejects.toThrow(
      'Confirme seu e-mail.',
    );
  });

  it('usa o primeiro item quando message é array (validação do NestJS)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(400, { message: ['password must be longer', 'outra'] }),
      ),
    );

    await expect(apiFetch(API, '/auth/register', { method: 'POST' })).rejects.toThrow(
      'password must be longer',
    );
  });

  it('corpo de erro não-JSON cai na mensagem genérica, sem estourar no parse', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          }),
      ),
    );

    const error = await apiFetch(API, '/auth/me').catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);
    expect((error as ApiError).message).toBe(
      'Não foi possível completar a solicitação.',
    );
  });

  it('204 devolve undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));

    await expect(apiFetch(API, '/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});
