const assert = require('node:assert/strict');

const { beforeEach, test } = require('node:test');

const { CraftingService } = require('../dist/crafting/crafting.service');

const { RECIPE_CATALOGUE } = require('../dist/crafting/recipe-catalogue');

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
      gold: 0,
      energy: 50,
      energyUpdatedAt: new Date(),
      vitality: 10,
    },
    items: new Map([
      ['VEIL_SHARD', { id: 'item-veil-shard', itemCode: 'VEIL_SHARD', quantity: 2 }],
      ['ASH_SIGIL', { id: 'item-ash-sigil', itemCode: 'ASH_SIGIL', quantity: 1 }],
    ]),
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
      findUnique: async ({ where }) =>
        state.items.get(where.characterId_itemCode.itemCode) ?? null,
      upsert: async ({ where, update, create }) => {
        const code = where.characterId_itemCode.itemCode;
        const existing = state.items.get(code);
        if (existing) {
          existing.quantity += update.quantity.increment;
          return existing;
        }
        const next = { id: `item-${code}`, ...create };
        state.items.set(code, next);
        return next;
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

  service = new CraftingService(prisma);
});

test('crafting recipes are defined, affordable and output real items', () => {
  // O catálogo vive em recipe-catalogue.ts (RECIPE_CATALOGUE); o serviço só
  // o importa, então o teste lê o catálogo, não o fonte do serviço.
  const recipes = RECIPE_CATALOGUE;
  assert.ok(recipes.length >= 2);

  const codes = new Set();
  for (const recipe of recipes) {
    assert.ok(!codes.has(recipe.code), `receita duplicada: ${recipe.code}`);
    codes.add(recipe.code);
    assert.ok(ITEM_CATALOGUE.some((item) => item.code === recipe.output.itemCode));
    assert.ok(Number.isInteger(recipe.goldCost) && recipe.goldCost >= 0);
    assert.ok(recipe.inputs.length > 0);
    for (const input of recipe.inputs) {
      assert.ok(ITEM_CATALOGUE.some((item) => item.code === input.itemCode));
      assert.ok(input.quantity >= 1);
    }
  }
});

test('overview lists recipes with affordability and owned materials', async () => {
  const overview = await service.overview('user-1');

  assert.equal(overview.energy, 50);
  assert.equal(overview.gold, 0);
  assert.ok(overview.recipes.length >= 2);

  const elixir = overview.recipes.find((recipe) => recipe.code === 'VEIL_ELIXIR');
  assert.equal(elixir.output.code, 'VEIL_ELIXIR');
  assert.equal(elixir.locked, true, 'nível 2 exigido, personagem nível 1');
  assert.equal(elixir.affordable, false, 'ouro 0 < 15');
  assert.deepEqual(elixir.inputs, [
    { code: 'VEIL_SHARD', name: 'Estilhaço do Véu', quantity: 2, owned: 2 },
  ]);
});

test('crafting consumes gold and materials and creates the output item', async () => {
  state.character.level = 2;
  state.character.gold = 100;

  const result = await service.craft('user-1', 'VEIL_ELIXIR');

  assert.equal(result.recipe.code, 'VEIL_ELIXIR');
  assert.equal(result.character.gold, 85);
  assert.equal(result.output.quantity, 1);
  assert.equal(state.items.has('VEIL_SHARD'), false, 'a última unidade some do inventário');
  assert.equal(state.items.get('VEIL_ELIXIR').quantity, 1);
});

test('crafting is rejected for unknown recipes, missing materials and missing gold', async () => {
  state.character.level = 2;

  await assert.rejects(service.craft('user-1', 'NAO_EXISTE'), (error) => error.getStatus() === 400);

  state.items.get('VEIL_SHARD').quantity = 0;
  await assert.rejects(service.craft('user-1', 'VEIL_ELIXIR'), (error) => error.getStatus() === 400);

  state.items.get('VEIL_SHARD').quantity = 2;
  state.character.gold = 0;
  await assert.rejects(service.craft('user-1', 'VEIL_ELIXIR'), (error) => error.getStatus() === 400);

  assert.equal(state.items.get('VEIL_SHARD').quantity, 2, 'forja recusada não consome nada');
});
