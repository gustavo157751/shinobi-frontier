const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { RosterService } = require('../dist/roster/roster.service');
const { NINJA_CATALOGUE } = require('../dist/roster/ninja-catalogue');
const {
  NINJA_CATALOGUE_VERSION,
  CATALOGUE_BLOB_SHAS,
} = require('../dist/roster/catalogue-version');

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');

// SHA git blob de um arquivo: sha1("blob <tamanho>\0<conteúdo>").
function gitBlobSha(filePath) {
  const content = fs.readFileSync(filePath);
  const header = Buffer.from(`blob ${content.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([header, content])).digest('hex');
}

// Catálogos com SHA registrado em catalogue-version.ts.
const CATALOGUE_FILES = {
  ninja: 'apps/api/src/roster/ninja-catalogue.ts',
  item: 'apps/api/src/inventory/item-catalogue.ts',
  talent: 'apps/api/src/talents/talent-catalogue.ts',
  recipe: 'apps/api/src/crafting/recipe-catalogue.ts',
  mission: 'apps/api/src/missions/mission-catalogue.ts',
};

test('versão do catálogo é 1 e os SHAs batem com os arquivos no repositório', () => {
  assert.equal(NINJA_CATALOGUE_VERSION, 1);
  assert.equal(NINJA_CATALOGUE.length, 20, 'o catálogo de ninjas tem 20 entradas');
  for (const [key, relativePath] of Object.entries(CATALOGUE_FILES)) {
    const expected = CATALOGUE_BLOB_SHAS[key];
    assert.match(expected, /^[0-9a-f]{40}$/, `SHA registrado para ${key}`);
    assert.equal(
      gitBlobSha(path.join(repositoryRoot, relativePath)),
      expected,
      `${relativePath} mudou sem atualizar catalogue-version.ts`,
    );
  }
});

test('SHA do ninja-catalogue está registrado e bate com o arquivo', () => {
  // No checkout do CI o ninja-catalogue.ts é um arquivo comum (não symlink),
  // então o SHA dele é conferível como o dos demais catálogos.
  assert.match(CATALOGUE_BLOB_SHAS.ninja, /^[0-9a-f]{40}$/);
  assert.equal(
    gitBlobSha(path.join(repositoryRoot, 'apps/api/src/roster/ninja-catalogue.ts')),
    CATALOGUE_BLOB_SHAS.ninja,
    'ninja-catalogue.ts mudou sem atualizar catalogue-version.ts',
  );
});

// Prisma falso com semântica mínima para o prune: `owners` é o número de
// posses (CharacterNinja) de cada ninja; `owners: { none: {} }` casa só
// com quem tem zero donos. O que o teste realmente trava é a cláusula
// `where` enviada ao deleteMany — é ela que protege os ninjas com dono.
function createFakePrisma(seedNinjas) {
  const ninjas = new Map(seedNinjas.map((row) => [row.code, { ...row }]));
  const calls = [];
  const tx = {
    ninja: {
      upsert: async ({ where, update, create }) => {
        calls.push(['upsert', where.code]);
        const existing = ninjas.get(where.code);
        if (existing) Object.assign(existing, update);
        else ninjas.set(where.code, { ...create, owners: 0 });
        return ninjas.get(where.code);
      },
      deleteMany: async ({ where }) => {
        calls.push(['deleteMany', where]);
        let count = 0;
        for (const [code, row] of [...ninjas]) {
          const foraDoCatalogo = !where.code.notIn.includes(code);
          const semDonos = row.owners === 0;
          if (foraDoCatalogo && semDonos) {
            ninjas.delete(code);
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  const prisma = {
    $transaction: async (operation) => {
      calls.push(['$transaction']);
      return operation(tx);
    },
  };
  return { prisma, ninjas, calls };
}

test('ensureCatalogue roda upserts e prune na mesma transação', async () => {
  const { prisma, calls } = createFakePrisma([]);
  const service = new RosterService(prisma);

  await service.ensureCatalogue();

  assert.equal(
    calls.filter(([name]) => name === '$transaction').length,
    1,
    'upserts e prune têm que ser atômicos',
  );
  assert.equal(
    calls.filter(([name]) => name === 'upsert').length,
    NINJA_CATALOGUE.length,
  );
  const deleteManyCall = calls.find(([name]) => name === 'deleteMany');
  assert.ok(deleteManyCall, 'ensureCatalogue deve podar ninjas fora do catálogo');
  assert.deepEqual(deleteManyCall[1], {
    code: { notIn: NINJA_CATALOGUE.map((ninja) => ninja.code) },
    owners: { none: {} },
  });
});

test('prune remove só ninjas fora do catálogo e sem donos', async () => {
  const ownedStale = { code: 'NINJA_ANTIGO', name: 'Antigo', role: 'ATTACK', rarity: 1, description: 'x', owners: 2 };
  const orphanStale = { code: 'NINJA_ORFAO', name: 'Órfão', role: 'ATTACK', rarity: 1, description: 'x', owners: 0 };
  const ownedInCatalogue = { ...NINJA_CATALOGUE[0], owners: 1 };
  const outdatedInCatalogue = { ...NINJA_CATALOGUE[1], name: 'Nome desatualizado', owners: 0 };
  const { prisma, ninjas } = createFakePrisma([ownedStale, orphanStale, ownedInCatalogue, outdatedInCatalogue]);
  const service = new RosterService(prisma);

  await service.ensureCatalogue();

  assert.equal(ninjas.has('NINJA_ORFAO'), false, 'órfão fora do catálogo é podado');
  assert.equal(ninjas.has('NINJA_ANTIGO'), true, 'ninja com donos nunca é removido');
  assert.equal(ninjas.has(NINJA_CATALOGUE[0].code), true, 'ninja do catálogo com dono é mantido');
  assert.equal(
    ninjas.get(NINJA_CATALOGUE[1].code).name,
    NINJA_CATALOGUE[1].name,
    'upsert atualiza o ninja do catálogo',
  );
  assert.equal(ninjas.size, NINJA_CATALOGUE.length + 1, 'só o ninja antigo com donos sobrevive fora do catálogo');
});
