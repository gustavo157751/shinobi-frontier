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
 * Prisma mínimo em memória para o `forfeit`: cobre a virada condicional
 * ACTIVE→DEFEAT, a liberação da missão e o replay da batalha já encerrada.
 */
function createStore({ flipCount = 1, finishedBattle = null, missionRecord = null, state: battleStateOverride } = {}) {
  const state = {
    character: {
      id: 'character-1',
      userId: 'user-1',
      level: 1,
      experience: 0,
      strength: 10,
      vitality: 10,
      agility: 10,
      intelligence: 10,
      energy: 90,
      energyUpdatedAt: new Date(),
      gold: 0,
    },
    battle: {
      id: 'battle-1',
      characterId: 'character-1',
      status: 'ACTIVE',
      state: battleStateOverride ?? battleState(),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    finishedBattle,
    grants: new Map(),
    missionRecord,
  };

  const prisma = {
    $transaction: async (callback) => callback(prisma),
    character: {
      findFirst: async () => ({ ...state.character }),
      findUnique: async () => ({ ...state.character }),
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
        // Virada perdida (flipCount 0, como no combat-act.test.cjs): um
        // act/forfeit concorrente já encerrou a batalha e o isolamento
        // rebaixado devolve count 0 sem tocar na linha.
        if (flipCount === 0) return { count: 0 };
        state.battle = { ...state.battle, ...data, updatedAt: new Date() };
        return { count: 1 };
      },
    },
    rewardGrant: {
      findUnique: async ({ where }) => state.grants.get(where.battleId) ?? null,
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

test('forfeit encerra um treino como DEFEAT, sem recompensa', async () => {
  const result = await service.forfeit('user-1');

  assert.equal(result.battle.status, 'DEFEAT');
  assert.equal(result.reward, null);
  assert.equal(state.battle.status, 'DEFEAT');
  assert.ok(result.battle.state.logs.some((log) => /abandona o confronto/.test(log.text)));
});

test('forfeit de missão devolve a missão ao quadro para nova tentativa', async () => {
  ({ state, prisma } = createStore({
    battleStateOverride: battleState({ mission: { code: 'FIRST_STEPS', name: 'Primeiros passos' } }),
    missionRecord: { id: 'mission-1', missionCode: 'FIRST_STEPS', status: 'ACTIVE', progress: 1 },
  }));
  service = new CombatService(prisma);

  const result = await service.forfeit('user-1');

  assert.equal(result.battle.status, 'DEFEAT');
  assert.equal(state.missionRecord.status, 'AVAILABLE');
  assert.equal(state.missionRecord.progress, 0);
});

test('forfeit sem confronto ativo responde 404', async () => {
  state.battle.status = 'DEFEAT';

  await assert.rejects(service.forfeit('user-1'), (error) => {
    assert.equal(error.getStatus?.(), 404);
    return true;
  });
});

test('forfeit após encerramento concorrente devolve a batalha final sem tocar na missão', async () => {
  ({ state, prisma } = createStore({
    // A virada desta tentativa perde: o act concorrente já encerrou a
    // batalha como VICTORY. A batalha segue ACTIVE no snapshot — marcar
    // VICTORY aqui faria o findFirst não encontrá-la e o forfeit cairia
    // em 404 em vez de devolver o resultado existente.
    flipCount: 0,
    battleStateOverride: battleState({ enemyHp: 0, mission: { code: 'FIRST_STEPS', name: 'Primeiros passos' } }),
    finishedBattle: {
      id: 'battle-1',
      status: 'VICTORY',
      state: battleState({ enemyHp: 0, mission: { code: 'FIRST_STEPS', name: 'Primeiros passos' } }),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    missionRecord: { id: 'mission-1', missionCode: 'FIRST_STEPS', status: 'ACTIVE', progress: 1 },
  }));
  service = new CombatService(prisma);

  const result = await service.forfeit('user-1');

  assert.equal(result.battle.status, 'VICTORY');
  assert.equal(state.missionRecord.status, 'ACTIVE', 'missão não é liberada duas vezes');
});

test('forfeit repara estado malformado em vez de travar', async () => {
  ({ state, prisma } = createStore({
    battleStateOverride: { enemy: { code: 'VEIL_SCOUT' }, player: {}, turn: 'x' },
  }));
  service = new CombatService(prisma);

  const result = await service.forfeit('user-1');

  assert.equal(result.battle.status, 'DEFEAT');
  assert.deepEqual(result.battle.state.logs, [
    { turn: 1, text: 'Você abandona o confronto e recua para se recuperar.', side: 'system' },
  ]);
});
