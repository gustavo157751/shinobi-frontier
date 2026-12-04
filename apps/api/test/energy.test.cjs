const assert = require('node:assert/strict');

const { beforeEach, test } = require('node:test');

const {
  regenerateEnergy,
  refreshEnergy,
  MAX_ENERGY,
  ENERGY_REGEN_INTERVAL_MS,
} = require('../dist/character/energy');

/**
 * Banco em memória com a mesma semântica do Prisma real para updateMany:
 * só persiste quando a linha ainda tem a âncora (energyUpdatedAt) e o saldo
 * (energy >= gte) que o chamador leu.
 */
function createStore(character) {
  const state = { character: { ...character } };

  const client = {
    character: {
      findUnique: async ({ where }) =>
        state.character.id === where.id ? { ...state.character } : null,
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
  };

  return { state, client };
}

const NOW = new Date('2026-12-04T12:00:00.000Z');

let state;
let client;

beforeEach(() => {
  ({ state, client } = createStore({
    id: 'character-1',
    energy: 50,
    energyUpdatedAt: new Date(NOW.getTime() - 30 * 60_000),
  }));
});

test('regenerateEnergy soma 1 por minuto, preserva a fração e descarta o excedente no teto', () => {
  const tick = regenerateEnergy(50, new Date(NOW.getTime() - 30 * 60_000), NOW);
  assert.equal(tick.energy, 80);
  assert.equal(tick.gained, 30);
  assert.equal(tick.energyUpdatedAt.getTime(), NOW.getTime());

  const partial = regenerateEnergy(50, new Date(NOW.getTime() - 90_000), NOW);
  assert.equal(partial.energy, 51);
  assert.equal(partial.energyUpdatedAt.getTime(), NOW.getTime() - 30_000);

  const capped = regenerateEnergy(95, new Date(NOW.getTime() - 30 * 60_000), NOW);
  assert.equal(capped.energy, MAX_ENERGY);
  assert.equal(capped.gained, 5);
  assert.equal(capped.energyUpdatedAt.getTime(), NOW.getTime());

  const full = regenerateEnergy(MAX_ENERGY, new Date(NOW.getTime() - 60_000), NOW);
  assert.equal(full.gained, 0);
  assert.equal(full.energy, MAX_ENERGY);
});

test('refreshEnergy persiste a regeneração quando a âncora ainda é a lida', async () => {
  const result = await refreshEnergy(client, { ...state.character }, NOW);

  assert.equal(result.energy, 80);
  assert.equal(state.character.energy, 80);
  assert.equal(state.character.energyUpdatedAt.getTime(), NOW.getTime());
});

test('refreshEnergy não escreve quando não há ganho pendente', async () => {
  let writes = 0;
  client.character.updateMany = async () => {
    writes += 1;
    return { count: 1 };
  };

  const fresh = { ...state.character, energy: 50, energyUpdatedAt: NOW };
  const result = await refreshEnergy(client, fresh, NOW);

  assert.equal(result, fresh);
  assert.equal(writes, 0, 'leitura sem ganho não pode virar escrita');
});

test('refreshEnergy concorrente com um gasto não ressuscita a energia (issue #21)', async () => {
  // Intercalação da issue: o overview lê energy=50 com +30 de regen pendente.
  const overviewSnapshot = { ...state.character };

  // O accept completa antes: regen (50 → 80) e gasto de 12 → 68.
  const acceptTick = regenerateEnergy(state.character.energy, state.character.energyUpdatedAt, NOW);
  state.character = {
    ...state.character,
    energy: acceptTick.energy - 12,
    energyUpdatedAt: NOW,
  };
  assert.equal(state.character.energy, 68);

  // O refreshEnergy do overview, com o snapshot antigo, não pode gravar 80.
  const result = await refreshEnergy(client, overviewSnapshot, NOW);

  assert.equal(result.energy, 68, 'o estado fresco vence o snapshot antigo');
  assert.equal(state.character.energy, 68, 'os 12 gastos não ressuscitam');
});

test('dois refreshEnergy com o mesmo snapshot só aplicam a regeneração uma vez', async () => {
  const snapshot = { ...state.character };

  const first = await refreshEnergy(client, snapshot, NOW);
  const second = await refreshEnergy(client, snapshot, NOW);

  assert.equal(first.energy, 80);
  assert.equal(second.energy, 80);
  assert.equal(state.character.energy, 80);
});

test('updateMany condicional recusa débito quando o saldo não cobre o custo', async () => {
  const spent = await client.character.updateMany({
    where: { id: 'character-1', energy: { gte: 60 }, energyUpdatedAt: state.character.energyUpdatedAt },
    data: { energy: { decrement: 60 }, energyUpdatedAt: NOW },
  });

  assert.equal(spent.count, 0);
  assert.equal(state.character.energy, 50, 'gasto recusado não mexe no saldo');
});

test('ENERGY_REGEN_INTERVAL_MS é de um minuto', () => {
  assert.equal(ENERGY_REGEN_INTERVAL_MS, 60_000);
});
