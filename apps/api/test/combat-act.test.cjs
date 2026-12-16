const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const { CombatService } = require('../dist/combat/combat.service');

const NO_TEAM = {
  power: 0,
  damageBonus: 0,
  techniqueBonus: 0,
  guardChakra: 0,
  damageReduction: 0,
};

function battleState({ enemyHp = 10, playerHp = 120, mission } = {}) {
  const state = {
    enemy: { code: 'VEIL_SCOUT', name: 'Batedor do Véu', level: 1, maxHp: 112, hp: enemyHp, attack: 11 },
    player: { hp: playerHp, maxHp: 120, chakra: 120, maxChakra: 120 },
    turn: 1,
    logs: [],
    team: { ...NO_TEAM },
  };
  if (mission) state.mission = mission;
  return state;
}

/**
 * Prisma mínimo em memória para o `act`: cobre a virada condicional da
 * batalha, a concessão de recompensa e o retry de serialização — como o
 * Postgres real, sem rollback de verdade.
 */
function createStore({
  flipCount = 1,
  finishedBattle = null,
  grant = null,
  failTransactions = 0,
  missionRecord = null,
  enemyHp = 10,
  playerHp = 120,
  mission = null,
  gold = 0,
  experience = 0,
} = {}) {
  const state = {
    character: {
      id: 'character-1',
      userId: 'user-1',
      level: 1,
      experience,
      strength: 10,
      vitality: 10,
      agility: 10,
      intelligence: 10,
      energy: 90,
      energyUpdatedAt: new Date(),
      gold,
    },
    battle: {
      id: 'battle-1',
      characterId: 'character-1',
      status: 'ACTIVE',
      state: battleState({ enemyHp, playerHp, mission }),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    finishedBattle,
    grants: new Map(),
    items: new Map(),
    missionRecord,
    transactions: 0,
    failedTransactions: 0,
  };
  if (grant) state.grants.set(grant.battleId, grant);

  const prisma = {
    $transaction: async (callback) => {
      state.transactions += 1;
      if (state.failedTransactions < failTransactions) {
        state.failedTransactions += 1;
        const error = new Error('Transaction failed due to a write conflict');
        error.code = 'P2034';
        throw error;
      }
      return callback(prisma);
    },
    character: {
      findFirst: async () => ({ ...state.character }),
      findUnique: async () => ({ ...state.character }),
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
    },
    combatBattle: {
      findFirst: async () => (state.battle.status === 'ACTIVE' ? state.battle : null),
      findUnique: async ({ where }) => {
        if (state.finishedBattle && where.id === state.finishedBattle.id) return state.finishedBattle;
        return state.battle.id === where.id ? state.battle : null;
      },
      updateMany: async ({ where, data }) => {
        if (state.battle.id !== where.id) return { count: 0 };
        if (where.status && state.battle.status !== where.status) return { count: 0 };
        if (flipCount === 0) return { count: 0 };
        state.battle = { ...state.battle, ...data, updatedAt: new Date() };
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        state.battle = { ...state.battle, ...data, updatedAt: new Date() };
        return state.battle;
      },
    },
    rewardGrant: {
      findUnique: async ({ where }) => state.grants.get(where.battleId) ?? null,
      create: async ({ data }) => {
        const created = { id: `grant-${state.grants.size + 1}`, createdAt: new Date(), ...data };
        state.grants.set(data.battleId, created);
        return created;
      },
    },
    characterMission: {
      findUnique: async ({ where }) =>
        state.missionRecord?.missionCode === where.characterId_missionCode.missionCode
          ? state.missionRecord
          : null,
      updateMany: async ({ where, data }) => {
        if (!state.missionRecord || state.missionRecord.id !== where.id) return { count: 0 };
        if (where.status && state.missionRecord.status !== where.status) return { count: 0 };
        Object.assign(state.missionRecord, data);
        return { count: 1 };
      },
    },
    characterItem: {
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
    },
  };

  return { state, prisma };
}

let state;
let prisma;
let service;

beforeEach(() => {
  ({ state, prisma } = createStore());
  service = new CombatService(prisma);
});

test('a lost battle flip replays the finished battle without crediting again', async () => {
  // A outra tentativa encerrou a batalha e pagou a recompensa: o personagem
  // já está com 90 de XP e 33 de ouro, e a concessão está registrada. A
  // virada condicional desta tentativa volta count 0 (isolamento rebaixado)
  // e o act devolve o resultado existente, sem novo crédito.
  ({ state, prisma } = createStore({
    flipCount: 0,
    gold: 33,
    experience: 90,
    finishedBattle: {
      id: 'battle-1',
      status: 'VICTORY',
      state: battleState({ enemyHp: 0 }),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    grant: {
      id: 'grant-1',
      battleId: 'battle-1',
      characterId: 'character-1',
      kind: 'TRAINING',
      missionCode: null,
      experience: 90,
      gold: 33,
      items: [],
      createdAt: new Date(),
    },
  }));
  service = new CombatService(prisma);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.status, 'VICTORY');
  assert.deepEqual(result.reward, { experience: 90, gold: 33, items: [] });
  assert.equal(result.character.gold, 33);
  assert.equal(result.character.experience, 90);
  assert.equal(state.character.gold, 33, 'nenhum segundo crédito');
  assert.equal(state.grants.size, 1);
});

test('a serialization failure retries the turn and pays the training reward once', async () => {
  ({ state, prisma } = createStore({ failTransactions: 1 }));
  service = new CombatService(prisma);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.status, 'VICTORY');
  assert.deepEqual(result.reward, { experience: 90, gold: 33, items: [] });
  assert.equal(result.character.gold, 33);
  assert.equal(result.character.experience, 90);
  assert.equal(state.grants.size, 1);
  assert.equal(state.grants.get('battle-1').kind, 'TRAINING');
  assert.equal(state.transactions, 2, 'a transação abortada foi refeita uma vez');
});

test('a mission victory grants the catalogue reward once, with its item', async () => {
  ({ state, prisma } = createStore({
    mission: { code: 'TRAIL_OF_ASHES', name: 'Rastro de Cinzas' },
    missionRecord: {
      id: 'm1',
      characterId: 'character-1',
      missionCode: 'TRAIL_OF_ASHES',
      status: 'ACTIVE',
    },
  }));
  service = new CombatService(prisma);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.status, 'VICTORY');
  assert.equal(result.reward.experience, 90);
  assert.equal(result.reward.gold, 40);
  assert.deepEqual(result.reward.items, [{ code: 'HERBAL_TONIC', name: 'Tônico de Ervas', quantity: 1 }]);
  assert.equal(result.character.gold, 40);
  assert.equal(result.character.experience, 90);
  assert.equal(state.missionRecord.status, 'COMPLETED');
  assert.equal(state.items.get('HERBAL_TONIC').quantity, 1);
  assert.equal(state.grants.size, 1);
  assert.equal(state.grants.get('battle-1').kind, 'MISSION');
  assert.ok(result.battle.state.logs.some((entry) => entry.text.includes('Rastro de Cinzas')));
});

test('a defeat frees the mission without paying', async () => {
  ({ state, prisma } = createStore({
    enemyHp: 112,
    playerHp: 5,
    mission: { code: 'TRAIL_OF_ASHES', name: 'Rastro de Cinzas' },
    missionRecord: {
      id: 'm1',
      characterId: 'character-1',
      missionCode: 'TRAIL_OF_ASHES',
      status: 'ACTIVE',
    },
  }));
  service = new CombatService(prisma);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.status, 'DEFEAT');
  assert.equal(result.reward, null);
  assert.equal(result.character.gold, 0);
  assert.equal(state.missionRecord.status, 'AVAILABLE');
  assert.equal(state.grants.size, 0);
});

test('acting with no active battle is a 404', async () => {
  state.battle.status = 'VICTORY';

  await assert.rejects(
    service.act('user-1', 'strike'),
    (error) => {
      assert.equal(error.getStatus?.(), 404);
      assert.match(error.message, /Não há confronto ativo/);
      return true;
    },
  );
});

test('M23: golpe crítico multiplica o dano e marca o log', async () => {
  // Sorteio controlado em 0: crítico garantido (agilidade 10 = 3%).
  // Golpe nível 1 = 34; crítico = floor(34 × 1,5) = 51.
  ({ state, prisma } = createStore({ enemyHp: 112 }));
  service = new CombatService(prisma, () => 0);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.state.enemy.hp, 112 - 51);
  const entry = result.battle.state.logs.find((log) => log.side === 'player');
  assert.equal(entry.critical, true);
  assert.match(entry.text, /51 de dano\. Golpe crítico!/);
});

test('M23: técnica crítica usa a fórmula nova e continua custando 25 de chakra', async () => {
  // Técnica nível 1 = 12 + 10×3 + 1×3 = 45; crítico = floor(45 × 1,5) = 67.
  ({ state, prisma } = createStore({ enemyHp: 112 }));
  service = new CombatService(prisma, () => 0);

  const result = await service.act('user-1', 'technique');

  assert.equal(result.battle.state.enemy.hp, 112 - 67);
  assert.equal(result.battle.state.player.chakra, 120 - 25);
  const entry = result.battle.state.logs.find((log) => log.side === 'player');
  assert.equal(entry.critical, true);
  assert.match(entry.text, /67 de dano\. Golpe crítico!/);
});

test('M23: sem crítico, dano e log ficam como antes', async () => {
  ({ state, prisma } = createStore({ enemyHp: 112 }));
  service = new CombatService(prisma, () => 0.99);

  const result = await service.act('user-1', 'strike');

  assert.equal(result.battle.state.enemy.hp, 112 - 34);
  const entry = result.battle.state.logs.find((log) => log.side === 'player');
  assert.equal(entry.critical, undefined);
  assert.equal(entry.text, 'Seu golpe certeiro causa 34 de dano.');
});
