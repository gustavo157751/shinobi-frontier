const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const { EmailVerificationService } = require('../dist/auth/email-verification.service');

const { databaseAvailable } = require('./integration-env.cjs');
let app;
let baseUrl;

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
 * Devolve o cookie da sessão e o id do personagem.
 */
async function registerAndLogin({ email, password, characterName, path }) {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const register = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password, characterName, path }),
  });
  assert.equal(register.status, 201);
  const registration = await register.json();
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

async function activeBattleCount(prisma, characterId) {
  return prisma.combatBattle.count({ where: { characterId, status: 'ACTIVE' } });
}

test('two concurrent mission accepts open a single active battle', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `c${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { registration, cookie } = await registerAndLogin({
    email: `combat-${suffix}@example.com`,
    password: 'test-password-strong1',
    characterName: `Combat${suffix}`,
    path: 'WIND_DANCER',
  });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  const { id: characterId } = await prisma.character.findFirst({
    where: { userId: registration.user.id },
  });

  // A corrida da issue #22: as duas requisições passam no findFirst antes
  // do commit da outra. Uma vence, a outra vira 409 — nunca duas batalhas.
  const accept = () => fetch(`${baseUrl}/missions/accept`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ missionCode: 'TRAIL_OF_ASHES' }),
  });
  const [first, second] = await Promise.all([accept(), accept()]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const loser = first.status === 409 ? first : second;
  assert.match((await loser.json()).message, /confronto ativo|ao mesmo tempo/);

  assert.equal(await activeBattleCount(prisma, characterId), 1);
  const character = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(character.energy, 88, 'só a tentativa vencedora gasta os 12 de energia');
  const records = await prisma.characterMission.findMany({ where: { characterId } });
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'ACTIVE');

  // Encerrar a batalha libera o próximo confronto: o índice parcial só
  // cobre status ACTIVE, então VICTORY/DEFEAT tira a linha do índice.
  await prisma.combatBattle.updateMany({
    where: { characterId, status: 'ACTIVE' },
    data: { status: 'DEFEAT' },
  });
  assert.equal(await activeBattleCount(prisma, characterId), 0);

  const retry = await fetch(`${baseUrl}/missions/accept`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ missionCode: 'TRAIL_OF_ASHES' }),
  });
  assert.equal(retry.status, 201);
  assert.equal(await activeBattleCount(prisma, characterId), 1);
  const afterRetry = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(afterRetry.energy, 76);
});

test('two concurrent combat starts charge energy once and open one battle', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `s${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { registration, cookie } = await registerAndLogin({
    email: `start-${suffix}@example.com`,
    password: 'test-password-strong1',
    characterName: `Start${suffix}`,
    path: 'WIND_DANCER',
  });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  const { id: characterId } = await prisma.character.findFirst({
    where: { userId: registration.user.id },
  });

  const start = () => fetch(`${baseUrl}/combat/start`, {
    method: 'POST',
    headers: json,
    body: '{}',
  });
  const [first, second] = await Promise.all([start(), start()]);
  const firstBody = await first.json();
  const secondBody = await second.json();

  // Qualquer uma das duas pode vencer a corrida: a vencedora abre a batalha
  // (201) e a perdedora devolve a mesma batalha (caminho idempotente do
  // start) ou 409, quando a corrida acontece dentro da transação. A ordem
  // de disparo não decide a vencedora, então o teste identifica cada uma
  // pelo status em vez de assumir que a primeira sempre vence.
  const winner = first.status === 201
    ? { status: first.status, body: firstBody }
    : { status: second.status, body: secondBody };
  const loser = first.status === 201
    ? { status: second.status, body: secondBody }
    : { status: first.status, body: firstBody };
  assert.equal(winner.status, 201);
  assert.ok(
    [201, 409].includes(loser.status),
    `perdedora respondeu ${loser.status}: ${JSON.stringify(loser.body)}`,
  );
  if (loser.status === 201) {
    assert.equal(loser.body.battle.id, winner.body.battle.id);
  } else {
    assert.match(loser.body.message, /confronto ativo|ao mesmo tempo/);
  }

  assert.equal(await activeBattleCount(prisma, characterId), 1);
  const character = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(character.energy, 90, 'os 10 de energia só podem ser cobrados uma vez');
});

