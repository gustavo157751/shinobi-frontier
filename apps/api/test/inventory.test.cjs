const assert = require('node:assert/strict');

const { beforeEach, test } = require('node:test');

const { InventoryService } = require('../dist/inventory/inventory.service');

const { ITEM_CATALOGUE } = require('../dist/inventory/item-catalogue');

const { MAX_ENERGY } = require('../dist/character/energy');

let state;
let prisma;
let service;

beforeEach(() => {
  state = {
    character: {
      id: 'character-1',
      userId: 'user-1',
      level: 1,
      energy: MAX_ENERGY,
      energyUpdatedAt: new Date(),
    },
    items: new Map(),
  };

  prisma = {
    $transaction: async (callback) => callback(prisma),
    character: {
      findFirst: async () => state.character,
      findUnique: async ({ where }) => (state.character.id === where.id ? { ...state.character } : null),
      update: async ({ data }) => {
        const next = { ...state.character };
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'increment' in value) next[key] += value.increment;
          else if (value && typeof value === 'object' && 'decrement' in value) next[key] -= value.decrement;
          else next[key] = value;
        }
        state.character = next;
        return next;
      },
      // Escrita condicional como o Prisma real: só persiste quando a linha
      // ainda tem a âncora (energyUpdatedAt) que o chamador leu (issue #21).
      updateMany: async ({ where, data }) => {
        const row = state.character;
        if (row.id !== where.id) return { count: 0 };
        if (
          where.energyUpdatedAt &&
          row.energyUpdatedAt.getTime() !== new Date(where.energyUpdatedAt).getTime()
        ) {
          return { count: 0 };
        }
        if (where.energy?.gte !== undefined && row.energy < where.energy.gte) return { count: 0 };
        const next = { ...row };
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'increment' in value) next[key] += value.increment;
          else if (value && typeof value === 'object' && 'decrement' in value) next[key] -= value.decrement;
          else next[key] = value;
        }
        state.character = next;
        return { count: 1 };
      },
    },
    characterItem: {
      findMany: async () => [...state.items.values()],
      // Como o Prisma real: devolve uma cópia, não a linha viva do Map.
      // O serviço lê row.quantity depois de consumir o item; com a linha
      // viva, o `remaining` saía 0 em vez de 1.
      findUnique: async ({ where }) => {
        const row = state.items.get(where.characterId_itemCode.itemCode);
        return row ? { ...row } : null;
      },
      delete: async ({ where }) => {
        for (const [code, row] of state.items) {
          if (row.id === where.id) state.items.delete(code);
        }
      },
      update: async ({ where, data }) => {
        const row = [...state.items.values()].find((entry) => entry.id === where.id);
        row.quantity -= data.quantity.decrement;
        return row;
      },
    },
  };

  service = new InventoryService(prisma);
});

function seed(itemCode, quantity) {
  state.items.set(itemCode, { id: `item-${itemCode}`, itemCode, quantity });
}

test('the inventory catalogue is original and usable items restore energy', () => {
  const codes = new Set(ITEM_CATALOGUE.map((item) => item.code));
  assert.equal(codes.size, ITEM_CATALOGUE.length);

  for (const item of ITEM_CATALOGUE) {
    assert.ok(item.description.length > 20);
    if (item.kind === 'CONSUMABLE') assert.ok(item.effect?.energy > 0);
    else assert.equal(item.effect, undefined);
  }
});

test('overview lists only owned items, ordered by the catalogue', async () => {
  seed('EMBER_RATION', 2);
  seed('HERBAL_TONIC', 1);

  const overview = await service.overview('user-1');

  assert.equal(overview.energy, MAX_ENERGY);
  assert.equal(overview.items.length, 2);
  assert.deepEqual(overview.items.map((item) => item.code), ['HERBAL_TONIC', 'EMBER_RATION']);
  assert.equal(overview.items[0].quantity, 1);
  assert.equal(overview.items[0].usable, true);
  assert.equal(overview.items[1].quantity, 2);
});

test('overview applies pending energy regeneration lazily', async () => {
  state.character.energy = 40;
  state.character.energyUpdatedAt = new Date(Date.now() - 5 * 60_000);

  const overview = await service.overview('user-1');

  assert.equal(overview.energy, 45);
  assert.equal(state.character.energy, 45);
});

test('overview never shows unknown or empty item rows', async () => {
  seed('NOT_IN_CATALOGUE', 3);
  seed('HERBAL_TONIC', 0);

  const overview = await service.overview('user-1');

  assert.deepEqual(overview.items, []);
});

test('using a tonic restores energy without overflowing and consumes the item', async () => {
  seed('HERBAL_TONIC', 2);
  state.character.energy = 90;

  const result = await service.use('user-1', 'HERBAL_TONIC');

  assert.equal(result.restored, 10);
  assert.equal(result.character.energy, MAX_ENERGY);
  assert.ok(result.character.energyUpdatedAt instanceof Date);
  assert.equal(result.item.remaining, 1);
  assert.equal(state.items.get('HERBAL_TONIC').quantity, 1);
});

test('using one of several items removes a single unit', async () => {
  seed('EMBER_RATION', 3);
  state.character.energy = 10;

  const result = await service.use('user-1', 'EMBER_RATION');

  assert.equal(result.restored, 35);
  assert.equal(result.character.energy, 45);
  assert.equal(state.items.get('EMBER_RATION').quantity, 2);
});

test('using the last unit deletes the row', async () => {
  seed('HERBAL_TONIC', 1);
  state.character.energy = 10;

  const result = await service.use('user-1', 'HERBAL_TONIC');

  assert.equal(result.item.remaining, 0);
  assert.equal(state.items.has('HERBAL_TONIC'), false);
});

test('using rejects unknown, missing, material and full-energy items', async () => {
  await assert.rejects(service.use('user-1', 'NAO_EXISTE'), (error) => error.getStatus() === 400);
  await assert.rejects(service.use('user-1', 'HERBAL_TONIC'), (error) => error.getStatus() === 400);

  seed('VEIL_SHARD', 1);
  await assert.rejects(service.use('user-1', 'VEIL_SHARD'), (error) => error.getStatus() === 400);

  seed('HERBAL_TONIC', 1);
  state.character.energy = MAX_ENERGY;
  await assert.rejects(service.use('user-1', 'HERBAL_TONIC'), (error) => error.getStatus() === 400);
  assert.equal(state.items.get('HERBAL_TONIC').quantity, 1, 'uso recusado não consome');
});
