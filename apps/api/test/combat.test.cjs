const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  ACTIVE_COMBAT_CONFLICT_MESSAGE,
  CONCURRENT_ACTION_MESSAGE,
  isActiveCombatConflict,
  mapActiveCombatConflict,
} = require('../dist/combat/single-active-combat');

const {
  ConcurrentWriteError,
  isSerializationFailure,
  withSerializableRetry,
} = require('../dist/combat/serializable-retry');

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

test('40001 (SQLSTATE cru de serialização) também é conflito de concorrência, nunca 500', () => {
  assert.equal(isActiveCombatConflict(prismaError('40001')), true);
  assert.throws(
    () => mapActiveCombatConflict(prismaError('40001')),
    (error) => {
      assert.equal(error.getStatus?.(), 409);
      assert.equal(error.message, CONCURRENT_ACTION_MESSAGE);
      assert.doesNotMatch(error.message, /40001/);
      return true;
    },
  );
});

test('40P01 (deadlock) e escrita concorrente também são conflito de concorrência, nunca 500', () => {
  for (const error of [prismaError('40P01'), new ConcurrentWriteError()]) {
    assert.equal(isActiveCombatConflict(error), true);
    assert.throws(
      () => mapActiveCombatConflict(error),
      (mapped) => {
        assert.equal(mapped.getStatus?.(), 409);
        assert.equal(mapped.message, CONCURRENT_ACTION_MESSAGE);
        assert.doesNotMatch(mapped.message, /40P01|SF_CONCURRENT_WRITE/);
        return true;
      },
    );
  }
});

test('other errors pass through untouched', () => {
  assert.equal(isActiveCombatConflict(prismaError('P2003')), false);
  assert.equal(isActiveCombatConflict(new Error('banco indisponível')), false);
  assert.equal(isActiveCombatConflict(null), false);
  assert.equal(isActiveCombatConflict(undefined), false);
  assert.throws(() => mapActiveCombatConflict(new Error('banco indisponível')), /banco indisponível/);
});

test('P2034, 40001, 40P01 e escrita concorrente são falhas de serialização; outros erros não', () => {
  assert.equal(isSerializationFailure(prismaError('P2034')), true);
  assert.equal(isSerializationFailure(prismaError('40001')), true);
  assert.equal(isSerializationFailure(prismaError('40P01')), true);
  assert.equal(isSerializationFailure(new ConcurrentWriteError()), true);
  assert.equal(isSerializationFailure(prismaError('P2002')), false);
  assert.equal(isSerializationFailure(new Error('banco indisponível')), false);
  assert.equal(isSerializationFailure(null), false);
  assert.equal(isSerializationFailure(undefined), false);
});

test('a serialization failure is retried and the next attempt wins', async () => {
  let calls = 0;
  const result = await withSerializableRetry(async () => {
    calls += 1;
    if (calls === 1) throw prismaError('P2034');
    return 'vitória';
  });
  assert.equal(result, 'vitória');
  assert.equal(calls, 2);
});

test('a persistent serialization failure becomes a 409, not a 500', async () => {
  let calls = 0;
  await assert.rejects(
    withSerializableRetry(async () => {
      calls += 1;
      throw prismaError('P2034');
    }),
    (error) => {
      assert.equal(error.getStatus?.(), 409);
      assert.equal(error.message, CONCURRENT_ACTION_MESSAGE);
      assert.doesNotMatch(error.message, /P2034/);
      return true;
    },
  );
  assert.equal(calls, 3, 'uma tentativa mais dois retries');
});

test('a non-serialization error is not retried', async () => {
  let calls = 0;
  await assert.rejects(
    withSerializableRetry(async () => {
      calls += 1;
      throw new Error('banco indisponível');
    }),
    /banco indisponível/,
  );
  assert.equal(calls, 1);
});

