const assert = require('node:assert/strict');
const { test } = require('node:test');

const { buildBattleState, normalizeBattleState, presentBattle } = require('../dist/combat/battle-state');

function validState() {
  return buildBattleState({
    character: { level: 1, vitality: 10, intelligence: 10 },
    team: { power: 10, damageBonus: 1, techniqueBonus: 1, guardChakra: 2, damageReduction: 0.1, maxHp: 10, maxChakra: 5 },
    encounter: { code: 'VEIL_SCOUT', name: 'Batedor do Véu', level: 1, maxHp: 112, attack: 11 },
    intro: 'Um Batedor do Véu bloqueia a trilha da serra.',
    mission: { code: 'FIRST_STEPS', name: 'Primeiros passos' },
  });
}

test('um estado válido passa pela normalização sem mudar', () => {
  const state = validState();
  assert.deepEqual(normalizeBattleState(state), state);
});

test('logs ausente vira lista vazia em vez de quebrar o push', () => {
  const raw = validState();
  delete raw.logs;
  const state = normalizeBattleState(raw);
  assert.deepEqual(state.logs, []);
  state.logs.push({ turn: 1, text: 'teste', side: 'player' });
  assert.equal(state.logs.length, 1);
});

test('enemy.hp ausente ou NaN é reparado com o máximo', () => {
  const raw = validState();
  delete raw.enemy.hp;
  assert.equal(normalizeBattleState(raw).enemy.hp, raw.enemy.maxHp);

  const nan = validState();
  nan.enemy.hp = NaN;
  assert.equal(normalizeBattleState(nan).enemy.hp, nan.enemy.maxHp);
});

test('hp acima do máximo é limitado e turno inválido volta para 1', () => {
  const raw = validState();
  raw.player.hp = 99999;
  raw.turn = 'não-número';
  const state = normalizeBattleState(raw);
  assert.equal(state.player.hp, raw.player.maxHp);
  assert.equal(state.turn, 1);
});

test('team ausente ou malformado vira bônus zerado', () => {
  const raw = validState();
  delete raw.team;
  assert.deepEqual(normalizeBattleState(raw).team, {
    power: 0,
    damageBonus: 0,
    techniqueBonus: 0,
    guardChakra: 0,
    damageReduction: 0,
  });

  const broken = validState();
  broken.team = { power: 'muito', damageBonus: NaN };
  assert.deepEqual(normalizeBattleState(broken).team, {
    power: 0,
    damageBonus: 0,
    techniqueBonus: 0,
    guardChakra: 0,
    damageReduction: 0,
  });
});

test('entradas de log inválidas são descartadas e missão inválida some', () => {
  const raw = validState();
  raw.logs = [
    { turn: 1, text: 'válido', side: 'player' },
    { turn: 'x', text: 'turno inválido', side: 'player' },
    { turn: 1, text: 42, side: 'player' },
    { turn: 1, text: 'lado inválido', side: 'narrador' },
    'lixo',
  ];
  raw.mission = { code: 'FIRST_STEPS' };
  const state = normalizeBattleState(raw);
  assert.deepEqual(state.logs, [{ turn: 1, text: 'válido', side: 'player' }]);
  assert.equal(state.mission, undefined);
});

test('presentBattle devolve o estado já normalizado', () => {
  const battle = {
    id: 'battle-1',
    status: 'ACTIVE',
    state: { enemy: { code: 'VEIL_SCOUT' }, player: {}, turn: 'x' },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const presented = presentBattle(battle);
  assert.equal(presented.state.enemy.hp, presented.state.enemy.maxHp);
  assert.deepEqual(presented.state.logs, []);
  assert.equal(presented.state.turn, 1);
});
