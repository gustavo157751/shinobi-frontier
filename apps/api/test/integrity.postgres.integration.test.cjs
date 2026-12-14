'use strict';

/**
 * Constraints de integridade no banco (issue #30, M2).
 *
 * Os invariantes numéricos (energia 0..100, ouro/quantidade não negativos,
 * uma só linha por posição da formação) viviam só em código. A migration
 * 20261214000000_integrity_checks os moveu para o Postgres (CHECKs + índice
 * único parcial); este teste prova, contra o banco real, que escrita
 * inválida é recusada pelo banco — e que escrita válida segue aceita.
 *
 * Escreve direto via PrismaService, sem passar pelos services: é justamente
 * o caminho que um bug futuro poderia usar para gravar estado inválido.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const { databaseAvailable } = require('./integration-env.cjs');

let prisma;
let user;
let otherUser;
let character;
let otherCharacter;
let ninjas = [];

const suffix = `i${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-10);

before(async () => {
  if (!databaseAvailable) return;

  const { PrismaService } = require('../dist/prisma/prisma.service');
  prisma = new PrismaService();
  await prisma.$connect();

  const makeCharacter = async (tag) => {
    const owner = await prisma.user.create({
      data: {
        email: `integrity-${tag}-${suffix}@example.com`,
        passwordHash: 'not-a-real-hash',
      },
    });
    const created = await prisma.character.create({
      data: {
        name: `Integ${tag}${suffix}`.slice(0, 18),
        path: 'SHADOW_BLADE',
        userId: owner.id,
      },
    });
    return { owner, created };
  };

  ({ owner: user, created: character } = await makeCharacter('a'));
  ({ owner: otherUser, created: otherCharacter } = await makeCharacter('b'));

  // Ninjas próprios do teste: não depender do catálogo semeado pela app.
  for (let index = 0; index < 3; index += 1) {
    ninjas.push(
      await prisma.ninja.create({
        data: {
          code: `INTEGRITY_${suffix}_${index}`.toUpperCase(),
          name: `Integrity ${index}`,
          rarity: 1,
          role: 'STRIKER',
          description: 'Ninja de teste de integridade.',
        },
      }),
    );
  }
});

after(async () => {
  if (!prisma) return;
  // Apagar o usuário cascateia personagem, elenco, itens, missões e batalhas.
  const userIds = [user?.id, otherUser?.id].filter(Boolean);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.ninja.deleteMany({ where: { id: { in: ninjas.map((ninja) => ninja.id) } } });
  await prisma.$disconnect();
});

test('valores válidos seguem aceitos, inclusive nas bordas da faixa', {
  skip: !databaseAvailable,
}, async () => {
  const updated = await prisma.character.update({
    where: { id: character.id },
    data: { energy: 100, gold: 0, premium: 0, experience: 0, level: 1 },
  });
  assert.equal(updated.energy, 100);

  const drained = await prisma.character.update({
    where: { id: character.id },
    data: { energy: 0 },
  });
  assert.equal(drained.energy, 0);
});

test('energia fora de 0..100 é recusada pelo banco', {
  skip: !databaseAvailable,
}, async () => {
  await assert.rejects(
    prisma.character.update({ where: { id: character.id }, data: { energy: 101 } }),
  );
  await assert.rejects(
    prisma.character.update({ where: { id: character.id }, data: { energy: -1 } }),
  );
});

test('gold, premium, experience e atributos negativos são recusados', {
  skip: !databaseAvailable,
}, async () => {
  for (const field of ['gold', 'premium', 'experience', 'strength', 'vitality', 'agility', 'intelligence']) {
    await assert.rejects(
      prisma.character.update({ where: { id: character.id }, data: { [field]: -1 } }),
      `${field} negativo deveria ser recusado`,
    );
  }
  await assert.rejects(
    prisma.character.update({ where: { id: character.id }, data: { level: 0 } }),
  );
});

test('quantidade e progresso negativos são recusados', {
  skip: !databaseAvailable,
}, async () => {
  await assert.rejects(
    prisma.characterItem.create({
      data: { characterId: character.id, itemCode: `INTEG_${suffix}`, quantity: -1 },
    }),
  );
  const item = await prisma.characterItem.create({
    data: { characterId: character.id, itemCode: `INTEG_${suffix}`, quantity: 0 },
  });
  assert.equal(item.quantity, 0);

  await assert.rejects(
    prisma.characterMission.create({
      data: { characterId: character.id, missionCode: `integ-${suffix}`, progress: -1 },
    }),
  );
});

test('recompensa com experience ou gold negativos é recusada', {
  skip: !databaseAvailable,
}, async () => {
  const battle = await prisma.combatBattle.create({
    data: { characterId: character.id, status: 'VICTORY', state: {} },
  });
  await assert.rejects(
    prisma.rewardGrant.create({
      data: {
        battleId: battle.id,
        characterId: character.id,
        kind: 'TRAINING',
        experience: -1,
        gold: 0,
      },
    }),
  );
  await assert.rejects(
    prisma.rewardGrant.create({
      data: {
        battleId: battle.id,
        characterId: character.id,
        kind: 'TRAINING',
        experience: 0,
        gold: -1,
      },
    }),
  );
  const grant = await prisma.rewardGrant.create({
    data: {
      battleId: battle.id,
      characterId: character.id,
      kind: 'TRAINING',
      experience: 0,
      gold: 0,
    },
  });
  assert.equal(grant.gold, 0);
});

test('posição fora de 1..4 e level/stars abaixo de 1 são recusados', {
  skip: !databaseAvailable,
}, async () => {
  await assert.rejects(
    prisma.characterNinja.create({
      data: { characterId: character.id, ninjaId: ninjas[0].id, position: 0 },
    }),
  );
  await assert.rejects(
    prisma.characterNinja.create({
      data: { characterId: character.id, ninjaId: ninjas[0].id, position: 5 },
    }),
  );
  await assert.rejects(
    prisma.characterNinja.create({
      data: { characterId: character.id, ninjaId: ninjas[0].id, level: 0 },
    }),
  );
  await assert.rejects(
    prisma.characterNinja.create({
      data: { characterId: character.id, ninjaId: ninjas[0].id, stars: 0 },
    }),
  );
});

test('duas linhas do mesmo personagem não ocupam a mesma posição', {
  skip: !databaseAvailable,
}, async () => {
  const placed = await prisma.characterNinja.create({
    data: { characterId: character.id, ninjaId: ninjas[0].id, position: 1 },
  });
  assert.equal(placed.position, 1);

  // Mesma posição, mesmo personagem: o índice único parcial recusa.
  await assert.rejects(
    prisma.characterNinja.create({
      data: { characterId: character.id, ninjaId: ninjas[1].id, position: 1 },
    }),
  );

  // Fora da formação (position NULL) pode repetir: é o elenco reserva.
  const reserve = await prisma.characterNinja.create({
    data: { characterId: character.id, ninjaId: ninjas[1].id, position: null },
  });
  const anotherReserve = await prisma.characterNinja.create({
    data: { characterId: character.id, ninjaId: ninjas[2].id, position: null },
  });
  assert.equal(reserve.position, null);
  assert.equal(anotherReserve.position, null);

  // A mesma posição em outro personagem é outra formação: aceita.
  const otherPlaced = await prisma.characterNinja.create({
    data: { characterId: otherCharacter.id, ninjaId: ninjas[0].id, position: 1 },
  });
  assert.equal(otherPlaced.position, 1);
});
