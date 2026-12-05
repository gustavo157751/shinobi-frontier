const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');
const bcrypt = require('bcrypt');
const { AccountStatus } = require('@prisma/client');

bcrypt.hash = async () => 'bcrypt-hash';
bcrypt.compare = async () => true;

const { AuthService } = require('../dist/auth/auth.service');

const date = new Date('2026-01-01T00:00:00.000Z');
const character = { id: 'character-1', name: 'Aoi', level: 1 };
const account = {
  id: 'user-1',
  email: 'aoi@example.com',
  passwordHash: 'bcrypt-hash',
  tokenVersion: 0,
  status: AccountStatus.ACTIVE,
  emailVerifiedAt: null,
  lastLoginAt: null,
  deletedAt: null,
  createdAt: date,
  characters: [character],
};

let tx;
let prisma;
let jwt;
let signedPayload;
let verification;
let verificationRequests;
let revocation;
let revoked;
let passwordReset;
let service;

beforeEach(() => {
  tx = {
    user: {
      create: async () => account,
      update: async () => ({
        id: account.id,
        status: account.status,
        emailVerifiedAt: date,
        lastLoginAt: date,
        createdAt: date,
      }),
    },
    accountAuditEvent: { create: async () => ({}) },
  };
  prisma = {
    user: { findUnique: async () => null },
    character: { findUnique: async () => null },
    accountAuditEvent: { create: async () => ({}) },
    $transaction: async (callback) => callback(tx),
  };
  signedPayload = null;
  jwt = {
    sign: (payload) => {
      signedPayload = payload;
      return `signed-${payload.sub}`;
    },
    decode: () => null,
  };
  verificationRequests = [];
  verification = {
    requestVerification: async (userId, email) => {
      verificationRequests.push({ userId, email });
    },
  };
  revoked = [];
  revocation = {
    revoke: async (jti, ttlMs) => {
      revoked.push({ jti, ttlMs });
    },
    isRevoked: async (jti) => revoked.some((entry) => entry.jti === jti),
  };
  passwordReset = {
    requestReset: async () => {},
    resetPassword: async () => ({ userId: 'user-1' }),
  };
  service = new AuthService(prisma, jwt, verification, revocation, passwordReset);
});

test('register normalizes email, stores a hash, audits creation and returns no session', async () => {
  let createdData;
  let auditData;
  prisma.user.findUnique = async ({ where }) => {
    assert.equal(where.email, 'aoi@example.com');
    return null;
  };
  tx.user.create = async ({ data }) => {
    createdData = data;
    return account;
  };
  tx.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };

  const result = await service.register({
    email: '  AOI@Example.com ', password: 'correct-horse-battery',
    characterName: 'Aoi', path: 'WIND_DANCER',
  });

  assert.equal(createdData.email, 'aoi@example.com');
  assert.equal(createdData.passwordHash, 'bcrypt-hash');
  assert.equal(auditData.event, 'REGISTERED');
  assert.deepEqual(result.user, {
    id: 'user-1', status: AccountStatus.ACTIVE, emailVerifiedAt: null,
    lastLoginAt: null, createdAt: date,
  });
  assert.equal(result.character, character);
  // Sem sessão até a confirmação do e-mail: nada de token para entrar.
  assert.equal(result.accessToken, undefined);
  assert.equal(result.emailVerified, false);
  assert.equal(result.verificationEmailSent, true);
  assert.deepEqual(verificationRequests, [{ userId: 'user-1', email: 'aoi@example.com' }]);
  assert.equal(JSON.stringify(result).includes('passwordHash'), false);
  assert.equal(JSON.stringify(result).includes('aoi@example.com'), false);
});

test('rejects a duplicate normalized email before creating an account', async () => {
  prisma.user.findUnique = async () => account;
  let transactions = 0;
  prisma.$transaction = async (callback) => { transactions += 1; return callback(tx); };

  await assert.rejects(
    service.register({
      email: ' AOI@example.COM ', password: 'correct-horse-battery',
      characterName: 'Aoi2', path: 'WIND_DANCER',
    }),
    (error) => error.getStatus() === 409,
  );
  assert.equal(transactions, 0);
});

test('login normalizes email, updates last login, audits success, and omits private data', async () => {
  let updated;
  let auditData;
  prisma.user.findUnique = async ({ where }) => {
    assert.equal(where.email, 'aoi@example.com');
    return { ...account, emailVerifiedAt: date };
  };
  tx.user.update = async (query) => {
    updated = query;
    return {
      id: account.id, status: account.status, emailVerifiedAt: date,
      lastLoginAt: query.data.lastLoginAt, createdAt: date,
    };
  };
  tx.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };

  const result = await service.login({ email: ' AOI@EXAMPLE.COM ', password: 'correct-horse-battery' });

  assert.equal(updated.where.id, 'user-1');
  assert.ok(updated.data.lastLoginAt instanceof Date);
  assert.equal(auditData.event, 'LOGIN_SUCCEEDED');
  assert.equal(JSON.stringify(result).includes('passwordHash'), false);
  assert.equal(JSON.stringify(result).includes('aoi@example.com'), false);
});

test('login assina o token com jti e com a versão atual do token', async () => {
  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date, tokenVersion: 2 });

  const result = await service.login({ email: 'aoi@example.com', password: 'correct-horse-battery' });

  assert.equal(signedPayload.sub, 'user-1');
  assert.match(signedPayload.jti, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(signedPayload.tv, 2);
  assert.equal(result.accessToken, 'signed-user-1');
});

test('denies login with correct password when the email is not verified', async () => {
  prisma.user.findUnique = async () => account;
  let transactions = 0;
  prisma.$transaction = async (callback) => { transactions += 1; return callback(tx); };

  await assert.rejects(
    service.login({ email: 'aoi@example.com', password: 'correct-horse-battery' }),
    (error) => error.getStatus() === 403,
  );
  assert.equal(transactions, 0);
});

test('denies current() when the email is not verified', async () => {
  prisma.user.findUnique = async () => account;

  await assert.rejects(
    service.current('user-1'),
    (error) => error.getStatus() === 401,
  );
});

test('denies login for suspended accounts', async () => {
  prisma.user.findUnique = async () => ({ ...account, status: AccountStatus.SUSPENDED });

  await assert.rejects(
    service.login({ email: 'aoi@example.com', password: 'correct-horse-battery' }),
    (error) => error.getStatus() === 401,
  );
});

test('logout revoga o jti até a expiração do token e audita LOGOUT', async () => {
  let auditData;
  prisma.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };
  const expSeconds = Math.floor(Date.now() / 1000) + 3600;

  await service.logout('user-1', 'jti-1', expSeconds);

  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].jti, 'jti-1');
  assert.ok(revoked[0].ttlMs > 0 && revoked[0].ttlMs <= 3600_000);
  // M10: o evento carrega IP/UA quando há — sem eles, os campos ficam ausentes.
  assert.equal(auditData.userId, 'user-1');
  assert.equal(auditData.event, 'LOGOUT');
  assert.equal(auditData.ipAddress, undefined);
  assert.equal(auditData.userAgent, undefined);
  assert.equal(auditData.detail, undefined);
});

test('logout sem jti só audita, sem revogar nada', async () => {
  await service.logout('user-1');
  assert.equal(revoked.length, 0);
});

test('changePassword recusa senha atual incorreta sem tocar no banco', async () => {
  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date });
  let transactions = 0;
  prisma.$transaction = async (callback) => { transactions += 1; return callback(tx); };
  const originalCompare = bcrypt.compare;
  bcrypt.compare = async () => false;
  try {
    await assert.rejects(
      service.changePassword('user-1', { currentPassword: 'senha-errada-123', newPassword: 'nova-senha-12345' }),
      (error) => error.getStatus() === 401,
    );
  } finally {
    bcrypt.compare = originalCompare;
  }
  assert.equal(transactions, 0);
  assert.equal(revoked.length, 0);
});

test('changePassword troca a senha, invalida sessões e revoga o token atual', async () => {
  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date, tokenVersion: 0 });
  let updated;
  let auditData;
  tx.user.update = async (query) => { updated = query; return { ...account }; };
  tx.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };
  const originalCompare = bcrypt.compare;
  bcrypt.compare = async (plain) => plain === 'correct-horse-battery';
  try {
    const result = await service.changePassword(
      'user-1',
      { currentPassword: 'correct-horse-battery', newPassword: 'nova-senha-12345' },
      'jti-atual',
      Math.floor(Date.now() / 1000) + 3600,
    );
    assert.deepEqual(result, { ok: true });
  } finally {
    bcrypt.compare = originalCompare;
  }
  assert.equal(updated.where.id, 'user-1');
  assert.equal(updated.data.passwordHash, 'bcrypt-hash');
  assert.deepEqual(updated.data.tokenVersion, { increment: 1 });
  assert.equal(auditData.userId, 'user-1');
  assert.equal(auditData.event, 'PASSWORD_CHANGED');
  assert.equal(auditData.ipAddress, undefined);
  assert.equal(auditData.userAgent, undefined);
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].jti, 'jti-atual');
});

test('validateSession rejeita jti revogado e versão de token antiga', async () => {
  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date, tokenVersion: 1 });

  assert.equal(await service.validateSession('user-1', 'jti-1', 1), true);
  assert.equal(await service.validateSession('user-1', 'jti-1', 0), false);
  revoked.push({ jti: 'jti-1', ttlMs: 60_000 });
  assert.equal(await service.validateSession('user-1', 'jti-1', 1), false);

  prisma.user.findUnique = async () => null;
  assert.equal(await service.validateSession('user-1', undefined, 0), false);
});

test('validateSession rejeita conta suspensa, excluída ou com e-mail não verificado', async () => {
  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date, tokenVersion: 1, status: AccountStatus.SUSPENDED });
  assert.equal(await service.validateSession('user-1', 'jti-1', 1), false);

  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date, tokenVersion: 1, deletedAt: date });
  assert.equal(await service.validateSession('user-1', 'jti-1', 1), false);

  prisma.user.findUnique = async () => ({ ...account, tokenVersion: 1 });
  assert.equal(await service.validateSession('user-1', 'jti-1', 1), false);
});

test('decodeSession extrai sub, jti e exp sem verificar a assinatura', async () => {
  jwt.decode = (token) => (token === 'token-valido' ? { sub: 'user-1', jti: 'jti-9', exp: 123 } : null);

  assert.deepEqual(service.decodeSession('token-valido'), { sub: 'user-1', jti: 'jti-9', tv: undefined, exp: 123 });
  assert.equal(service.decodeSession('token-invalido'), null);
});

test('M7: registro duplicado (e-mail ou nome) usa sempre a mesma mensagem 409', async () => {
  const generic = 'E-mail ou nome de personagem já cadastrado.';
  // E-mail duplicado.
  prisma.user.findUnique = async () => account;
  await assert.rejects(
    service.register({ email: 'aoi@example.com', password: 'correct-horse-battery1', characterName: 'Outro', path: 'WIND_DANCER' }),
    (error) => error.getStatus() === 409 && error.message === generic,
  );
  // Nome duplicado, com o e-mail livre — a mesma mensagem, sem revelar qual dos dois existe.
  prisma.user.findUnique = async () => null;
  prisma.character.findUnique = async () => character;
  await assert.rejects(
    service.register({ email: 'novo@example.com', password: 'correct-horse-battery1', characterName: 'Aoi', path: 'WIND_DANCER' }),
    (error) => error.getStatus() === 409 && error.message === generic,
  );
});

test('M8/M10: login de e-mail inexistente nega com 401 e audita LOGIN_FAILED sem userId, com o e-mail no detail', async () => {
  let auditData;
  prisma.user.findUnique = async () => null;
  prisma.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };

  await assert.rejects(
    service.login(
      { email: 'ninguem@example.com', password: 'qualquer-senha-123' },
      '',
      { ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' },
    ),
    (error) => error.getStatus() === 401,
  );

  assert.equal(auditData.event, 'LOGIN_FAILED');
  assert.equal(auditData.userId, null);
  assert.equal(auditData.detail, 'ninguem@example.com');
  assert.equal(auditData.ipAddress, '203.0.113.7');
  assert.equal(auditData.userAgent, 'TestAgent/1.0');
});

test('M10: auditoria de registro, login e logout registra IP e user-agent', async () => {
  const audit = { ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' };
  let auditData;

  prisma.user.findUnique = async () => null;
  prisma.character.findUnique = async () => null;
  tx.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };
  await service.register(
    { email: 'novo@example.com', password: 'correct-horse-battery1', characterName: 'Novo', path: 'WIND_DANCER' },
    audit,
  );
  assert.equal(auditData.event, 'REGISTERED');
  assert.equal(auditData.ipAddress, '203.0.113.7');
  assert.equal(auditData.userAgent, 'TestAgent/1.0');

  prisma.user.findUnique = async () => ({ ...account, emailVerifiedAt: date });
  tx.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };
  await service.login({ email: 'aoi@example.com', password: 'correct-horse-battery' }, '', audit);
  assert.equal(auditData.event, 'LOGIN_SUCCEEDED');
  assert.equal(auditData.ipAddress, '203.0.113.7');
  assert.equal(auditData.userAgent, 'TestAgent/1.0');

  prisma.accountAuditEvent.create = async ({ data }) => { auditData = data; return {}; };
  await service.logout('user-1', 'jti-1', Math.floor(Date.now() / 1000) + 3600, audit);
  assert.equal(auditData.event, 'LOGOUT');
  assert.equal(auditData.ipAddress, '203.0.113.7');
  assert.equal(auditData.userAgent, 'TestAgent/1.0');
});
