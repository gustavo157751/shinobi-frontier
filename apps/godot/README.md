# Shinobi Frontier — cliente Godot

Cliente do jogo em Godot 4.7 (GDScript, renderer Compatibility), substituindo
gradualmente o cliente React de `apps/web`. O servidor continua sendo a API
NestJS de `apps/api` — este cliente só consome a API, nenhuma regra de jogo
mora aqui.

## Estado: Fase 4 (paridade)

- `scripts/api_client.gd` — autoload `ApiClient`: chamadas JSON à API,
  captura/reenvio do cookie de sessão e persistência local da sessão.
- `scenes/login.tscn` — login e registro contra a API real, incluindo
  confirmação de e-mail, reenvio do link e redefinição de senha. No
  export web, os links de e-mail (`/verify-email?token=...` e
  `/reset-password?token=...`) são consumidos na tela de login no boot.
- `scenes/character.tscn` — hub com personagem, presença online e os
  sistemas: combate, missões, equipe/formação com recrutamento,
  inventário, forja e talentos, todos contra a API autoritativa.

Restam para aposentar o React: servir o export web de ponta a ponta
(incluindo o fallback abaixo) e a limpeza do `apps/web`.

## Como rodar

1. Suba a API (na raiz do repo): `docker compose up --build`
   — API em http://localhost:3000, web React em http://localhost:5173.
2. Abra esta pasta (`apps/godot`) na Godot 4.7 e rode o projeto (F5).
3. Entre com uma conta existente (e-mail já confirmado) ou registre uma
   nova e confirme pelo link de e-mail.

Configuração em `project.godot`, seção `[shinobi]`:

- `api_url` — base da API com o prefixo `/api`
  (padrão de desenvolvimento: `http://localhost:3000/api`).
- `frontend_origin` — origem declarada no header `Origin`. A API exige
  esse header igual ao `WEB_ORIGIN` dela (proteção CSRF do cliente web);
  em desenvolvimento o padrão da API é `http://localhost:5173`.

## Como a sessão funciona aqui

A API autentica por cookie httpOnly (`sf_session` em dev,
`__Host-sf_session` em produção) e nunca devolve o token no corpo. Fora do
navegador não há cookie jar automático, então o `ApiClient` captura o
`Set-Cookie` do login, guarda o par nome=valor em `user://session.cfg` e o
reenvia nas chamadas seguintes. A sessão dura 2 horas; o logout revoga o
token no servidor e apaga o arquivo local.

## Limitações conhecidas

- **Export web e autenticação**: no navegador, quem define o `Origin` e
  guarda o cookie é o próprio navegador. Para o jogo web funcionar, o
  `WEB_ORIGIN` da API precisa ser a origem onde o export estiver hospedado
  (e o cookie precisa atravessar as chamadas do `HTTPRequest`).
- **Links de e-mail no export web**: a hospedagem precisa responder
  `/verify-email` e `/reset-password` com o `index.html` do export
  (fallback SPA); sem isso, o clique no link dá 404 antes de o Godot
  abrir e consumir o token.
- **Cliente nativo em produção**: declarar `Origin` manualmente só faz
  sentido em desenvolvimento. Um cliente nativo publicado vai precisar de
  uma decisão na API (lista de origens permitidas ou token Bearer para
  clientes não-navegador) — fora do escopo desta fase.
- Sem assets ainda: telas com controles padrão da Godot e ícone placeholder.
- O CI não exporta nem testa o cliente Godot por enquanto (a permissão
  `workflows` do GitHub App está pendente); a validação é manual no editor.
