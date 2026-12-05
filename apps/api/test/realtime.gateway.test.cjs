const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const {
  RealtimeGateway,
  SESSION_REVALIDATION_MS,
  WORLD_COORDINATE_LIMIT,
  isValidMapId,
  isValidWorldPosition,
} = require('../dist/realtime/realtime.gateway');

const snapshot = { online: 1, store: 'memory', updatedAt: '2026-01-01T00:00:00.000Z' };

let jwt;
let auth;
let validateSessionCalls;
let sessionValid;
let presence;
let joins;
let leaves;
let heartbeats;
let server;
let serverEmits;
let gateway;

function createClient() {
  const emitted = [];
  const roomEmits = [];
  const joined = [];
  let disconnected = false;
  const client = {
    id: 'socket-1',
    data: {},
    handshake: { headers: { cookie: 'sf_session=token-valido' } },
    emit: (event, data) => { emitted.push({ event, data }); },
    disconnect: () => { disconnected = true; },
    join: (mapId) => { joined.push(mapId); },
    to: (mapId) => ({
      emit: (event, data) => { roomEmits.push({ mapId, event, data }); },
    }),
    emitted,
    roomEmits,
    joined,
    get disconnected() { return disconnected; },
  };
  return client;
}

beforeEach(() => {
  jwt = {
    verifyAsync: async () => ({ sub: 'user-1', jti: 'jti-1', tv: 0 }),
  };
  validateSessionCalls = [];
  sessionValid = true;
  auth = {
    validateSession: async (userId, jti, tv) => {
      validateSessionCalls.push({ userId, jti, tv });
      return sessionValid;
    },
  };
  joins = [];
  leaves = [];
  heartbeats = [];
  presence = {
    join: async (userId, connectionId) => { joins.push({ userId, connectionId }); return snapshot; },
    leave: async (userId, connectionId) => { leaves.push({ userId, connectionId }); return snapshot; },
    heartbeat: async (userId, connectionId) => { heartbeats.push({ userId, connectionId }); },
    snapshot: async () => snapshot,
  };
  serverEmits = [];
  server = { emit: (event, data) => { serverEmits.push({ event, data }); } };
  gateway = new RealtimeGateway(jwt, presence, auth);
  gateway.server = server;
});

async function connect(client = createClient()) {
  await gateway.handleConnection(client);
  return client;
}

test('handleConnection recusa sessão inválida sem registrar presença', async () => {
  sessionValid = false;
  const client = createClient();

  await gateway.handleConnection(client);

  assert.equal(validateSessionCalls.length, 1);
  assert.deepEqual(validateSessionCalls[0], { userId: 'user-1', jti: 'jti-1', tv: 0 });
  assert.equal(joins.length, 0);
  assert.equal(client.emitted.length, 0);
  assert.equal(client.disconnected, true);
});

test('handleConnection aceita sessão válida, registra presença e guarda jti/tv', async () => {
  const client = await connect();

  assert.deepEqual(joins, [{ userId: 'user-1', connectionId: 'socket-1' }]);
  assert.deepEqual(client.emitted, [{ event: 'session:ready', data: { userId: 'user-1', online: 1 } }]);
  assert.deepEqual(serverEmits, [{ event: 'world:presence', data: snapshot }]);
  assert.equal(client.data.userId, 'user-1');
  assert.equal(client.data.jti, 'jti-1');
  assert.equal(client.data.tv, 0);
  assert.ok(typeof client.data.sessionValidatedAt === 'number');
  assert.equal(client.disconnected, false);
});

test('handleDisconnect remove a presença e avisa o mundo', async () => {
  const client = await connect();
  serverEmits.length = 0;

  await gateway.handleDisconnect(client);

  assert.deepEqual(leaves, [{ userId: 'user-1', connectionId: 'socket-1' }]);
  assert.deepEqual(serverEmits, [{ event: 'world:presence', data: snapshot }]);
});

test('world:ping renova a presença da conexão e responde pong', async () => {
  const client = await connect();

  const result = await gateway.ping(client, { sentAt: 123 });

  assert.deepEqual(heartbeats, [{ userId: 'user-1', connectionId: 'socket-1' }]);
  assert.equal(result.event, 'world:pong');
  assert.equal(result.data.sentAt, 123);
  assert.equal(client.disconnected, false);
});

test('world:presence renova a presença antes de responder', async () => {
  const client = await connect();

  const result = await gateway.requestPresence(client);

  assert.deepEqual(heartbeats, [{ userId: 'user-1', connectionId: 'socket-1' }]);
  assert.deepEqual(result.data, snapshot);
});

test('handleJoinMap não reconsulta o banco dentro da janela de revalidação', async () => {
  const client = await connect();
  assert.equal(validateSessionCalls.length, 1);

  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });

  assert.equal(validateSessionCalls.length, 1);
  assert.deepEqual(client.joined, ['mapa-1']);
  assert.equal(client.disconnected, false);
});

test('handleJoinMap derruba o socket quando a sessão deixa de ser válida', async () => {
  const client = await connect();
  client.data.sessionValidatedAt = Date.now() - SESSION_REVALIDATION_MS - 1000;
  sessionValid = false;

  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });

  assert.equal(validateSessionCalls.length, 2);
  assert.deepEqual(client.joined, []);
  assert.deepEqual(client.emitted.at(-1), { event: 'session:ended', data: { reason: 'account-unavailable' } });
  assert.equal(client.disconnected, true);
});

test('handleJoinMap ignora mapa inválido sem entrar em sala arbitrária', async () => {
  const client = await connect();

  for (const mapId of ['', 'mapa/com-plicado', 'a'.repeat(65), null, 42]) {
    await gateway.handleJoinMap(client, { mapId });
  }

  assert.deepEqual(client.joined, []);
  assert.equal(client.data.mapId, undefined);
  assert.equal(client.disconnected, false);
});

test('handleMove aceita o movimento quando a revalidação confirma a sessão', async () => {
  const client = await connect();
  client.data.sessionValidatedAt = Date.now() - SESSION_REVALIDATION_MS - 1000;

  // O move exige join prévio no mesmo mapa (issue #30, M6).
  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });
  await gateway.handleMove(client, { x: 3, y: 4, mapId: 'mapa-1' });

  assert.equal(validateSessionCalls.length, 2);
  assert.deepEqual(client.roomEmits, [
    { mapId: 'mapa-1', event: 'world:player-moved', data: { userId: 'user-1', x: 3, y: 4 } },
  ]);
  assert.equal(client.disconnected, false);
});

test('handleMove derruba o socket suspenso no meio da sessão sem repassar o movimento', async () => {
  const client = await connect();
  client.data.sessionValidatedAt = Date.now() - SESSION_REVALIDATION_MS - 1000;
  sessionValid = false;

  await gateway.handleMove(client, { x: 3, y: 4, mapId: 'mapa-1' });

  assert.equal(validateSessionCalls.length, 2);
  assert.deepEqual(client.roomEmits, []);
  assert.deepEqual(client.emitted.at(-1), { event: 'session:ended', data: { reason: 'account-unavailable' } });
  assert.equal(client.disconnected, true);
});

test('handleMove sem join prévio é descartado em silêncio', async () => {
  const client = await connect();

  await gateway.handleMove(client, { x: 3, y: 4, mapId: 'mapa-1' });

  assert.deepEqual(client.roomEmits, []);
  assert.equal(client.disconnected, false);
});

test('handleMove para outro mapa que não o do join é descartado', async () => {
  const client = await connect();

  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });
  await gateway.handleMove(client, { x: 3, y: 4, mapId: 'mapa-2' });

  assert.deepEqual(client.roomEmits, []);
  assert.equal(client.disconnected, false);
});

test('handleMove descarta coordenadas inválidas ou fora do mundo', async () => {
  const client = await connect();

  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });
  for (const position of [
    { x: Number.NaN, y: 4 },
    { x: 3, y: Number.POSITIVE_INFINITY },
    { x: WORLD_COORDINATE_LIMIT + 1, y: 0 },
    { x: 0, y: -WORLD_COORDINATE_LIMIT - 1 },
    { x: '3', y: 4 },
  ]) {
    await gateway.handleMove(client, { ...position, mapId: 'mapa-1' });
  }

  assert.deepEqual(client.roomEmits, []);
  assert.equal(client.disconnected, false);
});

test('handleMove descarta mapa inválido mesmo com join prévio válido', async () => {
  const client = await connect();

  await gateway.handleJoinMap(client, { mapId: 'mapa-1' });
  await gateway.handleMove(client, { x: 3, y: 4, mapId: '../mapa-1' });

  assert.deepEqual(client.roomEmits, []);
  assert.equal(client.disconnected, false);
});

test('isValidMapId aceita só identificadores simples e limitados', () => {
  assert.equal(isValidMapId('mapa-1'), true);
  assert.equal(isValidMapId('A_B-2'), true);
  assert.equal(isValidMapId(''), false);
  assert.equal(isValidMapId('mapa/1'), false);
  assert.equal(isValidMapId('-mapa'), false);
  assert.equal(isValidMapId('a'.repeat(64)), true);
  assert.equal(isValidMapId('a'.repeat(65)), false);
  assert.equal(isValidMapId(null), false);
  assert.equal(isValidMapId(42), false);
});

test('isValidWorldPosition aceita só números finitos dentro do limite', () => {
  assert.equal(isValidWorldPosition(0, 0), true);
  assert.equal(isValidWorldPosition(WORLD_COORDINATE_LIMIT, -WORLD_COORDINATE_LIMIT), true);
  assert.equal(isValidWorldPosition(WORLD_COORDINATE_LIMIT + 1, 0), false);
  assert.equal(isValidWorldPosition(Number.NaN, 0), false);
  assert.equal(isValidWorldPosition(0, Number.POSITIVE_INFINITY), false);
  assert.equal(isValidWorldPosition('0', 0), false);
});
