-- Um só confronto ativo por personagem (issue #22): o invariante vivia só em
-- código (findFirst + create) e duas requisições concorrentes podiam criar
-- duas batalhas ACTIVE. O Prisma não expressa índice único parcial, por isso
-- a constraint vive aqui, em SQL.

-- Passo de deduplicação (defensivo: hoje não há dados de produção com
-- duplicatas, mas a migração precisa aplicar mesmo que existam): mantém só a
-- batalha ACTIVE mais recente de cada personagem e encerra as mais antigas
-- como DEFEAT, sem recompensa — o mesmo estado terminal de uma derrota. A
-- missão correspondente volta a ficar disponível no quadro.
UPDATE "CombatBattle" AS b
SET "status" = 'DEFEAT'
WHERE b."status" = 'ACTIVE'
  AND EXISTS (
    SELECT 1
    FROM "CombatBattle" AS newer
    WHERE newer."characterId" = b."characterId"
      AND newer."status" = 'ACTIVE'
      AND (newer."createdAt", newer."id") > (b."createdAt", b."id")
  );

CREATE UNIQUE INDEX "CombatBattle_characterId_active_key"
  ON "CombatBattle"("characterId")
  WHERE "status" = 'ACTIVE';
