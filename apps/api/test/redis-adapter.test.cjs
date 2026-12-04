const assert = require('node:assert/strict');
const { test } = require('node:test');

const { RedisIoAdapter } = require('../dist/realtime/redis-io.adapter');

/** Cliente Redis falso com a interface mínima usada pelo adapter. */
function createFakeRedisClient() {
  return {
    on: () => {},
    subscribe: async () => {},
    psubscribe: async () => {},
    unsubscribe: async () => {},
    punsubscribe: async () => {},
    publish: async () => 0,
    quit: async () => {},
    disconnect: () => {},
  };
}

function createRedisService(clients) {
  return { createAdapterClients: () => clients };
}

test('sem Redis, sobe sem adapter e sem lançar erro (modo single-instance)', async () => {
  const adapter = new RedisIoAdapter(createRedisService(null));
  const server = adapter.createIOServer(0, {});
  try {
    // Adapter padrão em memória do socket.io.
    assert.equal(server.of('/').adapter.constructor.name, 'Adapter');
  } finally {
    server.close();
  }
});

test('com Redis, aplica o adapter Redis ao servidor', async () => {
  const adapter = new RedisIoAdapter(createRedisService({
    pubClient: createFakeRedisClient(),
    subClient: createFakeRedisClient(),
  }));
  const server = adapter.createIOServer(0, {});
  try {
    assert.equal(server.of('/').adapter.constructor.name, 'RedisAdapter');
  } finally {
    server.close();
  }
});
