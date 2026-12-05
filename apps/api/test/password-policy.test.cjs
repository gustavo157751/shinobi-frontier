require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validate } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto } = require('../dist/auth/dto');

/**
 * Política de senha (issue #30, M9): a senha nova precisa ter ao menos 10
 * caracteres, com ao menos uma letra e um número, e no máximo 72 BYTES —
 * o bcrypt trunca em 72 bytes e o `@Length` conta caracteres, então sem o
 * validador de bytes 40 emojis passariam. O login e a senha atual da troca
 * mantêm só o comprimento: contas antigas podem ter senhas sem número.
 */
function validRegister(overrides = {}) {
  return plainToInstance(RegisterDto, {
    email: 'aoi@example.com',
    password: 'senha-forte1',
    characterName: 'Aoi',
    path: 'WIND_DANCER',
    ...overrides,
  });
}

test('senha nova válida (letra+número, 10–72 caracteres) passa', async () => {
  assert.deepEqual(await validate(validRegister()), []);
});

test('senha nova sem número é recusada', async () => {
  const errors = await validate(validRegister({ password: 'senha-forte' }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].property, 'password');
  assert.ok(errors[0].constraints.matches);
});

test('senha nova sem letra é recusada', async () => {
  const errors = await validate(validRegister({ password: '1234567890' }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].property, 'password');
  assert.ok(errors[0].constraints.matches);
});

test('senha nova com menos de 10 caracteres é recusada', async () => {
  const errors = await validate(validRegister({ password: 'abc123' }));
  assert.ok(errors.some((error) => error.property === 'password'));
});

test('senha de 72 bytes exatos passa; 74 bytes com poucos caracteres não', async () => {
  // 35×'é' (70 bytes) + 'a1' = 72 bytes e 37 caracteres: dentro dos dois tetos.
  assert.deepEqual(await validate(validRegister({ password: 'é'.repeat(35) + 'a1' })), []);
  // 36×'é' (72 bytes) + 'a1' = 74 bytes e 38 caracteres: o @Length passa,
  // só o validador de bytes barra — é ele que impede o truncamento do bcrypt.
  const errors = await validate(validRegister({ password: 'é'.repeat(36) + 'a1' }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].property, 'password');
  assert.ok(errors[0].constraints.isPasswordByteLength);
});

test('40 emojis passam no comprimento em caracteres, mas estouram 72 bytes', async () => {
  // 1 letra + 40 emojis + 1 dígito = 42 caracteres (dentro do @Length),
  // mas 162 bytes. Sem o validador de bytes, o bcrypt truncaria em silêncio.
  const errors = await validate(validRegister({ password: `a${'🥷'.repeat(40)}1` }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].property, 'password');
  assert.ok(errors[0].constraints.isPasswordByteLength);
});

test('troca e redefinição exigem a mesma regra na senha nova', async () => {
  const change = await validate(plainToInstance(ChangePasswordDto, {
    currentPassword: 'senha-antiga', newPassword: 'sem-numero',
  }));
  assert.ok(change.some((error) => error.property === 'newPassword'));

  const reset = await validate(plainToInstance(ResetPasswordDto, {
    token: 'a'.repeat(64), newPassword: 'nova-senha-123',
  }));
  assert.deepEqual(reset, []);
});

test('login aceita senha antiga sem número (só o comprimento vale)', async () => {
  const dto = plainToInstance(LoginDto, { email: 'aoi@example.com', password: 'correct-horse-battery' });
  assert.deepEqual(await validate(dto), []);
});
