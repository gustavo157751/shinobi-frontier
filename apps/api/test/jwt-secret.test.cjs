const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  JWT_ALGORITHM,
  MIN_JWT_SECRET_LENGTH,
  resolveJwtSecret,
} = require('../dist/auth/jwt-secret');

function configWith(secret) {
  return { get: () => secret };
}

test('JWT usa HS256 e exige segredo com ao menos 32 caracteres', () => {
  assert.equal(JWT_ALGORITHM, 'HS256');
  assert.equal(MIN_JWT_SECRET_LENGTH, 32);
});

test('resolveJwtSecret aceita segredo com 32 caracteres ou mais', () => {
  const secret = 'a'.repeat(32);
  assert.equal(resolveJwtSecret(configWith(secret)), secret);
  assert.equal(resolveJwtSecret(configWith(`  ${secret}  `)), secret);
  assert.equal(resolveJwtSecret(configWith('b'.repeat(48))), 'b'.repeat(48));
});

test('resolveJwtSecret rejeita segredo ausente, vazio ou curto', () => {
  for (const secret of [undefined, null, '', '   ', 'a'.repeat(31)]) {
    assert.throws(
      () => resolveJwtSecret(configWith(secret)),
      /JWT_SECRET ausente ou com menos de 32 caracteres/,
    );
  }
});
