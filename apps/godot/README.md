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

Restam para aposentar o React: validar o export web de ponta a ponta
(abaixo) e a limpeza do `apps/web`.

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

## Export web local (validação de ponta a ponta)

1. Suba Postgres/Redis (`docker compose up -d`) e a API na porta 3000.
2. Na Godot 4.7, exporte o preset **Web** (Project > Export) para
   `apps/godot/export/web/index.html` — a pasta `export/` é ignorada
   pelo git.
3. Sirva o export na mesma origem da API:

   ```sh
   python3 apps/godot/tools/serve_web.py
   ```

   Isso sobe http://localhost:5173 com os arquivos do export, fallback
   SPA para os links de e-mail e proxy de `/api` para a API. A porta
   5173 casa com o `WEB_ORIGIN` padrão de dev, então os links de
   confirmação e redefinição apontam para o jogo sem mudar env.
4. Abra http://localhost:5173, registre uma conta nova, clique no link
   de confirmação, entre e jogue; depois peça a redefinição de senha,
   clique no link, troque a senha e entre com a nova. Recarregar a
   página deve restaurar a sessão pelo cookie do navegador.

## Limitações conhecidas

- **Export web é mesma-origem**: no navegador, `Origin` e `Cookie` são
  headers proibidos — quem define os dois é o próprio navegador. O jogo
  web é servido na mesma origem da API, com proxy reverso de `/api`, e
  o `ApiClient` deriva a base de `window.location.origin`. O
  `WEB_ORIGIN` da API precisa ser essa origem.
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
