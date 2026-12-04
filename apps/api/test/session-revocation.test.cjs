const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');
const { createHash } = require('node:crypto');
const { AccountStatus } = require('@prisma/client');

const {
  SessionRevocationService,
  REVOKED_TOKEN_KEY_PREFIX,
} = require('../dist/auth/session-revocation.service');
const {
  PasswordResetService,
  PASSWORD_RESET_TOKEN_TTL_MS,
  hashPasswordResetToken,
} = require('../dist/auth/password-reset.service');

const now = Date.now();

// ---------------------------------------------------------------------------
// Redis falso: Map com expiração, no formato mínimo usado pelo serviço.
// ---------------------------------------------------------------------------
function createFakeRedisClient() {
  const store = new Map();
  return {
    store,
    // Avança o relógio do Redis falso junto com o `now` injetado no serviço:
    // sem isso, o TTL do Redis usaria o relógio real e o jti nunca
    // expiraria dentro do teste, mesmo com o `now` avançado.
    advance(ms) {
      for (const entry of store.values()) entry.expiresAt -= ms;
    },
    async set(key, value, mode, ttlMs) {
      assert.equal(mode, 'PX');
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return 'OK';
    },
    async exists(key) {
      const entry = store.get(key);
      if (!entry) return 0;
      if (entry.expiresAt <= Date.now()) {
        store.delete(key);
        return 0;
      }
      return 1;
    },
  };
}

function redisServiceWith(client) {
  return { withClient: async (operation) => operation(client) };
}

const redisServiceDown = { withClient: async () => null };

// ---------------------------------------------------------------------------
// SessionRevocationService
// ---------------------------------------------------------------------------
test('revoke marca o jti como revogado e isRevoked o encontra no Redis', async () => {
  const client = createFakeRedisClient();
  const service = new SessionRevocationService(redisServiceWith(client));

  assert.equal(await service.isRevoked('jti-1'), false);
  await service.revoke('jti-1', 60_000);
  assert.equal(await service.isRevoked('jti-1'), true);
  assert.equal(client.store.has(`${REVOKED_TOKEN_KEY_PREFIX}jti-1`), true);
});

test('revoke com TTL expirado não revoga nada, e jti expirado volta a valer', async () => {
  const client = createFakeRedisClient();
  const service = new SessionRevocationService(redisServiceWith(client));

  await service.revoke('jti-2', 0);
  assert.equal(await service.isRevoked('jti-2'), false);
  assert.equal(client.store.has(`${REVOKED_TOKEN_KEY_PREFIX}jti-2`), false);

  await service.revoke('jti-3', 60_000, now);
  // O `now` injetado só move o mapa em memória; o TTL do Redis precisa
  // avançar junto, senão a chave continuaria viva no relógio real.
  client.advance(60_001);
  assert.equal(await service.isRevoked('jti-3', now + 60_001), false);
});

test('sem Redis, a revogação em memória continua valendo na instância', async () => {
  const service = new SessionRevocationService(redisServiceDown);

  await service.revoke('jti-4', 60_000, now);
  assert.equal(await service.isRevoked('jti-4', now), true);
  assert.equal(await service.isRevoked('jti-4', now + 60_001), false);
  assert.equal(await service.isRevoked('jti-desconhecido', now), false);
});

test('isRevoked encontra a revogação no Redis mesmo sem o registro em memória', async () => {
  const client = createFakeRedisClient();
  const writer = new SessionRevocationService(redisServiceWith(client));
  const reader = new SessionRevocationService(redisServiceWith(client));

  await writer.revoke('jti-5', 60_000);
  assert.equal(await reader.isRevoked('jti-5'), true);
});

// ---------------------------------------------------------------------------
// PasswordResetService
// ---------------------------------------------------------------------------
const user = {
  id: 'user-1',
  email: 'aoi@example.com',
  passwordHash: 'hash-antigo',
  tokenVersion: 0,
  status: AccountStatus.ACTIVE,
  emailVerifiedAt: new Date(),
  deletedAt: null,
};

let store;
let prisma;
let mailer;
let sent;
let resetService;

function createFakePrisma() {
  const tx = {
    passwordResetToken: {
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
        const target = store.users[where.id];
        if (data.passwordHash) target.passwordHash = data.passwordHash;
        if (data.tokenVersion?.increment) target.tokenVersion += data.tokenVersion.increment;
        return target;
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
    passwordResetToken: {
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
    sendPasswordResetEmail: async (email) => {
      sent.push(email);
    },
  };
  prisma = createFakePrisma();
  resetService = new PasswordResetService(prisma, mailer);
});

test('issueToken grava só o hash, com validade de 1h, e nunca o token em claro', async () => {
  const issued = await resetService.issueToken('user-1', now);

  assert.match(issued.token, /^[0-9a-f]{64}$/);
  assert.equal(issued.expiresAt.getTime(), now + PASSWORD_RESET_TOKEN_TTL_MS);
  assert.equal(store.tokens.length, 1);
  assert.equal(store.tokens[0].tokenHash, hashPasswordResetToken(issued.token));
  assert.equal(JSON.stringify(store.tokens).includes(issued.token), false);
});

test('resetPassword troca a senha, incrementa tokenVersion, audita e só vale uma vez', async () => {
  const issued = await resetService.issueToken('user-1', now);

  const result = await resetService.resetPassword(issued.token, 'hash-novo', now);
  assert.deepEqual(result, { userId: 'user-1' });
  assert.equal(store.users['user-1'].passwordHash, 'hash-novo');
  assert.equal(store.users['user-1'].tokenVersion, 1);
  assert.deepEqual(store.audit, [{ userId: 'user-1', event: 'PASSWORD_RESET' }]);
  assert.ok(store.tokens[0].usedAt instanceof Date);

  await assert.rejects(
    resetService.resetPassword(issued.token, 'hash-outra', now),
    (error) => error.getStatus() === 401,
  );
  assert.equal(store.users['user-1'].passwordHash, 'hash-novo');
});

test('resetPassword recusa token expirado e token desconhecido', async () => {
  const issued = await resetService.issueToken('user-1', now);

  await assert.rejects(
    resetService.resetPassword(issued.token, 'hash-novo', now + PASSWORD_RESET_TOKEN_TTL_MS + 1),
    (error) => error.getStatus() === 401,
  );
  await assert.rejects(
    resetService.resetPassword('0'.repeat(64), 'hash-novo', now),
    (error) => error.getStatus() === 401,
  );
  assert.equal(store.users['user-1'].passwordHash, 'hash-antigo');
});

test('requestReset não revela e-mail inexistente e envia o link para conta válida', async () => {
  await resetService.requestReset('ninguem@example.com');
  assert.equal(sent.length, 0);
  assert.equal(store.tokens.length, 0);

  await resetService.requestReset('aoi@example.com');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'aoi@example.com');
  assert.match(sent[0].resetUrl, /reset-password\?token=[0-9a-f]{64}$/);
  assert.equal(store.tokens.length, 1);
});
