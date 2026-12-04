const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  ACTIVE_COMBAT_CONFLICT_MESSAGE,
  CONCURRENT_ACTION_MESSAGE,
  isActiveCombatConflict,
  mapActiveCombatConflict,
} = require('../dist/combat/single-active-combat');

function prismaError(code) {
  const error = new Error(`erro do Prisma ${code}`);
  error.code = code;
  return error;
}

test('P2002 is the active-battle conflict, with a clear message and no internals', () => {
  assert.equal(isActiveCombatConflict(prismaError('P2002')), true);
  assert.throws(
    () => mapActiveCombatConflict(prismaError('P2002')),
    (error) => {
      assert.equal(error.getStatus?.(), 409);
      assert.equal(error.message, ACTIVE_COMBAT_CONFLICT_MESSAGE);
      assert.doesNotMatch(error.message, /P2002|CombatBattle|characterId/);
      return true;
    },
  );
});

test('P2034 is a concurrency conflict, with a retry message instead of a 500', () => {
  assert.equal(isActiveCombatConflict(prismaError('P2034')), true);
  assert.throws(
    () => mapActiveCombatConflict(prismaError('P2034')),
    (error) => {
      assert.equal(error.getStatus?.(), 409);
      assert.equal(error.message, CONCURRENT_ACTION_MESSAGE);
      assert.doesNotMatch(error.message, /P2034/);
      return true;
    },
  );
});

test('other errors pass through untouched', () => {
  assert.equal(isActiveCombatConflict(prismaError('P2003')), false);
  assert.equal(isActiveCombatConflict(new Error('banco indisponível')), false);
  assert.equal(isActiveCombatConflict(null), false);
  assert.equal(isActiveCombatConflict(undefined), false);
  assert.throws(() => mapActiveCombatConflict(new Error('banco indisponível')), /banco indisponível/);
});
