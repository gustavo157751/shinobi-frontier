# Shinobi Frontier

**Fundação técnica de um MMORPG de navegador — v0.1.0.**

> **Status:** base funcional, ainda **não é um jogo completo nem está pronta para produção**. Ela já permite entrar, criar um esquadrão de até 4 ninjas, lutar por turnos em PvE, cumprir missões, forjar e evoluir, mas há sistemas centrais (PvP, guildas, mundo persistente, economia entre jogadores) que ainda não existem.

## Visão

Shinobi Frontier é um RPG online ambientado em um mundo ninja: vilarejos, missões, facções, combate por turnos e progressão de personagem. O jogador cria seu shinobi, monta um esquadrão e explora o mundo em tempo real, com outros jogadores online.

**Pilares do jogo:**

- **Combate por turnos (PvE):** batalhas táticas contra inimigos controlados pelo servidor.
- **Esquadrão:** cada jogador comanda até 4 ninjas, com papéis e sinergias.
- **Missões e progressão:** histórias, recompensas e evolução de nível, talentos e equipamentos.
- **Tempo real:** presença online, movimentação e eventos ao vivo via WebSocket.

## Arquitetura

| Camada       | Tecnologia              | Papel                                                       |
| ------------ | ----------------------- | ----------------------------------------------------------- |
| Web          | React + TypeScript      | Interface do jogo, telas de login, esquadrão e combate      |
| API          | NestJS + Prisma         | Regras de negócio, autenticação, combate e dados            |
| Banco        | PostgreSQL              | Contas, personagens, inventário, missões e auditoria        |
| Tempo real   | Socket.IO + Redis       | Presença online, movimentação e eventos do mundo            |
| Infra        | Docker Compose          | Subir web, API, banco e Redis com um comando                |

```text
web (React/Vite) ──REST/HTTP──▶ api (NestJS/Prisma) ──▶ PostgreSQL
                      │
                      └──WebSocket (/game)──▶ Redis (presença online)
```

## Como rodar

Pré-requisitos: **Node 20+** e **Docker**.

```bash
docker compose up --build
```

- Web: http://localhost:5173
- API: http://localhost:3000
- Swagger: http://localhost:3000/docs

> O `docker compose up` usa os arquivos de ambiente em `apps/api/.env` e `apps/web/.env`. O `.env.example` de cada app lista as variáveis necessárias e os valores de desenvolvimento.

### Rodar sem Docker

```bash
cd apps/api && npm install && npm run start:dev
cd apps/web && npm install && npm run dev
```

### Baseline do banco (banco já existente)

O CI e o `start:dev` aplicam as migrations com `prisma migrate deploy`,
que exige a tabela de histórico `_prisma_migrations`. Um banco criado
antes das migrations — por exemplo, com `prisma db push` — tem o schema,
mas não o histórico, e o `deploy` falha. Nesse caso, marque a migration
mais recente como já aplicada **antes** de rodar o `deploy`:

```bash
cd apps/api
npm run prisma:baseline   # marca 20261204000003_reward_grant como aplicada
npm run prisma:migrate:deploy
```

O `prisma:baseline` só marca o histórico; ele **não altera nenhuma
tabela**. Use-o somente num banco cujo schema já corresponde às
migrations — nunca num banco vazio ou desatualizado (nesses casos, use
o `deploy` normal). Se a migration mais recente mudar, atualize o nome
no script `prisma:baseline` em `apps/api/package.json` para a nova
última migration de `apps/api/prisma/migrations`.

> Após o merge da PR #47, a última migration passa a ser
> `20261205000000_audit_ip_user_agent`; o baseline precisa ser
> atualizado para ela.

### Segredos de desenvolvimento

O `docker-compose.yml` é **só para desenvolvimento local** e não expõe
Postgres nem Redis para a rede: as portas só escutam em `127.0.0.1` e as
senhas são obrigatórias, vindas do arquivo `.env` (não commitado).

```bash
cp .env.example .env
```

Depois gere valores próprios no `.env` — o `.env.example` só traz
marcadores `CHANGE_ME`, e a API não inicia com eles:

```bash
openssl rand -hex 32    # POSTGRES_PASSWORD / DATABASE_URL
openssl rand -hex 32    # REDIS_PASSWORD / REDIS_URL
openssl rand -base64 48 # JWT_SECRET (ao menos 32 caracteres)
```

Use o **mesmo valor** em `POSTGRES_PASSWORD` e na `DATABASE_URL`, e o
mesmo valor em `REDIS_PASSWORD` e na `REDIS_URL`. Nunca commite o `.env`
real e nunca use esses valores fora do dev local: valores fracos de
desenvolvimento já commitados no histórico devem ser tratados como
comprometidos e rotacionados se algum dia foram usados em outro ambiente.

## Estrutura

```text
apps/
  api/        # NestJS + Prisma (autenticação, combate, missões, tempo real)
  web/        # React + Vite (interface do jogo)
docs/         # Documentação de arquitetura e decisões
```

## O que já funciona

- **Contas e login:** cadastro com e-mail e senha (bcrypt), login com JWT, verificação de e-mail obrigatória e senha com regras mínimas (12+ caracteres, letras e números).
- **Segurança de login:** limite de tentativas com bloqueio progressivo (após 5 falhas, 1 min, depois 2, 4... até 15 min), auditoria de falhas e limitação de mensagens por conexão WebSocket.
- **Revogação de sessão:** logout revoga o token, troca de senha invalida todas as sessões e há recuperação de senha por token de uso único.
- **Esquadrão:** criação e gerenciamento de até 4 ninjas por jogador.
- **Combate PvE por turnos:** batalhas contra inimigos com habilidades, turnos e recompensas.
- **Um só confronto ativo:** índice único parcial no Postgres impede duas batalhas ativas do mesmo personagem, mesmo com requisições simultâneas; a tentativa perdedora recebe 409 e nada é gasto.
- **Recompensa sem duplicata:** o encerramento da batalha é uma virada condicional no banco e cada batalha tem no máximo um registro de concessão; dois golpes finais simultâneos pagam uma só vez, e falhas de serialização são repetidas com backoff antes de virar 409.
- **Missões:** aceitar, acompanhar e concluir missões com recompensas.
- **Inventário e forja:** itens, equipamentos e evolução de armas.
- **Talentos:** árvore de progressão do personagem.
- **Tempo real:** contador de jogadores online e movimentação no mundo via Socket.IO.

## O que ainda falta

- **PvP:** batalhas entre jogadores.
- **Guildas e facções:** grupos, ranking e guerras.
- **Mundo persistente:** mapa explorável com NPCs e eventos.
- **Economia entre jogadores:** troca e mercado.
- **Mobile:** hoje o foco é navegador desktop.

## Autenticação

A API usa **JWT em cookie HttpOnly** (`sf_session`, 2 horas), com `JWT_SECRET` de ao menos 32 caracteres (sem segredo padrão) e assinatura **HS256**. O registro não cria sessão: a conta só entra depois de confirmar o e-mail. Rotas protegidas usam o `JwtAuthGuard` e o gateway WebSocket valida o mesmo cookie na conexão.

### Verificação de e-mail

Ao registrar, a API cria um token aleatório de 32 bytes, válido por 24 horas e de uso único, guardado apenas como hash SHA-256. O link de confirmação é `POST /auth/email/verify` (token no corpo) e o reenvio é `POST /auth/email/resend`, ambos com limite de tentativas por IP.

O envio é desacoplado: o `EmailVerificationMailer` só registra o link no log. Para enviar de verdade, configure um provedor (SMTP ou SES) no `MailerModule` — sem isso, os links só aparecem nos logs do servidor.

### Revogação de sessão e senha

Cada sessão carrega um identificador único (`jti`) e a versão do token do usuário (`tv`). O logout revoga o `jti` até a expiração do token (denylist no Redis, com fallback em memória quando o Redis está indisponível) e audita `LOGOUT`. A troca de senha autenticada (`POST /auth/password/change`, exige a senha atual e uma nova diferente) incrementa a versão do token, invalidando todas as outras sessões, e revoga o token atual. A recuperação de senha (`POST /auth/password/reset/request` e `POST /auth/password/reset/confirm`) usa token aleatório de 32 bytes, válido por 1 hora e de uso único, guardado apenas como hash SHA-256 — o mesmo padrão da verificação de e-mail — e também invalida todas as sessões. O envio do e-mail de reset é desacoplado como o de verificação e depende do provedor SMTP/SES; sem ele, o link só aparece nos logs do servidor. O guard HTTP e o gateway WebSocket (`/game`) recusam tokens revogados ou com versão antiga antes de aceitar a sessão.

O registro de contas é limitado a 3 tentativas por minuto por IP, e o login a 5 tentativas por minuto por e-mail (20 por IP). As rotas de troca e de reset de senha têm limites próprios (5/min e 3/min por IP, respectivamente).

Os eventos registrados são `REGISTERED`, `LOGIN_FAILED`, `LOGIN_SUCCEEDED`, `EMAIL_VERIFIED`, `EMAIL_VERIFICATION_RESENT`, `LOGOUT`, `PASSWORD_CHANGED` e `PASSWORD_RESET`.

## Contas e dados

- E-mails são normalizados (minúsculas, sem espaços) e únicos.
- Senhas usam bcrypt com fator 12 e nunca aparecem nas respostas da API.
- Contas podem ser `ACTIVE`, `SUSPENDED` ou `DELETED`; contas suspensas ou excluídas não entram.
- Eventos de conta (registro, login, verificação de e-mail, logout, troca e reset de senha) são auditados na tabela `AccountAuditEvent`.

## Combate e missões

Um personagem só tem um confronto ativo por vez, e a garantia vive no banco: um índice único parcial no Postgres (`CombatBattle_characterId_active_key`, em `(characterId)` onde `status = 'ACTIVE'`) impede duas batalhas ativas mesmo quando duas requisições passam pela checagem em código ao mesmo tempo. O Prisma não expressa índices parciais, por isso a constraint vive em SQL na migration `20261204000002_single_active_combat`. A tentativa perdedora recebe 409 — "Você já tem um confronto ativo" quando o índice barra a criação, ou "Outra ação foi processada ao mesmo tempo. Tente novamente." quando a transação em Serializable é abortada antes — e a transação inteira é desfeita, sem gastar energia nem marcar a missão. Encerrar a batalha (vitória ou derrota) tira a linha do índice e libera o próximo confronto.

A recompensa também não depende só do isolamento Serializable: encerrar a batalha é uma virada condicional `ACTIVE→VICTORY/DEFEAT` no banco, e cada batalha tem no máximo um registro em `RewardGrant` (`battleId` único, migration `20261204000003_reward_grant`), inserido na mesma transação que credita XP, ouro e itens. Dois golpes finais simultâneos pagam uma só vez — o perdedor devolve o resultado já registrado, sem novo crédito e sem 500. Se a transação for abortada por falha de serialização (P2034), o `act` tenta de novo com backoff curto (até 3 tentativas) e, persistindo a disputa, devolve 409. A recompensa de missão tem ainda uma segunda trava: o registro vira `ACTIVE→COMPLETED` com `updateMany` condicional antes de creditar.

## Testes

```bash
cd apps/api && npm test
```

Os testes usam **Vitest** e cobrem autenticação, combate, presença em tempo real e regras de esquadrão, com o banco isolado por `prisma.$transaction` nos testes de integração.

### Testes de integração

Os arquivos `apps/api/test/*.postgres.integration.test.cjs` exercitam a API
contra um Postgres real. Sem `DATABASE_URL` definida eles **pulam**
localmente, para a suíte rodar sem banco de pé — mas isso significa que um
`npm test` verde sem a variável não provou nada sobre esses testes.

Para rodá-los localmente, suba os serviços do `docker-compose` (requer o
`.env` da raiz com as senhas, a partir do `.env.example`), aplique as
migrations e exporte as variáveis antes de testar:

```bash
docker compose up -d postgres redis
cd apps/api
DATABASE_URL=postgresql://shinobi:<POSTGRES_PASSWORD>@127.0.0.1:5432/shinobi_frontier?schema=public npm run prisma:migrate:deploy
DATABASE_URL=postgresql://shinobi:<POSTGRES_PASSWORD>@127.0.0.1:5432/shinobi_frontier?schema=public \
REDIS_URL=redis://:<REDIS_PASSWORD>@127.0.0.1:6379 \
npm test
```

No CI o comportamento é o oposto: com `CI` setado, `DATABASE_URL` ou
`REDIS_URL` ausente faz a suíte **falhar** na carga dos testes de integração
(`apps/api/test/integration-env.cjs`), em vez de pular em silêncio e ficar
verde sem testar nada.

## Contribuindo

1. Abra uma issue descrevendo a mudança.
2. Crie uma branch a partir de `main`.
3. Rode `npm test` na API antes de abrir o PR.
4. Descreva no PR o que mudou e como testar.
