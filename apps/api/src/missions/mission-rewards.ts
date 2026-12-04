import { Prisma } from '@prisma/client';
import { applyExperience, CharacterProgression } from '../character/progression';
import { findItem } from '../inventory/item-catalogue';
import { claimRewardGrant, grantedReward } from '../combat/reward-grant';
import { findMission, MissionDefinition } from './mission-catalogue';

export type MissionCharacter = CharacterProgression & { id: string; gold: number };

export type MissionCompletion = {
  mission: MissionDefinition;
  character: MissionCharacter;
  rewards: {
    experience: number;
    gold: number;
    items: Array<{ code: string; name: string; quantity: number }>;
  };
};

/**
 * Concede a recompensa da missão exatamente uma vez. Se a missão já estava
 * concluída (requisição repetida, batalha antiga reaberta), devolve `null` e
 * nada é creditado.
 *
 * A garantia não depende só do isolamento Serializable (issue #23): a
 * concessão é feita em duas travas no banco, na mesma transação que credita.
 * Primeiro, a virada condicional `ACTIVE→COMPLETED` no registro — só a
 * transação que virar o registro primeiro concede; a segunda recebe
 * `count === 0` e devolve `null`. Depois, a chave de idempotência
 * `RewardGrant.battleId` (única por batalha): se a recompensa desta batalha
 * já foi registrada, devolve o registro existente sem creditar de novo.
 */
export async function completeMission(
  tx: Prisma.TransactionClient,
  character: MissionCharacter,
  missionCode: string,
  battleId: string,
): Promise<MissionCompletion | null> {
  const mission = findMission(missionCode);
  if (!mission) return null;

  const record = await tx.characterMission.findUnique({
    where: { characterId_missionCode: { characterId: character.id, missionCode } },
  });
  if (!record || record.status === 'COMPLETED') return null;

  const claimed = await tx.characterMission.updateMany({
    where: { id: record.id, status: 'ACTIVE' },
    data: { status: 'COMPLETED', progress: 100 },
  });
  if (claimed.count === 0) return null;

  const items: Array<{ code: string; name: string; quantity: number }> =
    mission.rewards.items.map((reward) => ({
      code: reward.code,
      name: findItem(reward.code)?.name ?? reward.code,
      quantity: reward.quantity,
    }));

  const grant = await claimRewardGrant(tx, {
    battleId,
    characterId: character.id,
    kind: 'MISSION',
    missionCode,
    experience: mission.rewards.experience,
    gold: mission.rewards.gold,
    items,
  });
  if ('existing' in grant) {
    // A recompensa desta batalha já foi registrada (retry/replay): devolve o
    // registro existente sem creditar nada de novo.
    const fresh = await tx.character.findUnique({ where: { id: character.id } });
    return {
      mission,
      character: fresh ?? character,
      rewards: grantedReward(grant.existing),
    };
  }

  const progression = applyExperience(character, mission.rewards.experience);
  const updated = await tx.character.update({
    where: { id: character.id },
    data: {
      experience: progression.experience,
      level: progression.level,
      strength: progression.strength,
      vitality: progression.vitality,
      agility: progression.agility,
      intelligence: progression.intelligence,
      gold: { increment: mission.rewards.gold },
    },
  });

  for (const reward of mission.rewards.items) {
    await tx.characterItem.upsert({
      where: { characterId_itemCode: { characterId: character.id, itemCode: reward.code } },
      update: { quantity: { increment: reward.quantity } },
      create: { characterId: character.id, itemCode: reward.code, quantity: reward.quantity },
    });
  }

  return {
    mission,
    character: updated,
    rewards: { experience: mission.rewards.experience, gold: mission.rewards.gold, items },
  };
}

/**
 * Derrota devolve a missão ao quadro para nova tentativa, sem recompensa.
 * A virada é condicional (`ACTIVE→AVAILABLE`): só a primeira derrota
 * processada libera a missão; uma segunda tentativa concorrente não faz nada.
 */
export async function failMission(
  tx: Prisma.TransactionClient,
  characterId: string,
  missionCode: string,
): Promise<boolean> {
  const record = await tx.characterMission.findUnique({
    where: { characterId_missionCode: { characterId, missionCode } },
  });
  if (!record || record.status !== 'ACTIVE') return false;

  const released = await tx.characterMission.updateMany({
    where: { id: record.id, status: 'ACTIVE' },
    data: { status: 'AVAILABLE', progress: 0 },
  });
  return released.count === 1;
}

/** Texto único para o relato do confronto, reaproveitado em log e interface. */
export function describeRewards(completion: MissionCompletion): string {
  const { experience, gold, items } = completion.rewards;
  const extra = items.length > 0
    ? ` Itens: ${items.map((item) => `${item.name} x${item.quantity}`).join(', ')}.`
    : '';
  return `Missão ${completion.mission.name} concluída! ${experience} de experiência, ${gold} ryō.${extra}`;
}
