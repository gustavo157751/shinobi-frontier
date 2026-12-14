-- Constraints de integridade no banco (issue #30, M2).
--
-- Até aqui os invariantes numéricos viviam só em código: nada no Postgres
-- impedia energia fora de 0..100, ouro/premium/experiência/quantidade
-- negativos ou duas linhas do mesmo personagem na mesma posição da
-- formação. Um bug ou uma escrita concorrente podia gravar o estado
-- inválido e ele só aparecia depois, como comportamento estranho no jogo
-- (ex.: energia negativa travando o combate). O Prisma não expressa CHECK
-- nem índice único parcial, por isso as constraints vivem aqui, em SQL —
-- mesmo padrão do índice de batalha ativa
-- (20261204000002_single_active_combat).
--
-- Fora do escopo, de propósito: @@unique([userId]) em Character. Se um
-- personagem por conta é regra definitiva ainda está em aberto (decisão do
-- Gustavo em 2026-12-14: começar pelo núcleo, sem o unique); ele pode
-- entrar depois numa migration pequena. Enums de status também ficam para
-- uma PR separada.

-- ---------------------------------------------------------------------------
-- Passo 1: saneamento defensivo.
--
-- Sem isto, qualquer banco que já tenha dado fora da faixa faz a migration
-- falhar ao adicionar as constraints. Valores inválidos são trazidos para
-- a faixa válida mais próxima (clamp), sem apagar nenhuma linha.
-- ---------------------------------------------------------------------------

UPDATE "Character"
SET
  "level" = GREATEST("level", 1),
  "experience" = GREATEST("experience", 0),
  "energy" = LEAST(100, GREATEST(0, "energy")),
  "gold" = GREATEST("gold", 0),
  "premium" = GREATEST("premium", 0),
  "strength" = GREATEST("strength", 0),
  "vitality" = GREATEST("vitality", 0),
  "agility" = GREATEST("agility", 0),
  "intelligence" = GREATEST("intelligence", 0)
WHERE "level" < 1
   OR "experience" < 0
   OR "energy" < 0 OR "energy" > 100
   OR "gold" < 0
   OR "premium" < 0
   OR "strength" < 0
   OR "vitality" < 0
   OR "agility" < 0
   OR "intelligence" < 0;

UPDATE "CharacterItem"
SET "quantity" = 0
WHERE "quantity" < 0;

UPDATE "CharacterMission"
SET "progress" = 0
WHERE "progress" < 0;

UPDATE "RewardGrant"
SET
  "experience" = GREATEST("experience", 0),
  "gold" = GREATEST("gold", 0)
WHERE "experience" < 0 OR "gold" < 0;

UPDATE "CharacterNinja"
SET
  "level" = GREATEST("level", 1),
  "stars" = GREATEST("stars", 1)
WHERE "level" < 1 OR "stars" < 1;

-- Posição fora da faixa da formação (1..4, MAX_FORMATION_SIZE no código)
-- vira NULL: o ninja sai da formação, mas continua no elenco.
UPDATE "CharacterNinja"
SET "position" = NULL
WHERE "position" IS NOT NULL
  AND ("position" < 1 OR "position" > 4);

-- Posições duplicadas no mesmo personagem: mantém uma linha na posição e
-- tira as demais da formação (position = NULL), sem apagar o ninja do
-- elenco. CharacterNinja não tem createdAt, então o desempate é pelo id
-- (cuid é ordenável pelo instante de criação, aproximadamente).
UPDATE "CharacterNinja" AS cn
SET "position" = NULL
WHERE cn."position" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "CharacterNinja" AS other
    WHERE other."characterId" = cn."characterId"
      AND other."position" = cn."position"
      AND other."id" < cn."id"
  );

-- ---------------------------------------------------------------------------
-- Passo 2: CHECKs.
-- ---------------------------------------------------------------------------

ALTER TABLE "Character"
  ADD CONSTRAINT "Character_level_check" CHECK ("level" >= 1),
  ADD CONSTRAINT "Character_experience_check" CHECK ("experience" >= 0),
  ADD CONSTRAINT "Character_energy_check" CHECK ("energy" BETWEEN 0 AND 100),
  ADD CONSTRAINT "Character_gold_check" CHECK ("gold" >= 0),
  ADD CONSTRAINT "Character_premium_check" CHECK ("premium" >= 0),
  ADD CONSTRAINT "Character_strength_check" CHECK ("strength" >= 0),
  ADD CONSTRAINT "Character_vitality_check" CHECK ("vitality" >= 0),
  ADD CONSTRAINT "Character_agility_check" CHECK ("agility" >= 0),
  ADD CONSTRAINT "Character_intelligence_check" CHECK ("intelligence" >= 0);

ALTER TABLE "CharacterItem"
  ADD CONSTRAINT "CharacterItem_quantity_check" CHECK ("quantity" >= 0);

ALTER TABLE "CharacterMission"
  ADD CONSTRAINT "CharacterMission_progress_check" CHECK ("progress" >= 0);

ALTER TABLE "RewardGrant"
  ADD CONSTRAINT "RewardGrant_experience_check" CHECK ("experience" >= 0),
  ADD CONSTRAINT "RewardGrant_gold_check" CHECK ("gold" >= 0);

ALTER TABLE "CharacterNinja"
  ADD CONSTRAINT "CharacterNinja_level_check" CHECK ("level" >= 1),
  ADD CONSTRAINT "CharacterNinja_stars_check" CHECK ("stars" >= 1),
  ADD CONSTRAINT "CharacterNinja_position_check"
    CHECK ("position" IS NULL OR "position" BETWEEN 1 AND 4);

-- ---------------------------------------------------------------------------
-- Passo 3: uma só linha por posição da formação, por personagem.
--
-- Índice único parcial: position NULL (fora da formação) pode repetir à
-- vontade; posição ocupada, não. A troca de posições no roster já é feita
-- em duas fases (setFormation zera todas as posições e só depois atribui),
-- então trocar dois ninjas de lugar não viola o índice no meio do caminho.
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX "CharacterNinja_characterId_position_key"
  ON "CharacterNinja"("characterId", "position")
  WHERE "position" IS NOT NULL;
