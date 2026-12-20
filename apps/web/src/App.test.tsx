import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';

// Issue #30, M21b: smoke da tela de entrada. Sem sessão (/auth/me 401),
// o app abre no registro; registrar não cria sessão, só pede a
// confirmação de e-mail. A presença via socket é mockada para o teste
// não abrir conexão real.

vi.mock('./useWorldPresence', () => ({
  useWorldPresence: () => ({ connected: false, online: null }),
}));

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetch() {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/auth/me')) {
      return jsonResponse(401, { message: 'Não autenticado.' });
    }
    if (url.endsWith('/auth/register')) {
      return jsonResponse(201, { user: { id: 'u1' }, character: { id: 'c1' } });
    }
    throw new Error(`fetch não mockado: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App (tela de entrada)', () => {
  it('sem sessão, abre no registro e alterna para o login', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Crie sua jornada' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Nome do personagem/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Caminho shinobi/)).toBeInTheDocument();

    await user.click(screen.getByText('Entrar'));

    expect(
      screen.getByRole('heading', { name: 'Bem-vindo de volta' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'ENTRAR NO MUNDO' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/Nome do personagem/)).not.toBeInTheDocument();
  });

  it('registrar pede confirmação de e-mail e não entra no mundo', async () => {
    const fetchMock = mockFetch();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Crie sua jornada' });
    await user.type(screen.getByLabelText(/E-mail/), 'ninja@example.com');
    await user.type(screen.getByLabelText(/Senha/), 'senha-forte-123');
    await user.type(screen.getByLabelText(/Nome do personagem/), 'Naruto_Teste');
    await user.click(screen.getByRole('button', { name: 'CRIAR CONTA' }));

    expect(
      await screen.findByText(
        'Conta criada! Enviamos um link de confirmação para o seu e-mail.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Bem-vindo,/)).not.toBeInTheDocument();

    const registerCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/auth/register'),
    );
    expect(registerCall).toBeDefined();
    const body = JSON.parse(
      (registerCall?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(body).toMatchObject({
      email: 'ninja@example.com',
      characterName: 'Naruto_Teste',
      path: 'SHADOW_BLADE',
    });
  });
});
