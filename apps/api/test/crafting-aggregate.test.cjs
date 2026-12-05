const assert = require('node:assert/strict');
const { test } = require('node:test');

const { aggregateRecipeInputs } = require('../dist/crafting/crafting.service');

test('aggregateRecipeInputs soma insumos duplicados do mesmo item', () => {
  assert.deepEqual(
    aggregateRecipeInputs([
      { itemCode: 'VEIL_SHARD', quantity: 2 },
      { itemCode: 'ASH_SIGIL', quantity: 1 },
      { itemCode: 'VEIL_SHARD', quantity: 3 },
    ]),
    [
      { itemCode: 'VEIL_SHARD', quantity: 5 },
      { itemCode: 'ASH_SIGIL', quantity: 1 },
    ],
  );
});

test('aggregateRecipeInputs mantém a ordem da primeira ocorrência', () => {
  assert.deepEqual(
    aggregateRecipeInputs([
      { itemCode: 'ASH_SIGIL', quantity: 1 },
      { itemCode: 'VEIL_SHARD', quantity: 2 },
      { itemCode: 'ASH_SIGIL', quantity: 4 },
    ]),
    [
      { itemCode: 'ASH_SIGIL', quantity: 5 },
      { itemCode: 'VEIL_SHARD', quantity: 2 },
    ],
  );
});

test('aggregateRecipeInputs não altera insumos sem repetição', () => {
  assert.deepEqual(
    aggregateRecipeInputs([
      { itemCode: 'VEIL_SHARD', quantity: 2 },
      { itemCode: 'ASH_SIGIL', quantity: 1 },
    ]),
    [
      { itemCode: 'VEIL_SHARD', quantity: 2 },
      { itemCode: 'ASH_SIGIL', quantity: 1 },
    ],
  );
});

test('aggregateRecipeInputs devolve lista vazia para entrada vazia', () => {
  assert.deepEqual(aggregateRecipeInputs([]), []);
});
