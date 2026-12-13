const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const { PresenceService } = require('../dist/realtime/presence.service');
const {
  MemoryPresenceStore,
  RedisPresenceStore,
  PRESENCE_KEY_PREFIX,
  PRESENCE_TTL_SECONDS,
} = require('../dist/realtime/presence.store');
const { RedisService } = require('../dist/redis/redis.service');

const offlineRedis = {
  isAvailable: () => false,
  getStatus: () => 'disabled',
  withClient: async () => null,
};

let service;

beforeEach(() => {
  service = new PresenceService(offlineRedis);
});

test('counts a player once even with multiple open tabs', async () => {
  await service.join('user-1', 'socket-a');
  let snapshot = await service.join('user-1', 'socket-b');

  assert.equal(snapshot.online, 1);
  assert.equal(service.localPlayers(), 1);

  snapshot = await service.leave('user-1', 'socket-a');
  assert.equal(snapshot.online, 1, 'a segunda aba ainda está conectada');

  snapshot = await service.leave('user-1', 'socket-b');
  assert.equal(snapshot.online, 0);
  assert.equal(service.localPlayers(), 0);
});

test('keeps distinct players counted separately', async () => {
  await service.join('user-1', 'socket-a');
  const snapshot = await service.join('user-2', 'socket-b');

  assert.equal(snapshot.online, 2);
  assert.equal(service.localPlayers(), 2);
});

test('ignores disconnects for sockets that were never registered', async () => {
  await service.join('user-1', 'socket-a');

  const snapshot = await service.leave('user-1', 'socket-unknown');
  assert.equal(snapshot.online, 1);

  const unknownUser = await service.leave('user-9', 'socket-x');
  assert.equal(unknownUser.online, 1);
});

test('reports the memory store while Redis is unavailable', async () => {
  const snapshot = await service.join('user-1', 'socket-a');
  assert.equal(snapshot.store, 'memory');
  assert.match(snapshot.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('uses Redis for presence when it is available', async () => {
  const written = [];
  const keys = [
    `${PRESENCE_KEY_PREFIX}:user-1:socket-a`,
    `${PRESENCE_KEY_PREFIX}:user-1:socket-b`,
    `${PRESENCE_KEY_PREFIX}:user-2:socket-c`,
  ];
  const redis = {
    isAvailable: () => true,
    getStatus: () => 'connected',
    withClient: async (operation) => operation({
      set: async (key, value, mode, ttl) => { written.push(['set', key, value, mode, ttl]); return 'OK'; },
      del: async (key) => { written.push(['del', key]); return 1; },
      scan: async () => { written.push(['scan']); return ['0', keys]; },
    }),
  };
  const shared = new PresenceService(redis);

  const snapshot = await shared.join('user-1', 'socket-a');
  assert.equal(snapshot.store, 'redis');
  assert.equal(snapshot.online, 2, 'duas abas do mesmo jogador contam como um');
  // A chave é escrita duas vezes: a repopulação do failover/failback (M5)
  // re-registra as conexões locais na primeira chamada de activeStore() e
  // o join ainda faz o add explícito. Depois vem o scan da contagem.
  assert.deepEqual(written[0], ['set', `${PRESENCE_KEY_PREFIX}:user-1:socket-a`, '1', 'EX', PRESENCE_TTL_SECONDS]);
  assert.deepEqual(written[1], ['set', `${PRESENCE_KEY_PREFIX}:user-1:socket-a`, '1', 'EX', PRESENCE_TTL_SECONDS]);
  assert.deepEqual(written[2], ['scan']);
});

test('drops the player from both stores so a failover does not leave ghosts', async () => {
  const calls = [];
  const redis = {
    isAvailable: () => true,
    withClient: async (operation) => operation({
      set: async () => 'OK',
      del: async (key) => { calls.push(['del', key]); return 1; },
      scan: async () => ['0', []],
    }),
  };
  const shared = new PresenceService(redis);
  await shared.join('user-1', 'socket-a');
  await shared.leave('user-1', 'socket-a');

  assert.deepEqual(calls[0], ['del', `${PRESENCE_KEY_PREFIX}:user-1:socket-a`]);
});

test('heartbeat renova a presença da conexão', async () => {
  const heartbeats = [];
  const redis = {
    isAvailable: () => true,
    withClient: async (operation) => operation({
      set: async (key) => { heartbeats.push(key); return 'OK'; },
      del: async () => 1,
      scan: async () => ['0', []],
    }),
  };
  const shared = new PresenceService(redis);
  await shared.join('user-1', 'socket-a');
  heartbeats.length = 0;

  await shared.heartbeat('user-1', 'socket-a');

  assert.deepEqual(heartbeats, [`${PRESENCE_KEY_PREFIX}:user-1:socket-a`]);
});

test('memory store deduplicates repeated adds', async () => {
  const store = new MemoryPresenceStore();
  await store.add('user-1', 'socket-a');
  await store.add('user-1', 'socket-a');
  await store.add('user-1', 'socket-b');
  assert.equal(await store.count(), 1, 'duas abas contam como um jogador');

  await store.remove('user-1', 'socket-a');
  assert.equal(await store.count(), 1, 'a segunda aba ainda está online');

  await store.remove('user-1', 'socket-b');
  await store.remove('user-1', 'socket-b');
  assert.equal(await store.count(), 0);
});

test('memory store expira a presença sem heartbeat', async () => {
  let now = 0;
  const store = new MemoryPresenceStore(60_000, () => now);
  await store.add('user-1', 'socket-a');
  assert.equal(await store.count(), 1);

  now = 59_000;
  assert.equal(await store.count(), 1, 'ainda dentro do TTL');

  now = 60_000;
  assert.equal(await store.count(), 0, 'sem heartbeat a presença some sozinha');
});

test('memory store renova o TTL com heartbeat', async () => {
  let now = 0;
  const store = new MemoryPresenceStore(60_000, () => now);
  await store.add('user-1', 'socket-a');

  now = 50_000;
  await store.heartbeat('user-1', 'socket-a');

  now = 100_000;
  assert.equal(await store.count(), 1, 'o heartbeat renovou por mais 60s');

  now = 110_000;
  assert.equal(await store.count(), 0);
});

test('redis presence store degrades to zero instead of throwing when Redis fails', async () => {
  const store = new RedisPresenceStore({ withClient: async () => null });
  await store.add('user-1', 'socket-a');
  await store.heartbeat('user-1', 'socket-a');
  await store.remove('user-1', 'socket-a');
  assert.equal(await store.count(), 0);
});

test('RedisService stays disabled and skipped when REDIS_URL is not configured', async () => {
  const previous = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    const redis = new RedisService();
    await redis.onModuleInit();

    assert.equal(redis.isAvailable(), false);
    assert.equal(redis.getStatus(), 'disabled');
    assert.deepEqual(await redis.health(), { status: 'disabled' });
    assert.equal(await redis.withClient(async () => 'never'), null);

    await redis.onModuleDestroy();
  } finally {
    if (previous !== undefined) process.env.REDIS_URL = previous;
  }
});

// --- Failover/failback (issue #30, M5) --------------------------------------
// Redis falso com disponibilidade controlável e as chaves observáveis. O
// `withClient` imita o `RedisService` real: fora do ar devolve null e uma
// falha na operação é engolida (presença nunca derruba a requisição).
function createFakeRedis() {
  const keys = new Map();
  const state = { available: false, failWrites: false };
  const client = {
    set: async (key, value) => {
      if (state.failWrites) throw new Error('Redis fora do ar');
      keys.set(key, value);
      return 'OK';
    },
    del: async (key) => {
      keys.delete(key);
      return 1;
    },
    scan: async () => ['0', [...keys.keys()]],
  };
  const service = {
    isAvailable: () => state.available,
    getStatus: () => (state.available ? 'connected' : 'unavailable'),
    withClient: async (operation) => {
      if (!state.available) return null;
      try {
        return await operation(client);
      } catch {
        return null;
      }
    },
  };
  return { keys, state, service };
}

const CONNECTION_KEYS = [
  `${PRESENCE_KEY_PREFIX}:user-1:socket-a`,
  `${PRESENCE_KEY_PREFIX}:user-1:socket-b`,
  `${PRESENCE_KEY_PREFIX}:user-2:socket-c`,
];

test('failover para a memória mantém a contagem e o failback repopula o Redis a partir do mapa local', async () => {
  const fake = createFakeRedis();
  fake.state.available = true;
  const service = new PresenceService(fake.service);

  await service.join('user-1', 'socket-a');
  await service.join('user-1', 'socket-b');
  await service.join('user-2', 'socket-c');
  assert.deepEqual([...fake.keys.keys()].sort(), [...CONNECTION_KEYS].sort());

  // Redis cai: o store ativo passa a ser a memória, repovoada do mapa local.
  fake.state.available = false;
  const offline = await service.snapshot();
  assert.equal(offline.store, 'memory');
  assert.equal(offline.online, 2);

  // O Redis volta vazio (restart sem persistência): o failback tem que
  // re-registrar cada conexão viva a partir do mapa local.
  fake.keys.clear();
  fake.state.available = true;
  const back = await service.snapshot();
  assert.equal(back.store, 'redis');
  assert.equal(back.online, 2);
  assert.deepEqual([...fake.keys.keys()].sort(), [...CONNECTION_KEYS].sort());
});

test('snapshot não subconta durante a transição quando o novo store ainda está vazio', async () => {
  const fake = createFakeRedis();
  fake.state.available = true;
  fake.state.failWrites = true; // escritas no Redis falham e são ignoradas
  const service = new PresenceService(fake.service);

  await service.join('user-1', 'socket-a');
  await service.join('user-2', 'socket-b');

  const snapshot = await service.snapshot();
  assert.equal(snapshot.store, 'redis');
  assert.equal(snapshot.online, 2, 'o piso é o mapa local, não o store vazio');
  assert.equal(fake.keys.size, 0, 'nenhuma chave chegou ao Redis');
});

test('leave durante o failover não deixa fantasma no Redis quando ele volta', async () => {
  const fake = createFakeRedis();
  fake.state.available = true;
  const service = new PresenceService(fake.service);

  await service.join('user-1', 'socket-a');
  await service.join('user-2', 'socket-b');

  fake.state.available = false;
  await service.snapshot(); // força a troca para o store de memória
  await service.leave('user-1', 'socket-a');
  await service.leave('user-2', 'socket-b');
  assert.equal(service.localPlayers(), 0);

  // O Redis volta vazio: a repopulação não tem o que restaurar.
  fake.keys.clear();
  fake.state.available = true;
  const snapshot = await service.snapshot();
  assert.equal(snapshot.online, 0);
  assert.equal(fake.keys.size, 0, 'nada para repovoar: ninguém está online');
});
