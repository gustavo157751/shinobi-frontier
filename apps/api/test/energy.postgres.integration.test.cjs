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
 * Devolve o corpo do registro e o cookie da sessão.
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

test('overview concorrente com accept não ressuscita a energia gasta (issue #21)', {
  skip: !databaseAvailable,
}, async () => {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const suffix = `e${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const email = `energy-${suffix}@example.com`;
  const characterName = `Energy${suffix}`;
  const password = 'test-password-strong1';

  const { registration, cookie } = await registerAndLogin({
    email, password, characterName, path: 'WIND_DANCER',
  });

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);

  // Energia 50 com 30 minutos de regeneração pendente (+30): o quadro da
  // issue é overview lendo 50 e accept gastando 12 de TRAIL_OF_ASHES.
  await prisma.character.update({
    where: { name: characterName },
    data: { energy: 50, energyUpdatedAt: new Date(Date.now() - 30 * 60_000) },
  });

  const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

  // As duas requisições partem juntas: a ordem de chegada no banco é o que
  // a correção precisa suportar, sem depender de sorteio.
  const [overviewResult, acceptResult] = await Promise.allSettled([
    fetch(`${baseUrl}/missions`, { headers: { Origin: origin, Cookie: cookie } }),
    fetch(`${baseUrl}/missions/accept`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ missionCode: 'TRAIL_OF_ASHES' }),
    }),
  ]);

  assert.equal(overviewResult.status, 'fulfilled');
  assert.equal(acceptResult.status, 'fulfilled');
  assert.equal(overviewResult.value.status, 200);
  assert.equal(acceptResult.value.status, 201);

  const accepted = await acceptResult.value.json();
  assert.equal(accepted.character.energy, 68, '50 + 30 de regen − 12 de custo');
  assert.equal(accepted.battle.status, 'ACTIVE');

  const finalCharacter = await prisma.character.findFirst({ where: { userId: registration.user.id } });
  assert.equal(finalCharacter.energy, 68, 'o refreshEnergy do overview não pode gravar 80 por cima dos 68');

  const activeBattles = await prisma.combatBattle.count({
    where: { characterId: finalCharacter.id, status: 'ACTIVE' },
  });
  assert.equal(activeBattles, 1, 'só um confronto ativo pode nascer do aceite');
});
