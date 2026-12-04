const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');
const { createHash } = require('node:crypto');
const { AccountStatus } = require('@prisma/client');

const {
  EmailVerificationService,
  RESEND_COOLDOWN_MS,
  VERIFICATION_TOKEN_TTL_MS,
  hashVerificationToken,
} = require('../dist/auth/email-verification.service');

const now = Date.now();
const user = {
  id: 'user-1',
  email: 'aoi@example.com',
  status: AccountStatus.ACTIVE,
  emailVerifiedAt: null,
  deletedAt: null,
};

let store;
let prisma;
let mailer;
let sent;
let service;

function createFakePrisma() {
  const tx = {
    emailVerificationToken: {
      deleteMany: async ({ where }) => {
        const before = store.tokens.length;
        store.tokens = store.tokens.filter(
          (token) => !(token.userId === where.userId && (where.usedAt === null ? token.usedAt === null : true)),
        );
        return { count: before - store.tokens.length };
      },
      create: async ({ data }) => {
        const record = { id: `token-${store.tokens.length + 1}`, usedAt: null, createdAt: new Date(), ...data };
        store.tokens.push(record);
        return record;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const token of store.tokens) {
          if (token.id === where.id && (where.usedAt === null ? token.usedAt === null : true)) {
            Object.assign(token, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    user: {
      update: async ({ where, data }) => {
        Object.assign(store.users[where.id], data);
        return store.users[where.id];
      },
    },
    accountAuditEvent: {
      create: async ({ data }) => {
        store.audit.push(data);
        return data;
      },
    },
  };
  return {
    $transaction: async (callback) => callback(tx),
    emailVerificationToken: {
      findUnique: async ({ where }) => {
        const record = store.tokens.find((token) => token.tokenHash === where.tokenHash);
        if (!record) return null;
        return { ...record, user: store.users[record.userId] ?? null };
      },
    },
    user: {
      findUnique: async ({ where }) => store.usersByEmail[where.email] ?? null,
    },
  };
}

beforeEach(() => {
  store = {
    tokens: [],
    audit: [],
    users: { 'user-1': { ...user } },
    usersByEmail: { 'aoi@example.com': null },
  };
  store.usersByEmail['aoi@example.com'] = store.users['user-1'];
  sent = [];
  mailer = {
    sendVerificationEmail: async (email) => {
      sent.push(email);
    },
  };
  prisma = createFakePrisma();
  service = new EmailVerificationService(prisma, mailer);
});

test('issueToken grava só o hash, com validade de 24h, e nunca o token em claro', async () => {
  const issued = await service.issueToken('user-1', now);

  assert.match(issued.token, /^[0-9a-f]{64}$/);
  assert.equal(issued.expiresAt.getTime(), now + VERIFICATION_TOKEN_TTL_MS);
  assert.equal(store.tokens.length, 1);
  assert.equal(store.tokens[0].tokenHash, createHash('sha256').update(issued.token).digest('hex'));
  assert.equal(JSON.stringify(store.tokens).includes(issued.token), false);
});

test('issueToken invalida tokens pendentes anteriores', async () => {
  await service.issueToken('user-1', now);
  await service.issueToken('user-1', now + 1000);

  assert.equal(store.tokens.length, 1);
});

test('verifyToken confirma uma única vez, marca uso e audita EMAIL_VERIFIED', async () => {
  const issued = await service.issueToken('user-1', now);

  const result = await service.verifyToken(issued.token);

  assert.deepEqual(result, { userId: 'user-1' });
  assert.ok(store.tokens[0].usedAt instanceof Date);
  assert.ok(store.users['user-1'].emailVerifiedAt instanceof Date);
  assert.deepEqual(store.audit, [{ userId: 'user-1', event: 'EMAIL_VERIFIED' }]);

  await assert.rejects(service.verifyToken(issued.token), (error) => error.getStatus() === 401);
});

test('verifyToken rejeita token desconhecido, expirado e de conta suspensa', async () => {
  await assert.rejects(service.verifyToken('0'.repeat(64)), (error) => error.getStatus() === 401);

  const issued = await service.issueToken('user-1', now);
  const record = store.tokens[0];
  record.expiresAt = new Date(now - 1000);
  await assert.rejects(service.verifyToken(issued.token), (error) => error.getStatus() === 401);

  const fresh = await service.issueToken('user-1', now);
  store.users['user-1'].status = AccountStatus.SUSPENDED;
  await assert.rejects(service.verifyToken(fresh.token), (error) => error.getStatus() === 401);
  assert.equal(store.users['user-1'].emailVerifiedAt, null);
});

test('requestVerification envia o link e falha no envio não derruba o registro', async () => {
  await service.requestVerification('user-1', 'aoi@example.com');

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'aoi@example.com');
  assert.match(sent[0].verifyUrl, /\/verify-email\?token=[0-9a-f]{64}$/);

  mailer.sendVerificationEmail = async () => {
    throw new Error('SMTP fora do ar');
  };
  await service.requestVerification('user-1', 'aoi@example.com');
  assert.equal(sent.length, 1);
});

test('resendVerification é silencioso para e-mail inexistente ou já verificado', async () => {
  await service.resendVerification('ninguem@example.com', now);
  assert.equal(sent.length, 0);

  store.users['user-1'].emailVerifiedAt = new Date();
  await service.resendVerification('aoi@example.com', now);
  assert.equal(sent.length, 0);
});

test('resendVerification respeita o intervalo mínimo entre reenvios', async () => {
  await service.resendVerification('aoi@example.com', now);
  assert.equal(sent.length, 1);

  await service.resendVerification('aoi@example.com', now + 1000);
  assert.equal(sent.length, 1);

  await service.resendVerification('aoi@example.com', now + RESEND_COOLDOWN_MS);
  assert.equal(sent.length, 2);
});

test('hashVerificationToken é SHA-256 estável do token', () => {
  assert.equal(
    hashVerificationToken('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});
