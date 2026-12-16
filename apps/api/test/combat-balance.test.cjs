const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  applyCritical,
  criticalChance,
  CRITICAL_CHANCE_CAP,
  STRIKE_CHAKRA_RECOVERY,
  strikeDamage,
  TECHNIQUE_CHAKRA_COST,
  techniqueDamage,
} = require('../dist/combat/balance');

/**
 * Atributos de um personagem de base 10 seguindo a progressão real
 * (progression.ts: força +2, agilidade +1, inteligência +1 por nível),
 * sem bônus de formação ou talentos.
 */
function statsAtLevel(level) {
  return {
    level,
    strength: 10 + 2 * (level - 1),
    agility: 10 + (level - 1),
    intelligence: 10 + (level - 1),
  };
}

test('M23: técnica causa mais dano que o golpe em todos os níveis 1..50', () => {
  // Contrato do M23: antes a técnica crescia +5/nível contra +6/nível do
  // golpe e era ultrapassada por volta do nível 13, custando chakra. Este
  // teste trava a relação para o cruzamento nunca voltar em silêncio.
  for (let level = 1; level <= 50; level += 1) {
    const stats = statsAtLevel(level);
    const strike = strikeDamage(stats);
    const technique = techniqueDamage(stats);
    assert.ok(technique > strike, `nível ${level}: técnica ${technique} deveria superar o golpe ${strike}`);
    assert.equal(technique - strike, 11, `nível ${level}: diferença fixa de 11`);
  }
});

test('M23: números da simulação nos níveis 1, 13 e 30', () => {
  const expected = new Map([
    [1, { strike: 34, technique: 45 }],
    [13, { strike: 106, technique: 117 }],
    [30, { strike: 208, technique: 219 }],
  ]);
  for (const [level, numbers] of expected) {
    const stats = statsAtLevel(level);
    assert.equal(strikeDamage(stats), numbers.strike, `golpe no nível ${level}`);
    assert.equal(techniqueDamage(stats), numbers.technique, `técnica no nível ${level}`);
  }
});

test('M23: bônus de formação/talentos somam antes do crítico', () => {
  const stats = statsAtLevel(1);
  assert.equal(strikeDamage({ ...stats, damageBonus: 7 }), 41);
  assert.equal(techniqueDamage({ ...stats, techniqueBonus: 7 }), 52);
});

test('M23: custo da técnica e recuperação do golpe não mudaram', () => {
  // Pacote simples: o spam de técnica enquanto houver chakra foi aceito
  // por enquanto; o freio de chakra fica para um rebalanceamento futuro.
  assert.equal(TECHNIQUE_CHAKRA_COST, 25);
  assert.equal(STRIKE_CHAKRA_RECOVERY, 5);
});

test('M23: chance de crítico é agilidade × 0,3%', () => {
  assert.ok(Math.abs(criticalChance(10) - 0.03) < 1e-9, 'nível 1: 3%');
  assert.ok(Math.abs(criticalChance(statsAtLevel(20).agility) - 0.087) < 1e-9, 'nível 20: 8,7%');
  assert.ok(Math.abs(criticalChance(statsAtLevel(50).agility) - 0.177) < 1e-9, 'nível 50: 17,7%');
});

test('M23: chance de crítico tem teto de 20% e nunca é negativa', () => {
  assert.equal(criticalChance(67), CRITICAL_CHANCE_CAP);
  assert.equal(criticalChance(1000), CRITICAL_CHANCE_CAP);
  assert.equal(criticalChance(0), 0);
  assert.equal(criticalChance(-5), 0);
  assert.equal(criticalChance(NaN), 0);
});

test('M23: crítico multiplica o dano por 1,5 com arredondamento para baixo', () => {
  assert.deepEqual(applyCritical(34, 10, 0), { damage: 51, critical: true });
  assert.deepEqual(applyCritical(45, 10, 0), { damage: 67, critical: true }, 'floor(45 × 1,5) = 67');
  assert.deepEqual(applyCritical(117, 22, 0.01), { damage: 175, critical: true }, 'floor(117 × 1,5) = 175');
});

test('M23: sorteio fora da chance não critica, e a borda é exclusiva', () => {
  assert.deepEqual(applyCritical(45, 10, 0.99), { damage: 45, critical: false });
  assert.deepEqual(
    applyCritical(45, 10, criticalChance(10)),
    { damage: 45, critical: false },
    'roll igual à chance não critica',
  );
  assert.deepEqual(applyCritical(45, 0, 0), { damage: 45, critical: false }, 'sem agilidade, sem crítico');
});
