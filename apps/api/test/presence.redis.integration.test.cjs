'use strict';

/**
 * Integração com Redis real (issue #30, M21a).
 *
 * `presence.service.test.cjs` e `redis-adapter.test.cjs` usam Redis falso:
 * provam a lógica, mas não provam TTL expirando de verdade, a contagem de
 * usuários distintos via SCAN nem o broadcast do adapter cruzando instâncias
 * pelo pub/sub. Este arquivo roda contra o Redis de verdade (o CI já sobe
 * `redis:7-alpine` e define `REDIS_URL`).
 *
 * Localmente, sem `REDIS_URL`, os testes pulam; no CI, variável ausente
 * falha a suíte na carga, via helper do B10 (`integration-env.cjs`).
 *
 * Isolamento: as chaves do store usam um prefixo próprio por execução
 * (`sf:test:presence:<pid>-<timestamp>`) e o teste do service usa um
 * userId único, então a suíte pode rodar repetida e em paralelo sem
 * colidir com presença real nem com outra execução. Tudo é apagado no
 * `after`.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const Redis = require('ioredis');
const { io } = require('socket.io-client');

const { RedisService } = require('../dist/redis/redis.service');
const { PresenceService } = require('../dist/realtime/presence.service');
const { RedisIoAdapter } = require('../dist/realtime/redis-io.adapter');
const {
  PRESENCE_KEY_PREFIX,
  PRESENCE_TTL_SECONDS,
  RedisPresenceStore,
} = require('../dist/realtime/presence.store');

const { redisAvailable } = require('./integration-env.cjs');

const runId = `${process.pid}-${Date.now().toString(36)}`;
const testPrefix = `sf:test:presence:${runId}`;
const serviceUserId = `m21a-user-${runId}`;

let redisService;
let rawClient;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deleteByPattern(pattern) {
  let cursor = '0';
  do {
    const [next, keys] = await rawClient.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    cursor = next;
    if (keys.length > 0) await rawClient.del(...keys);
  } while (cursor !== '0');
}

before(async () => {
  if (!redisAvailable) return;

  redisService = new RedisService();
  await redisService.onModuleInit();
  assert.equal(
    redisService.isAvailable(),
    true,
    'REDIS_URL definida, mas o RedisService não conectou: ' +
      'o teste de integração precisa do Redis de pé',
  );

  rawClient = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
  assert.equal(await rawClient.ping(), 'PONG');
});

after(async () => {
  if (!redisAvailable) return;
  if (rawClient) {
    await deleteByPattern(`${testPrefix}:*`);
    await deleteByPattern(`${PRESENCE_KEY_PREFIX}:${serviceUserId}:*`);
    await rawClient.quit();
  }
  if (redisService) await redisService.onModuleDestroy();
});

test('join/leave reais: chave com TTL no Redis, heartbeat renova, leave apaga só a conexão', {
  skip: !redisAvailable,
}, async () => {
  const service = new PresenceService(redisService);
  const keyA = `${PRESENCE_KEY_PREFIX}:${serviceUserId}:socket-a`;
  const keyB = `${PRESENCE_KEY_PREFIX}:${serviceUserId}:socket-b`;

  const snapshot = await service.join(serviceUserId, 'socket-a');
  assert.equal(snapshot.store, 'redis');
  assert.ok(snapshot.online >= 1, 'o jogador recém-conectado entra na contagem');

  assert.equal(await rawClient.exists(keyA), 1, 'join grava a chave da conexão');
  const pttl = await rawClient.pttl(keyA);
  assert.ok(pttl > 0, 'a chave nasce com TTL (sem fantasma eterno, issue #26)');
  assert.ok(pttl <= PRESENCE_TTL_SECONDS * 1000, 'TTL não passa do configurado');

  await service.join(serviceUserId, 'socket-b');
  assert.equal(await rawClient.exists(keyB), 1);

  // Heartbeat renova o TTL: encurta a chave na mão e prova a renovação
  // pelo PTTL, sem sleep longo.
  await rawClient.pexpire(keyA, 500);
  assert.ok((await rawClient.pttl(keyA)) <= 500);
  await service.heartbeat(serviceUserId, 'socket-a');
  assert.ok(
    (await rawClient.pttl(keyA)) > PRESENCE_TTL_SECONDS * 500,
    'heartbeat renova o TTL da conexão',
  );

  await service.leave(serviceUserId, 'socket-a');
  assert.equal(await rawClient.exists(keyA), 0, 'leave apaga a chave da conexão');
  assert.equal(
    await rawClient.exists(keyB),
    1,
    'fechar uma aba não apaga a outra conexão do mesmo usuário (issue #27)',
  );

  await service.leave(serviceUserId, 'socket-b');
  assert.equal(await rawClient.exists(keyB), 0);
});

test('contagem de usuários distintos via SCAN: duas conexões do mesmo usuário contam uma vez', {
  skip: !redisAvailable,
}, async () => {
  const store = new RedisPresenceStore(redisService, testPrefix, 30);
  const userA = `user-a-${runId}`;
  const userB = `user-b-${runId}`;

  await store.add(userA, 'conn-1');
  await store.add(userA, 'conn-2');
  await store.add(userB, 'conn-1');
  assert.equal(await store.count(), 2, 'SCAN deduplica por usuário, não por conexão');

  await store.remove(userA, 'conn-1');
  assert.equal(await store.count(), 2, 'ainda há uma conexão do usuário A');

  await store.remove(userA, 'conn-2');
  assert.equal(await store.count(), 1, 'última conexão fora, usuário sai da contagem');

  await store.remove(userB, 'conn-1');
  assert.equal(await store.count(), 0);
});

test('presença sem heartbeat expira sozinha no Redis real', {
  skip: !redisAvailable,
}, async () => {
  const store = new RedisPresenceStore(redisService, testPrefix, 1);
  const userId = `user-exp-${runId}`;
  const key = `${testPrefix}:${userId}:conn-1`;

  await store.add(userId, 'conn-1');
  assert.equal(await rawClient.exists(key), 1);
  assert.equal(await store.count(), 1);

  // TTL de 1s: espera a expiração real com prazo generoso, sem assumir
  // precisão de relógio.
  const deadline = Date.now() + 5000;
  while ((await rawClient.exists(key)) === 1 && Date.now() < deadline) {
    await sleep(100);
  }
  assert.equal(await rawClient.exists(key), 0, 'a chave expirou sem heartbeat');
  assert.equal(await store.count(), 0, 'usuário expirado sai da contagem');
});

test('adapter Redis cruza instâncias: cliente na instância A recebe broadcast da B', {
  skip: !redisAvailable,
}, async () => {
  // Segunda "instância da API": outro RedisService, com o seu par pub/sub.
  const redisServiceB = new RedisService();
  await redisServiceB.onModuleInit();
  assert.equal(redisServiceB.isAvailable(), true);

  const serverA = new RedisIoAdapter(redisService).createIOServer(0, {});
  const serverB = new RedisIoAdapter(redisServiceB).createIOServer(0, {});
  let client;
  try {
    assert.equal(serverA.of('/').adapter.constructor.name, 'RedisAdapter');
    assert.equal(serverB.of('/').adapter.constructor.name, 'RedisAdapter');

    if (!serverA.httpServer.listening) {
      await new Promise((resolve) => serverA.httpServer.once('listening', resolve));
    }
    const { port } = serverA.httpServer.address();

    client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    const received = new Promise((resolve) => {
      client.once('m21a:ping', resolve);
    });
    // A assinatura pub/sub do adapter pode levar um instante para ficar
    // pronta; reemite até o cliente receber, com prazo total generoso.
    const emitter = setInterval(() => {
      serverB.emit('m21a:ping', { runId });
    }, 250);
    try {
      const payload = await Promise.race([
        received,
        sleep(10000).then(() => {
          throw new Error('broadcast da instância B não chegou ao cliente da A em 10s');
        }),
      ]);
      assert.deepEqual(payload, { runId });
    } finally {
      clearInterval(emitter);
    }
  } finally {
    if (client) client.close();
    serverA.close();
    serverB.close();
    await redisServiceB.onModuleDestroy();
  }
});
