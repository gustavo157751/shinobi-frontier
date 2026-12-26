const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const { PresenceController } = require('../dist/realtime/presence.controller');
const { PresenceService } = require('../dist/realtime/presence.service');

const offlineRedis = {
  isAvailable: () => false,
  getStatus: () => 'disabled',
  withClient: async () => null,
};

let controller;
const req = (sub) => ({ user: { sub } });

beforeEach(() => {
  controller = new PresenceController(new PresenceService(offlineRedis));
});

test('join/heartbeat/leave via HTTP contam o jogador uma vez', async () => {
  let snapshot = await controller.join(req('user-1'), { connectionId: 'godot-a1' });
  assert.equal(snapshot.online, 1);

  // Segunda instância do mesmo jogador não infla o contador.
  snapshot = await controller.join(req('user-1'), { connectionId: 'godot-b2' });
  assert.equal(snapshot.online, 1);

  snapshot = await controller.heartbeat(req('user-1'), { connectionId: 'godot-a1' });
  assert.equal(snapshot.online, 1);

  snapshot = await controller.leave(req('user-1'), { connectionId: 'godot-a1' });
  assert.equal(snapshot.online, 1, 'a outra instância ainda está no hub');

  snapshot = await controller.leave(req('user-1'), { connectionId: 'godot-b2' });
  assert.equal(snapshot.online, 0);
});

test('snapshot conta jogadores distintos', async () => {
  await controller.join(req('user-1'), { connectionId: 'godot-a1' });
  await controller.join(req('user-2'), { connectionId: 'godot-c3' });
  const snapshot = await controller.snapshot();
  assert.equal(snapshot.online, 2);
});
