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

async function setupCharacter({ suffix, energy }) {
  const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const email = `inventory-${suffix}@example.com`;
  // O DTO limita characterName a 18 caracteres: usa só o fim do sufixo.
  const characterName = `Inventory${suffix.slice(-8)}`;
  const password = 'test-password-strong1';

  const { registration, cookie } = await registerAndLogin({
    email, password, characterName, path: 'WIND_DANCER',
  });

  const { PrismaService } = require('../dist/prisma/prisma.service');
  const prisma = app.get(PrismaService);

  const character = await prisma.character.findFirst({ where: { userId: registration.user.id } });
  await prisma.character.update({
    where: { id: character.id },
    data: { energy, energyUpdatedAt: new Date() },
  });

  return { registration, cookie, prisma, character, origin };
}

function useItem({ cookie, origin, itemCode }) {
  return fetch(`${baseUrl}/inventory/use`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify({ itemCode }),
  });
}

test('two parallel uses of different tonics both restore, clamped at max (issue #24)', {
  skip: !databaseAvailable,
}, async () => {
  const suffix = `d${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { cookie, prisma, character, origin } = await setupCharacter({ suffix, energy: 50 });

  // HERBAL_TONIC +20 e EMBER_RATION +35, partindo de 50: em Read Committed
  // os dois liam 50 e o último a escrever vencia (70 ou 85); com
  // Serializable + retry, os dois restauram e a energia final é 100.
  await prisma.characterItem.create({ data: { characterId: character.id, itemCode: 'HERBAL_TONIC', quantity: 1 } });
  await prisma.characterItem.create({ data: { characterId: character.id, itemCode: 'EMBER_RATION', quantity: 1 } });

  const [first, second] = await Promise.allSettled([
    useItem({ cookie, origin, itemCode: 'HERBAL_TONIC' }),
    useItem({ cookie, origin, itemCode: 'EMBER_RATION' }),
  ]);

  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'fulfilled');
  assert.equal(first.value.status, 201);
  assert.equal(second.value.status, 201);

  const finalCharacter = await prisma.character.findFirst({ where: { id: character.id } });
  assert.equal(finalCharacter.energy, 100, '50 + 20 + 35, com teto em 100');

  const remaining = await prisma.characterItem.findMany({ where: { characterId: character.id } });
  assert.deepEqual(remaining.filter((row) => row.quantity > 0), [], 'os dois itens foram consumidos');
});

test('two parallel uses of the last unit consume it only once (issue #24)', {
  skip: !databaseAvailable,
}, async () => {
  const suffix = `l${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);
  const { cookie, prisma, character, origin } = await setupCharacter({ suffix, energy: 10 });

  await prisma.characterItem.create({ data: { characterId: character.id, itemCode: 'HERBAL_TONIC', quantity: 1 } });

  const [first, second] = await Promise.allSettled([
    useItem({ cookie, origin, itemCode: 'HERBAL_TONIC' }),
    useItem({ cookie, origin, itemCode: 'HERBAL_TONIC' }),
  ]);

  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'fulfilled');
  const statuses = [first.value.status, second.value.status].sort();
  assert.equal(statuses[0], 201, 'um uso vence');
  // A perdedora vê o item já consumido (400) ou o conflito de
  // concorrência (409); o que não pode acontecer é 500 nem duplo consumo.
  assert.ok(statuses[1] === 400 || statuses[1] === 409, `perdedora com ${statuses[1]}, esperado 400 ou 409`);

  const finalCharacter = await prisma.character.findFirst({ where: { id: character.id } });
  assert.equal(finalCharacter.energy, 30, '10 + 20 de uma só restauração');

  const remaining = await prisma.characterItem.findMany({ where: { characterId: character.id } });
  assert.deepEqual(remaining.filter((row) => row.quantity > 0), [], 'o último item foi consumido uma só vez');
});
