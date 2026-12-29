const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const { EmailVerificationService } = require('../dist/auth/email-verification.service');
const { AuthThrottleService } = require('../dist/auth/auth-throttle.service');

const { databaseAvailable } = require('./integration-env.cjs');
let app;
let baseUrl;

/** Resolve com o nome do primeiro evento disparado entre os informados. */
function waitForAny(socket, events, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const handlers = events.map((event) => {
      const handler = (payload) => { cleanup(); resolve({ event, payload }); };
      socket.on(event, handler);
      return [event, handler];
    });
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout esperando ${events.join(' ou ')}`));
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      for (const [event, handler] of handlers) socket.off(event, handler);
    }
  });
}

before(async () => {
  if (!databaseAvailable) return;
  const { NestFactory } = require('@nestjs/core');
  const { ValidationPipe } = require('@nestjs/common');
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
    credentials: true,
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

after(async () => {
  if (app) await app.close();
});

/**
 * Registra, confirma o e-mail e entra: o registro sozinho não emite sessão.
 * Devolve o corpo do registro e o cookie da sessão.
 */
async function registerAndLogin({ email, password, characterName, path }) {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';

  // O registro tem limite de 3 tentativas/min por IP (issue #18) e este
  // arquivo registra vários usuários do mesmo IP em sequência (o teste de
  // auth já gasta 2, incluindo o duplicado): sem zerar os contadores, o
  // registro do teste de talents cai no 429. É só o estado em memória da
  // instância de teste — o limite de produção não muda.
  app.get(AuthThrottleService).attempts.clear();
  const register = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password, characterName, path }),
  });
  assert.equal(register.status, 201);
  const registration = await register.json();
  assert.equal(registration.emailVerified, false);
  const verification = app.get(EmailVerificationService);
  const { token } = await verification.issueToken(registration.user.id);
  const verify = await fetch(`${baseUrl}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ token }),
  });
  assert.equal(verify.status, 201);
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 201);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { registration, cookie };
}

test('PostgreSQL registration, login, cookie session, protected game route and logout', {
  skip: !databaseAvailable,
}, async () => {
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  // B1: o health público só devolve { status: 'ok' } — nada de DB/Redis.
  assert.deepEqual(await health.json(), { status: 'ok' });

  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const email = `shinobi-${suffix}@example.com`;
  const characterName = `Shinobi${suffix}`;
  const password = 'test-password-strong1';

  const register = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email: ` ${email.toUpperCase()} `, password, characterName, path: 'WIND_DANCER' }),
  });
  assert.equal(register.status, 201);
  const registration = await register.json();
  assert.equal(registration.user.email, undefined);
  assert.equal(registration.accessToken, undefined);
  assert.equal(registration.character.name, characterName);
  // Sem sessão até confirmar o e-mail: nenhum cookie é emitido no registro.
  assert.equal(registration.emailVerified, false);
  assert.equal(registration.verificationEmailSent, true);
  assert.equal(register.headers.get('set-cookie'), null);

  const duplicate = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email: email.toUpperCase(), password, characterName: `${characterName}X`, path: 'WIND_DANCER' }),
  });
  assert.equal(duplicate.status, 409);

  // Senha certa, e-mail não confirmado: sem sessão.
  const unverifiedLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(unverifiedLogin.status, 403);

  // Reenvio não revela se o e-mail existe.
  const resendUnknown = await fetch(`${baseUrl}/auth/verify/resend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email: 'ninguem@example.com' }),
  });
  assert.equal(resendUnknown.status, 201);
  assert.equal((await resendUnknown.json()).ok, true);

  // Confirmação com o token emitido (o teste usa o serviço direto, como
  // faria o link do e-mail; em dev o link também vai para o log da API).
  const verification = app.get(EmailVerificationService);
  const { token } = await verification.issueToken(registration.user.id);
  const verify = await fetch(`${baseUrl}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ token }),
  });
  assert.equal(verify.status, 201);
  assert.equal((await verify.json()).emailVerified, true);

  // Uso único: o mesmo link não confirma duas vezes.
  const verifyAgain = await fetch(`${baseUrl}/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ token }),
  });
  assert.equal(verifyAgain.status, 401);

  // Agora o login emite a sessão.
  const firstLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(firstLogin.status, 201);
  const registrationCookie = firstLogin.headers.get('set-cookie');
  assert.match(registrationCookie ?? '', /sf_session=/);
  assert.match(registrationCookie ?? '', /httponly/i);
  assert.match(registrationCookie ?? '', /path=\//i);

  const me = await fetch(`${baseUrl}/auth/me`, {
    headers: { Origin: origin, Cookie: registrationCookie.split(';')[0] },
  });
  assert.equal(me.status, 200);
  const session = await me.json();
  assert.equal(session.user.id, registration.user.id);
  assert.equal(session.character.name, characterName);

  const current = await fetch(`${baseUrl}/combat/current`, {
    headers: { Origin: origin, Cookie: registrationCookie.split(';')[0] },
  });
  assert.equal(current.status, 200);
  assert.equal((await current.json()).battle, null);

  const wrongPassword = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password: 'wrong-password-123' }),
  });
  assert.equal(wrongPassword.status, 401);

  const logout = await fetch(`${baseUrl}/auth/logout`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: registrationCookie.split(';')[0] },
  });
  assert.equal(logout.status, 201);
  const afterLogout = await fetch(`${baseUrl}/auth/me`, {
    headers: { Origin: origin, Cookie: logout.headers.get('set-cookie')?.split(';')[0] ?? '' },
  });
  assert.equal(afterLogout.status, 401);

  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 201);
  const loginBody = await login.json();
  assert.equal(loginBody.accessToken, undefined);
  assert.ok(loginBody.user.lastLoginAt);
  const loginCookie = login.headers.get('set-cookie');
  assert.match(loginCookie ?? '', /sf_session=/);

  const startCombat = await fetch(`${baseUrl}/combat/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      Cookie: loginCookie.split(';')[0],
    },
    body: '{}',
  });
  assert.equal(startCombat.status, 201);
  const combat = await startCombat.json();
  assert.equal(combat.battle.status, 'ACTIVE');
  assert.equal(combat.character.energy, 90);

  const rejectedOrigin = await fetch(`${baseUrl}/combat/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://attacker.example',
      Cookie: loginCookie.split(';')[0],
    },
    body: '{}',
  });
  assert.equal(rejectedOrigin.status, 403);

  const { io } = require('socket.io-client');
  const socketUrl = `${baseUrl.replace(/\/api$/, '')}/game`;
  const socket = io(socketUrl, {
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Cookie: loginCookie.split(';')[0] },
  });
  try {
    const presencePromise = waitForAny(socket, ['world:presence']);
    const ready = await waitForAny(socket, ['session:ready']);
    assert.equal(ready.payload.userId, registration.user.id);
    assert.ok(ready.payload.online >= 1);

    const presence = (await presencePromise).payload;
    assert.ok(presence.online >= 1);
    assert.ok(['redis', 'memory'].includes(presence.store));
  } finally {
    socket.close();
  }

  const anonymous = io(socketUrl, { transports: ['websocket'], reconnection: false });
  try {
    let sessionReady = false;
    anonymous.on('session:ready', () => { sessionReady = true; });
    await waitForAny(anonymous, ['disconnect', 'connect_error']);
    assert.equal(sessionReady, false, 'sem cookie de sessão o gateway deve recusar a conexão');
  } finally {
    anonymous.close();
  }
});

test('roster recruitment, formation and team bonus frozen into combat', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `r${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const email = `roster-${suffix}@example.com`;
  const characterName = `Roster${suffix}`;
  const password = 'test-password-strong1';

  const { registration, cookie } = await registerAndLogin({ email, password, characterName, path: 'STONE_FIST' });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  // O catálogo original exige ryō; a conta de teste começa sem saldo.
  // Agilidade zerada: o teste assume dano fixo do golpe, e o crítico do
  // M23 (agilidade × 0,3%, dano ×1,5) quebraria a asserção de HP abaixo.
  await prisma.character.update({ where: { name: characterName }, data: { gold: 1000, agility: 0 } });

  const empty = await fetch(`${baseUrl}/roster`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(empty.status, 200);
  const emptyBody = await empty.json();
  assert.equal(emptyBody.slots.length, 4);
  assert.equal(emptyBody.roster.length, 0);
  assert.equal(emptyBody.power, 0);
  assert.ok(emptyBody.catalog.length >= 8);

  const catalog = await fetch(`${baseUrl}/roster/catalog`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(catalog.status, 200);
  const catalogBody = await catalog.json();
  assert.equal(catalogBody.ninjas.length, emptyBody.catalog.length);

  const recruitVanguard = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST', headers: json, body: JSON.stringify({ ninjaCode: 'STONE_WARDEN' }),
  });
  assert.equal(recruitVanguard.status, 201);
  assert.equal((await recruitVanguard.json()).character.gold, 850);

  const recruitStriker = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST', headers: json, body: JSON.stringify({ ninjaCode: 'MIST_LANCER' }),
  });
  assert.equal(recruitStriker.status, 201);
  assert.equal((await recruitStriker.json()).character.gold, 700);

  const duplicate = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST', headers: json, body: JSON.stringify({ ninjaCode: 'MIST_LANCER' }),
  });
  assert.equal(duplicate.status, 409);

  const locked = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST', headers: json, body: JSON.stringify({ ninjaCode: 'DAWN_BLADE' }),
  });
  assert.equal(locked.status, 400);

  const unknown = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST', headers: json, body: JSON.stringify({ ninjaCode: 'NOT_A_NINJA' }),
  });
  assert.equal(unknown.status, 400);

  const takenOrigin = await fetch(`${baseUrl}/roster/recruit`, {
    method: 'POST',
    headers: { ...json, Origin: 'https://attacker.example' },
    body: JSON.stringify({ ninjaCode: 'MIST_LANCER' }),
  });
  assert.equal(takenOrigin.status, 403);

  const duplicatePosition = await fetch(`${baseUrl}/roster/formation`, {
    method: 'PUT', headers: json,
    body: JSON.stringify({ slots: [
      { ninjaCode: 'STONE_WARDEN', position: 1 },
      { ninjaCode: 'MIST_LANCER', position: 1 },
    ] }),
  });
  assert.equal(duplicatePosition.status, 400);

  const notOwned = await fetch(`${baseUrl}/roster/formation`, {
    method: 'PUT', headers: json,
    body: JSON.stringify({ slots: [{ ninjaCode: 'DAWN_BLADE', position: 1 }] }),
  });
  assert.equal(notOwned.status, 400);

  const formation = await fetch(`${baseUrl}/roster/formation`, {
    method: 'PUT', headers: json,
    body: JSON.stringify({ slots: [
      { ninjaCode: 'STONE_WARDEN', position: 1 },
      { ninjaCode: 'MIST_LANCER', position: 3 },
    ] }),
  });
  assert.equal(formation.status, 200);
  const formed = await formation.json();
  assert.equal(formed.slots[0].ninja.code, 'STONE_WARDEN');
  assert.equal(formed.slots[2].ninja.code, 'MIST_LANCER');
  assert.ok(formed.power > 0);
  assert.equal(formed.bonus.maxHp, 76);
  assert.equal(formed.bonus.damageBonus, 13);

  const start = await fetch(`${baseUrl}/combat/start`, {
    method: 'POST', headers: json, body: '{}',
  });
  assert.equal(start.status, 201);
  const battle = await start.json();
  const team = battle.battle.state.team;
  assert.ok(team, 'o confronto deve congelar o bônus da formação');
  assert.equal(team.power, formed.power);
  assert.equal(team.damageBonus, 13);
  assert.equal(battle.battle.state.player.maxHp, registration.character.vitality * 12 + 76);
  assert.equal(
    battle.battle.state.player.maxChakra,
    40 + registration.character.intelligence * 8,
  );
  assert.ok(battle.battle.state.logs.some((entry) => entry.text.includes(String(formed.power))));

  // Mudar a formação no meio do confronto não pode alterar a luta em andamento.
  const resetFormation = await fetch(`${baseUrl}/roster/formation`, {
    method: 'PUT', headers: json, body: JSON.stringify({ slots: [] }),
  });
  assert.equal(resetFormation.status, 200);
  const afterReset = await (await fetch(`${baseUrl}/combat/current`, {
    headers: { Origin: origin, Cookie: cookie },
  })).json();
  assert.deepEqual(afterReset.battle.state.team, team);

  const strike = await fetch(`${baseUrl}/combat/action`, {
    method: 'POST', headers: json, body: JSON.stringify({ action: 'strike' }),
  });
  assert.equal(strike.status, 201);
  const struck = await strike.json();
  const expectedDamage = 12 + registration.character.strength * 2 + registration.character.level * 2 + 13;
  assert.equal(struck.battle.state.enemy.hp, 90 + registration.character.level * 22 - expectedDamage);
  assert.equal(struck.character.energy, 90);
});

test('talents overview and learning', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `t${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const email = `talent-${suffix}@example.com`;
  const characterName = `Talent${suffix}`;
  const password = 'test-password-strong1';

  const { registration, cookie } = await registerAndLogin({ email, password, characterName, path: 'STONE_FIST' });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  await prisma.character.update({ where: { name: characterName }, data: { level: 3 } });

  const overview = await fetch(`${baseUrl}/talents`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(overview.status, 200);
  const board = await overview.json();
  assert.equal(board.path, 'STONE_FIST');
  assert.equal(board.available, 2);
  const rock = board.talents.find((talent) => talent.code === 'SF_ROCK_1');
  assert.equal(rock.available, true);

  const learn = await fetch(`${baseUrl}/talents/learn`, {
    method: 'POST', headers: json, body: JSON.stringify({ talentCode: 'SF_ROCK_1' }),
  });
  assert.equal(learn.status, 201);
  const learned = await learn.json();
  assert.equal(learned.talent.code, 'SF_ROCK_1');
  assert.equal(learned.character.strength, registration.character.strength + 2);

  const repeat = await fetch(`${baseUrl}/talents/learn`, {
    method: 'POST', headers: json, body: JSON.stringify({ talentCode: 'SF_ROCK_1' }),
  });
  assert.equal(repeat.status, 400);
});
