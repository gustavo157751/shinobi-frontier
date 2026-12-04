-- Recompensa idempotente por batalha (issue #23): a recompensa era concedida
-- dentro de uma transação Serializable sem nenhuma garantia no banco — se a
-- transação fosse repetida (retry, duplo clique, dois finish concorrentes),
-- XP, ouro e itens podiam ser creditados duas vezes. Agora cada batalha tem
-- no máximo um registro de concessão (`battleId` único), inserido na mesma
-- transação que credita a recompensa: a segunda tentativa encontra o registro
-- e não credita de novo.
--
-- Sem passo de deduplicação: a tabela é nova, então não há concessões
-- duplicadas para limpar. Batalhas encerradas antes desta migration não têm
-- registro — nada re-executa a recompensa delas, porque `act` só aceita
-- batalha ACTIVE, e o encerramento delas já foi persistido.

CREATE TABLE "RewardGrant" (
    "id" TEXT NOT NULL,
    "battleId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "missionCode" VARCHAR(40),
    "experience" INTEGER NOT NULL,
    "gold" INTEGER NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RewardGrant_battleId_key" ON "RewardGrant"("battleId");
CREATE INDEX "RewardGrant_characterId_createdAt_idx" ON "RewardGrant"("characterId", "createdAt");

ALTER TABLE "RewardGrant" ADD CONSTRAINT "RewardGrant_battleId_fkey" FOREIGN KEY ("battleId") REFERENCES "CombatBattle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RewardGrant" ADD CONSTRAINT "RewardGrant_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
