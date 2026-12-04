import { Prisma } from '@prisma/client';

/** Recompensa devolvida ao cliente ao fim de um confronto. */
export type CombatReward = {
  experience: number;
  gold: number;
  items: Array<{ code: string; name: string; quantity: number }>;
};

export type RewardKind = 'MISSION' | 'TRAINING';

export type RewardGrantInput = {
  battleId: string;
  characterId: string;
  kind: RewardKind;
  missionCode?: string;
  experience: number;
  gold: number;
  items: CombatReward['items'];
};

/** Campos do registro persistido que bastam para devolver a recompensa. */
export type StoredRewardGrant = {
  experience: number;
  gold: number;
  items: Prisma.JsonValue;
};

/** Converte o registro persistido de volta para a recompensa do cliente. */
export function grantedReward(grant: StoredRewardGrant): CombatReward {
  const items = Array.isArray(grant.items)
    ? (grant.items as CombatReward['items'])
    : [];
  return { experience: grant.experience, gold: grant.gold, items };
}

/**
 * Chave de idempotência da recompensa (issue #23): no máximo uma concessão
 * por batalha, garantida pelo índice único em `RewardGrant.battleId`.
 *
 * Devolve `{ created }` quando esta transação registrou a concessão e
 * `{ existing }` quando ela já existia — nesse caso o chamador NÃO credita
 * nada de novo e devolve a recompensa registrada.
 *
 * O P2002 deliberadamente NÃO é capturado aqui: se duas transações passarem
 * pelo `findUnique` ao mesmo tempo, a segunda falha na inserção e o Postgres
 * aborta a transação (um erro dentro da transação a envenena, então não dá
 * para continuar nela). O chamador trata isso com retry + replay: na nova
 * tentativa a batalha já está encerrada e `presentFinishedBattle` devolve o
 * registro existente. Na prática o P2002 é inalcançável por `act`, porque a
 * virada condicional ACTIVE→VICTORY/DEFEAT já elege um só vencedor antes
 * da concessão — o registro existe como segunda trava e como auditoria.
 */
export async function claimRewardGrant(
  tx: Prisma.TransactionClient,
  input: RewardGrantInput,
): Promise<
  | { created: StoredRewardGrant }
  | { existing: StoredRewardGrant }
> {
  const existing = await tx.rewardGrant.findUnique({
    where: { battleId: input.battleId },
  });
  if (existing) return { existing };

  const created = await tx.rewardGrant.create({
    data: {
      battleId: input.battleId,
      characterId: input.characterId,
      kind: input.kind,
      missionCode: input.missionCode ?? null,
      experience: input.experience,
      gold: input.gold,
      items: input.items as unknown as Prisma.InputJsonValue,
    },
  });
  return { created };
}
