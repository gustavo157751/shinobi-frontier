import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { withSerializableRetry } from '../combat/serializable-retry';
import { PrismaService } from '../prisma/prisma.service';
import { TALENT_CATALOGUE, findTalent, talentsForPath } from './talent-catalogue';

/**
 * Pontos gastos = soma dos custos dos talentos conhecidos (issue #30, M15).
 * Contar linhas permitia que um talento de custo 2 futuro fosse aprendido
 * gastando 1 ponto; linhas órfãs (código fora do catálogo) gastavam ponto
 * sem dar bônus — elas somam 0 aqui. Hoje todos os custos são 1, então o
 * comportamento não muda; a soma só impede a divergência futura.
 */
export function talentPointsSpent(rows: Array<{ talentCode: string }>): number {
  return rows.reduce((total, row) => total + (findTalent(row.talentCode)?.cost ?? 0), 0);
}

@Injectable()
export class TalentsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(userId: string) {
    const character = await this.prisma.character.findFirst({ where: { userId } });
    if (!character) throw new NotFoundException('Personagem não encontrado.');

    const learned = await this.prisma.characterTalent.findMany({ where: { characterId: character.id } });
    const learnedCodes = new Set(learned.map((row) => row.talentCode));
    const learnedGroups = new Set(
      learned
        .map((row) => findTalent(row.talentCode)?.group)
        .filter((group): group is string => Boolean(group)),
    );

    const earned = Math.max(0, character.level - 1);
    const spent = talentPointsSpent(learned);
    const available = Math.max(0, earned - spent);

    const pathTalents = talentsForPath(character.path);
    return {
      path: character.path,
      level: character.level,
      earned,
      spent,
      available,
      learned: [...learnedCodes],
      talents: pathTalents.map((talent) =>
        this.present(talent, character.level, learnedCodes, learnedGroups, available),
      ),
    };
  }

  async learn(userId: string, talentCode: string) {
    const talent = findTalent(talentCode);
    if (!talent) throw new BadRequestException('Talento desconhecido.');

    // Retry de serialização (issue #30, M1): sem ele, um P2034 da transação
    // Serializable virava 500 genérico em vez de 409 com nova tentativa.
    return withSerializableRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const character = await tx.character.findFirst({ where: { userId } });
        if (!character) throw new NotFoundException('Personagem não encontrado.');
        if (character.path !== talent.path) {
          throw new BadRequestException('Este talento não pertence ao seu caminho.');
        }

        // Congelamento do combate (issue #30, M3): o dano da luta em curso
        // usa os atributos vivos, então aprender no meio da luta aumentaria
        // o dano dela. Bloqueia com 409 até o confronto terminar.
        const activeBattle = await tx.combatBattle.findFirst({
          where: { characterId: character.id, status: 'ACTIVE' },
        });
        if (activeBattle) {
          throw new ConflictException(
            'Termine o confronto ativo antes de aprender um talento: os atributos da luta estão congelados.',
          );
        }

        const learnedRows = await tx.characterTalent.findMany({ where: { characterId: character.id } });
        const learnedCodes = new Set(learnedRows.map((row) => row.talentCode));

        if (learnedCodes.has(talent.code)) {
          throw new BadRequestException('Você já aprendeu este talento.');
        }
        if (character.level < talent.requiredLevel) {
          throw new BadRequestException(`Você precisa do nível ${talent.requiredLevel} para aprender ${talent.name}.`);
        }
        for (const prerequisite of talent.prerequisites) {
          if (!learnedCodes.has(prerequisite)) {
            throw new BadRequestException(`Pré-requisito não atendido: ${prerequisite}.`);
          }
        }
        if (talent.group) {
          const conflict = learnedRows.find((row) => {
            const def = TALENT_CATALOGUE.find((t) => t.code === row.talentCode);
            return def?.group === talent.group;
          });
          if (conflict) {
            throw new BadRequestException('Você já escolheu a especialização deste degrau.');
          }
        }

        const earned = Math.max(0, character.level - 1);
        const spent = talentPointsSpent(learnedRows);
        if (spent + talent.cost > earned) {
          throw new BadRequestException('Pontos de talento insuficientes.');
        }

        await tx.characterTalent.create({
          data: { characterId: character.id, talentCode: talent.code },
        });

        const updated = await tx.character.update({
          where: { id: character.id },
          data: {
            strength: { increment: talent.effect.strength ?? 0 },
            vitality: { increment: talent.effect.vitality ?? 0 },
            agility: { increment: talent.effect.agility ?? 0 },
            intelligence: { increment: talent.effect.intelligence ?? 0 },
          },
        });

        return {
          talent: { code: talent.code, name: talent.name },
          character: updated,
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
    );
  }

  private present(
    talent: (typeof TALENT_CATALOGUE)[number],
    level: number,
    learned: Set<string>,
    learnedGroups: Set<string>,
    pointsLeft: number,
  ) {
    // A UI mostrava `available: true` mesmo quando o servidor rejeitaria o
    // learn (issue #30, B6): grupo de especialização já escolhido ou pontos
    // insuficientes para o custo. A checagem aqui espelha a do `learn`.
    const available =
      level >= talent.requiredLevel
      && talent.prerequisites.every((code) => learned.has(code))
      && !learned.has(talent.code)
      && !(talent.group && learnedGroups.has(talent.group))
      && talent.cost <= pointsLeft;
    return {
      code: talent.code,
      name: talent.name,
      tier: talent.tier,
      requiredLevel: talent.requiredLevel,
      cost: talent.cost,
      group: talent.group ?? null,
      description: talent.description,
      effect: talent.effect,
      learned: learned.has(talent.code),
      available,
      locked: level < talent.requiredLevel,
    };
  }
}
