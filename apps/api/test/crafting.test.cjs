const assert = require('node:assert/strict');

const { beforeEach, test } = require('node:test');

const { CraftingService } = require('../dist/crafting/crafting.service');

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
      ['CLOUD_SILK', { id: 'item-cloud-silk', itemCode: 'CLOUD_SILK', quantity: 2 }],
      ['EMBER_SHARD', { id: 'item-ember-shard', itemCode: 'EMBER_SHARD', quantity: 1 }],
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
  const serviceSource = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'crafting', 'crafting.service.ts'),
    'utf8',
  );
  const recipeBlock = serviceSource.match(/const RECIPES[\s\S]*?\n\];/);
  assert.ok(recipeBlock, 'o serviço de forja precisa declarar RECIPES');

  const recipes = eval(`${recipeBlock[0]}; RECIPES`);
  assert.ok(recipes.length >= 2);

  const codes = new Set();
  for (const recipe of recipes) {
    assert.ok(!codes.has(recipe.code), `receita duplicada: ${recipe.code}`);
    codes.add(recipe.code);
    assert.ok(ITEM_CATALOGUE.some((item) => item.code === recipe.output.itemCode));
    assert.ok(recipe.goldCost > 0);
    assert.ok(recipe.ingredients.length > 0);
    for (const ingredient of recipe.ingredients) {
      assert.ok(ITEM_CATALOGUE.some((item) => item.code === ingredient.itemCode));
      assert.ok(ingredient.quantity >= 1);
    }
  }
});

test('overview lists recipes with affordability and owned materials', async () => {
  const overview = await service.overview('user-1');

  assert.equal(overview.energy, 50);
  assert.equal(overview.gold, 0);
  assert.ok(overview.recipes.length >= 2);

  const tonic = overview.recipes.find((recipe) => recipe.code === 'FORGE_TONIC');
  assert.equal(tonic.output.itemCode, 'HERBAL_TONIC');
  assert.equal(tonic.affordable, false);
  assert.equal(tonic.canCraft, false);
  assert.deepEqual(tonic.ingredients, [
    { itemCode: 'CLOUD_SILK', name: 'Seda de Nuvem', quantity: 1, owned: 2, enough: true },
    { itemCode: 'EMBER_SHARD', name: 'Fragmento de Brasa', quantity: 1, owned: 1, enough: true },
  ]);
});

test('crafting consumes gold and materials and creates the output item', async () => {
  state.character.gold = 100;

  const result = await service.craft('user-1', 'FORGE_TONIC');

  assert.equal(result.recipe.code, 'FORGE_TONIC');
  assert.equal(result.character.gold, 60);
  assert.equal(result.item.quantity, 1);
  assert.equal(state.items.get('CLOUD_SILK').quantity, 1);
  assert.equal(state.items.has('EMBER_SHARD'), false, 'a última unidade some do inventário');
  assert.equal(state.items.get('HERBAL_TONIC').quantity, 1);
});

test('crafting is rejected for unknown recipes, missing materials and missing gold', async () => {
  await assert.rejects(service.craft('user-1', 'NAO_EXISTE'), (error) => error.getStatus() === 400);

  state.items.get('EMBER_SHARD').quantity = 0;
  await assert.rejects(service.craft('user-1', 'FORGE_TONIC'), (error) => error.getStatus() === 400);

  state.items.get('EMBER_SHARD').quantity = 1;
  state.character.gold = 0;
  await assert.rejects(service.craft('user-1', 'FORGE_TONIC'), (error) => error.getStatus() === 400);

  assert.equal(state.items.get('CLOUD_SILK').quantity, 2, 'forja recusada não consome nada');
});
