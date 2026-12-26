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

async function act(cookie, action = 'strike') {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const response = await fetch(`${baseUrl}/combat/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify({ action }),
  });
  return { status: response.status, body: await response.json() };
}

test('two concurrent finishing strikes grant the mission reward exactly once', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `r${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { registration, cookie } = await registerAndLogin({
    email: `reward-${suffix}@example.com`,
    password: 'test-password-strong1',
    characterName: `Reward${suffix}`,
    path: 'WIND_DANCER',
  });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  const { id: characterId } = await prisma.character.findFirst({
    where: { userId: registration.user.id },
  });

  // Sem crítico (M23): a agilidade do WIND_DANCER daria chance de crítico
  // e o dano ×1,5 mataria o inimigo antes do golpe final planejado,
  // deixando o teste intermitente. Agilidade 0 = chance 0, dano fixo.
  await prisma.character.update({ where: { id: characterId }, data: { agility: 0 } });

  const accept = await fetch(`${baseUrl}/missions/accept`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ missionCode: 'TRAIL_OF_ASHES' }),
  });
  assert.equal(accept.status, 201);
  const { battle } = await accept.json();

  // Cão de Cinzas tem 140 de HP e o golpe causa 34: quatro golpes deixam
  // 4 de HP, e o quinto mata. Os dois golpes finais disparam juntos, do
  // mesmo snapshot — a corrida da issue #23.
  for (let i = 0; i < 4; i++) {
    const hit = await act(cookie);
    assert.equal(hit.status, 201);
    assert.equal(hit.body.battle.status, 'ACTIVE');
  }

  const [first, second] = await Promise.all([act(cookie), act(cookie)]);
  // A corrida pode resolver de dois jeitos, e os dois pagam uma só vez: ou
  // os dois devolvem 201 (o perdedor replays o resultado existente), ou o
  // segundo chega depois do commit do primeiro e recebe 404. Dois 201 com
  // recompensas diferentes, ou qualquer 500, reprovam o teste.
  const winners = [first, second].filter((hit) => hit.status === 201);
  assert.ok(winners.length >= 1, 'ao menos um golpe final precisa vencer');
  assert.ok([201, 404].includes(first.status) && [201, 404].includes(second.status));
  for (const hit of winners) {
    assert.equal(hit.body.battle.status, 'VICTORY');
    assert.deepEqual(hit.body.reward, {
      experience: 90,
      gold: 40,
      items: [{ code: 'HERBAL_TONIC', name: 'Tônico de Ervas', quantity: 1 }],
    });
  }

  // A recompensa foi concedida uma só vez, não importa como a corrida resolveu.
  const grants = await prisma.rewardGrant.findMany({ where: { battleId: battle.id } });
  assert.equal(grants.length, 1, 'uma só concessão por batalha');
  assert.equal(grants[0].kind, 'MISSION');
  assert.equal(grants[0].missionCode, 'TRAIL_OF_ASHES');

  const character = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(character.gold, 40, 'o ouro da missão só pode ser creditado uma vez');
  assert.equal(character.experience, 90, 'a experiência da missão só pode ser creditada uma vez');
  const tonic = await prisma.characterItem.findUnique({
    where: { characterId_itemCode: { characterId, itemCode: 'HERBAL_TONIC' } },
  });
  assert.equal(tonic.quantity, 1, 'o item da missão só pode ser entregue uma vez');
  const record = await prisma.characterMission.findUnique({
    where: { characterId_missionCode: { characterId, missionCode: 'TRAIL_OF_ASHES' } },
  });
  assert.equal(record.status, 'COMPLETED');

  // Um novo `act` sem confronto ativo não re-executa a recompensa.
  const again = await act(cookie);
  assert.equal(again.status, 404);
  const after = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(after.gold, 40);
  assert.equal((await prisma.rewardGrant.findMany({ where: { battleId: battle.id } })).length, 1);
});

test('two concurrent finishing strikes grant the training reward exactly once', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `t${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { registration, cookie } = await registerAndLogin({
    email: `training-${suffix}@example.com`,
    password: 'test-password-strong1',
    characterName: `Training${suffix}`,
    path: 'WIND_DANCER',
  });
  const json = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);
  const { id: characterId } = await prisma.character.findFirst({
    where: { userId: registration.user.id },
  });

  // Sem crítico (M23), pelo mesmo motivo do teste de missão acima.
  await prisma.character.update({ where: { id: characterId }, data: { agility: 0 } });

  const start = await fetch(`${baseUrl}/combat/start`, {
    method: 'POST',
    headers: json,
    body: '{}',
  });
  assert.equal(start.status, 201);
  const { battle } = await start.json();

  // Batedor do Véu tem 112 de HP no nível 1 e o golpe causa 34: três golpes
  // deixam 10 de HP, e o quarto mata.
  for (let i = 0; i < 3; i++) {
    const hit = await act(cookie);
    assert.equal(hit.status, 201);
    assert.equal(hit.body.battle.status, 'ACTIVE');
  }

  const [first, second] = await Promise.all([act(cookie), act(cookie)]);
  const winners = [first, second].filter((hit) => hit.status === 201);
  assert.ok(winners.length >= 1, 'ao menos um golpe final precisa vencer');
  assert.ok([201, 404].includes(first.status) && [201, 404].includes(second.status));
  for (const hit of winners) {
    assert.equal(hit.body.battle.status, 'VICTORY');
    assert.deepEqual(hit.body.reward, { experience: 90, gold: 33, items: [] });
  }

  const grants = await prisma.rewardGrant.findMany({ where: { battleId: battle.id } });
  assert.equal(grants.length, 1, 'uma só concessão por batalha');
  assert.equal(grants[0].kind, 'TRAINING');

  const character = await prisma.character.findUnique({ where: { id: characterId } });
  assert.equal(character.gold, 33, 'o ouro do treino só pode ser creditado uma vez');
  assert.equal(character.experience, 90, 'a experiência do treino só pode ser creditada uma vez');
});

