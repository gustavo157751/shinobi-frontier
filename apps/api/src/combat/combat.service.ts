import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { refreshEnergy } from '../character/energy';
import { applyExperience } from '../character/progression';
import { completeMission, describeRewards, failMission, MissionCharacter } from '../missions/mission-rewards';
import { PrismaService } from '../prisma/prisma.service';
import { loadFormationBonus } from '../roster/team-bonus';
import { talentBonuses, mergeBonuses } from '../talents/talent-bonus';
import {
  applyCritical,
  STRIKE_CHAKRA_RECOVERY,
  strikeDamage,
  TECHNIQUE_CHAKRA_COST,
  techniqueDamage,
} from './balance';
import { buildBattleState, NO_TEAM, normalizeBattleState, presentBattle } from './battle-state';
import { claimRewardGrant, CombatReward, grantedReward } from './reward-grant';
import { ConcurrentWriteError, withSerializableRetry } from './serializable-retry';
import { mapActiveCombatConflict } from './single-active-combat';

type CombatAction = 'strike' | 'technique' | 'guard';

export { describeTeam } from './battle-state';

@Injectable()
export class CombatService {
  private readonly random: () => number;

  // O sorteio do crítico (M23) é do servidor; a fonte é injetável só para
  // os testes controlarem o resultado — em produção vale o Math.random.
  constructor(
    private readonly prisma: PrismaService,
    @Optional() random?: () => number,
  ) {
    this.random = random ?? Math.random;
  }

  async current(userId: string) {
    const character = await this.prisma.character.findFirst({ where: { userId }, select: { id: true } });
    if (!character) throw new NotFoundException('Personagem não encontrado.');

    const battle = await this.prisma.combatBattle.findFirst({
      where: { characterId: character.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
    });

    return { battle: battle ? presentBattle(battle) : null };
  }

  async start(userId: string) {
    // Retry limitado em falha de serialização, como o `act` (issue #23):
    // em Serializable, escritas concorrentes de outros fluxos (um
    // refreshEnergy, outro jogador registrando personagem/batalha nas
    // tabelas varridas) podem abortar a transação mesmo sem disputa pelo
    // mesmo personagem. A transação abortada não confirmou nada — nem
    // energia gasta, nem batalha — então tentar de novo é seguro; se uma
    // batalha tiver nascido no meio-tempo, o caminho idempotente acima a
    // devolve. Sem o retry, o abort virava 409/500 para o jogador.
    return withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const found = await tx.character.findFirst({ where: { userId } });
      if (!found) throw new NotFoundException('Personagem não encontrado.');

      const active = await tx.combatBattle.findFirst({
        where: { characterId: found.id, status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
      });

      if (active) return { battle: presentBattle(active), character: found };

      const character = await refreshEnergy(tx, found);

      if (character.energy < 10) throw new BadRequestException('Você precisa de 10 pontos de energia para iniciar um confronto.');

      const formation = await loadFormationBonus(tx, character.id);

      const learnedTalents = await tx.characterTalent.findMany({ where: { characterId: character.id } });

      const team = mergeBonuses(formation, talentBonuses(learnedTalents.map((row) => row.talentCode)));

      const state = buildBattleState({
        character,
        team,
        encounter: {
          code: 'VEIL_SCOUT',
          name: 'Batedor do Véu',
          level: character.level,
          maxHp: 90 + character.level * 22,
          attack: 8 + character.level * 3,
        },
        intro: 'Um Batedor do Véu bloqueia a trilha da serra.',
      });

      // Débito condicional: só cobra os 10 de energia se o saldo ainda for
      // suficiente e a linha não tiver mudado desde a regeneração acima.
      // O `decrement` sem guarda confiava só na checagem anterior e no
      // isolamento Serializable; com a guarda, o gasto é atômico mesmo que
      // o isolamento seja rebaixado no futuro (ver issue #21).
      const spentAt = new Date();
      const spent = await tx.character.updateMany({
        where: { id: character.id, energy: { gte: 10 }, energyUpdatedAt: character.energyUpdatedAt },
        data: { energy: { decrement: 10 }, energyUpdatedAt: spentAt },
      });

      if (spent.count === 0) {
        // Na leitura havia energia (a checagem acima passou); se o débito
        // condicional não casou, a linha mudou no meio do caminho — outra
        // ação confirmou primeiro. É concorrência, não falta de energia:
        // o retry relê o personagem e cai no caminho idempotente (batalha
        // já aberta) ou no 400 verdadeiro, se a energia tiver caído.
        throw new ConcurrentWriteError();
      }

      const updatedCharacter = { ...character, energy: character.energy - 10, energyUpdatedAt: spentAt };

      const battle = await tx.combatBattle.create({
        data: { characterId: character.id, status: 'ACTIVE', state: state as unknown as Prisma.InputJsonValue },
      });

      return { battle: presentBattle(battle), character: updatedCharacter };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })).catch(mapActiveCombatConflict);
  }

  /**
   * Devolve o resultado de uma batalha já encerrada por um `act` concorrente:
   * a batalha final, o personagem atualizado e a recompensa registrada — sem
   * creditar nada de novo. É o caminho idempotente da issue #23.
   */
  private async presentFinishedBattle(
    tx: Prisma.TransactionClient,
    battle: {
      id: string;
      status: string;
      state: Prisma.JsonValue;
      createdAt: Date;
      updatedAt: Date;
    },
    character: { id: string },
  ) {
    const [fresh, grant] = await Promise.all([
      tx.character.findUnique({ where: { id: character.id } }),
      tx.rewardGrant.findUnique({ where: { battleId: battle.id } }),
    ]);
    if (!fresh) throw new NotFoundException('Personagem não encontrado.');
    return {
      battle: presentBattle(battle),
      character: fresh,
      reward: grant ? grantedReward(grant) : null,
    };
  }

  async act(userId: string, action: CombatAction) {
    // A transação roda em Serializable, mas a recompensa não depende só dela
    // (issue #23): o encerramento da batalha é uma virada condicional
    // ACTIVE→VICTORY/DEFEAT e a recompensa tem chave de idempotência por
    // batalha. Se a transação for abortada por P2034, tenta de novo com
    // backoff curto; na nova tentativa, se a batalha já foi encerrada por um
    // act concorrente, devolve o resultado existente em vez de 409/500.
    let battleId: string | null = null;

    return withSerializableRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const character = await tx.character.findFirst({ where: { userId } });
        if (!character) throw new NotFoundException('Personagem não encontrado.');

        let battle;
        if (battleId) {
          // Nova tentativa após P2034: volta para a MESMA batalha, e não para
          // qualquer confronto ativo que tenha nascido depois.
          battle = await tx.combatBattle.findUnique({ where: { id: battleId } });
          if (battle && battle.status !== 'ACTIVE') {
            return this.presentFinishedBattle(tx, battle, character);
          }
          if (!battle) throw new NotFoundException('Confronto não encontrado.');
        } else {
          battle = await tx.combatBattle.findFirst({
            where: { characterId: character.id, status: 'ACTIVE' },
            orderBy: { createdAt: 'desc' },
          });
          if (!battle) throw new NotFoundException('Não há confronto ativo.');
          battleId = battle.id;
        }

        // Estado normalizado (issue #30, M20): campos ausentes ou
        // malformados são reparados com valores seguros — sem o cast direto,
        // um `logs` ausente quebrava o `push` e um `enemy.hp` ausente virava
        // NaN, travando a batalha em ACTIVE para sempre.
        const state = normalizeBattleState(battle.state);

        // Confrontos antigos não têm `team`: o bônus fica zerado em vez de quebrar.
        const team = state.team ?? NO_TEAM;

        const turn = state.turn;

        let actionText: string;
        let critical = false;

        // Balanceamento do M23 (ver balance.ts): a técnica escala com
        // inteligência o bastante para nunca ficar atrás do golpe, e a
        // agilidade dá chance de crítico no golpe e na técnica. O
        // multiplicador entra depois dos bônus de formação/talentos. Num
        // retry por falha de serialização o sorteio é refeito — a
        // transação abortada não confirmou nada, então não há crítico
        // "perdido" nem duplicado.
        if (action === 'technique') {
          if (state.player.chakra < TECHNIQUE_CHAKRA_COST) {
            throw new BadRequestException(
              'Você precisa de ' + TECHNIQUE_CHAKRA_COST + ' pontos de chakra para usar a técnica.',
            );
          }
          state.player.chakra -= TECHNIQUE_CHAKRA_COST;
          const base = techniqueDamage({
            intelligence: character.intelligence,
            level: character.level,
            techniqueBonus: team.techniqueBonus,
          });
          const result = applyCritical(base, character.agility, this.random());
          critical = result.critical;
          state.enemy.hp = Math.max(0, state.enemy.hp - result.damage);
          actionText =
            'Você libera uma técnica original e causa ' + result.damage + ' de dano.' + (critical ? ' Golpe crítico!' : '');
        } else if (action === 'guard') {
          const recovered = 12 + team.guardChakra;
          state.player.chakra = Math.min(state.player.maxChakra, state.player.chakra + recovered);
          actionText = 'Você firma a guarda e recupera ' + recovered + ' pontos de chakra.';
        } else {
          const base = strikeDamage({
            strength: character.strength,
            level: character.level,
            damageBonus: team.damageBonus,
          });
          const result = applyCritical(base, character.agility, this.random());
          critical = result.critical;
          state.enemy.hp = Math.max(0, state.enemy.hp - result.damage);
          state.player.chakra = Math.min(state.player.maxChakra, state.player.chakra + STRIKE_CHAKRA_RECOVERY);
          actionText = 'Seu golpe certeiro causa ' + result.damage + ' de dano.' + (critical ? ' Golpe crítico!' : '');
        }

        state.logs.push({ turn, text: actionText, side: 'player', ...(critical ? { critical: true } : {}) });

        let status = 'ACTIVE';

        let reward: CombatReward | null = null;

        let updatedCharacter: typeof character | MissionCharacter = character;

        // A recompensa do treino é determinística (só depende do nível), então
        // o texto da vitória já pode entrar no relato antes da virada. A da
        // missão depende do resultado de completeMission e é anexada depois.
        const training =
          !state.mission && state.enemy.hp <= 0
            ? { experience: 70 + character.level * 20, gold: 25 + character.level * 8 }
            : null;

        if (state.enemy.hp <= 0) {
          status = 'VICTORY';

          if (training) {
            reward = { ...training, items: [] };
            state.logs.push({
              turn,
              text: 'Vitória! Você recebeu ' + training.experience + ' de experiência e ' + training.gold + ' ryō.',
              side: 'system',
            });
          }
        } else {
          const incoming = (state.enemy.attack ?? 8 + state.enemy.level * 3) + Math.floor(turn / 2);
          const mitigated = Math.max(1, Math.round(incoming * (1 - team.damageReduction)));
          const damage = action === 'guard' ? Math.max(1, Math.floor(mitigated * 0.4)) : mitigated;
          state.player.hp = Math.max(0, state.player.hp - damage);
          state.logs.push({ turn, text: state.enemy.name + ' contra-ataca e causa ' + damage + ' de dano.', side: 'enemy' });
          state.turn += 1;

          if (state.player.hp <= 0) {
            status = 'DEFEAT';
            if (state.mission) {
              state.logs.push({
                turn,
                text: 'Você recua. A missão continua disponível para uma nova tentativa.',
                side: 'system',
              });
            } else {
              state.logs.push({ turn, text: 'Você recua para se recuperar. O confronto terminou.', side: 'system' });
            }
          }
        }

        state.logs = state.logs.slice(-12);

        // Virada condicional: só a primeira finalização tira a batalha de
        // ACTIVE — e com ela decide o desfecho (vitória ou derrota) quando
        // dois `act` concorrentes calculam resultados diferentes do mesmo
        // snapshot. A perdedora não reexecuta turno nem recompensa: com o
        // isolamento rebaixado o `count` volta 0 e ela devolve o resultado
        // existente; em Serializable ela é abortada com P2034 e o retry
        // acima a leva ao mesmo replay.
        const flipped = await tx.combatBattle.updateMany({
          where: { id: battle.id, status: 'ACTIVE' },
          data: { status, state: state as unknown as Prisma.InputJsonValue },
        });
        if (flipped.count === 0) {
          const finished = await tx.combatBattle.findUnique({ where: { id: battle.id } });
          if (!finished) throw new NotFoundException('Confronto não encontrado.');
          return this.presentFinishedBattle(tx, finished, character);
        }

        if (status === 'VICTORY') {
          if (state.mission) {
            // Missão: a recompensa vem do catálogo, nunca do treino padrão.
            const completion = await completeMission(tx, character, state.mission.code, battle.id);

            if (completion) {
              reward = completion.rewards;
              updatedCharacter = completion.character;
              state.logs.push({ turn, text: describeRewards(completion), side: 'system' });
            } else {
              state.logs.push({
                turn,
                text: 'Esta missão já havia sido concluída; nenhuma recompensa adicional foi creditada.',
                side: 'system',
              });
            }
            // A linha da recompensa só existe depois de completeMission: grava
            // o estado final da batalha já encerrada.
            state.logs = state.logs.slice(-12);
            await tx.combatBattle.update({
              where: { id: battle.id },
              data: { state: state as unknown as Prisma.InputJsonValue },
            });
          } else if (training) {
            // Treino: a concessão é registrada antes de creditar, com a mesma
            // chave de idempotência da missão. Se o registro já existe, a
            // recompensa foi paga por uma tentativa anterior e não há novo
            // crédito — devolve o registro existente.
            const grant = await claimRewardGrant(tx, {
              battleId: battle.id,
              characterId: character.id,
              kind: 'TRAINING',
              experience: training.experience,
              gold: training.gold,
              items: [],
            });
            if ('existing' in grant) {
              reward = grantedReward(grant.existing);
              const fresh = await tx.character.findUnique({ where: { id: character.id } });
              updatedCharacter = fresh ?? character;
            } else {
              const progression = applyExperience(character, training.experience);
              reward = { ...training, items: [] };
              updatedCharacter = await tx.character.update({
                where: { id: character.id },
                data: { ...progression, gold: { increment: training.gold } },
              });
            }
          }
        } else if (status === 'DEFEAT' && state.mission) {
          await failMission(tx, character.id, state.mission.code);
        }

        const saved = await tx.combatBattle.findUnique({ where: { id: battle.id } });
        if (!saved) throw new NotFoundException('Confronto não encontrado.');
        return { battle: presentBattle(saved), character: updatedCharacter, reward };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
    );
  }

  /**
   * Desistência (issue #30, M19): válvula de escape para batalhas travadas
   * (ver M20) — sem ela, o jogador só saía da luta com vitória ou derrota,
   * e um estado corrompido o deixava preso sem poder combater nem aceitar
   * missões. Marca DEFEAT e devolve a missão ao quadro para nova tentativa,
   * sem reembolso de energia ou recompensa.
   */
  async forfeit(userId: string) {
    return withSerializableRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const character = await tx.character.findFirst({ where: { userId } });
        if (!character) throw new NotFoundException('Personagem não encontrado.');

        const battle = await tx.combatBattle.findFirst({
          where: { characterId: character.id, status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
        });
        if (!battle) throw new NotFoundException('Não há confronto ativo.');

        const state = normalizeBattleState(battle.state);
        state.logs.push({ turn: state.turn, text: 'Você abandona o confronto e recua para se recuperar.', side: 'system' });
        if (state.mission) {
          state.logs.push({
            turn: state.turn,
            text: 'A missão continua disponível para uma nova tentativa.',
            side: 'system',
          });
        }
        state.logs = state.logs.slice(-12);

        // Virada condicional ACTIVE→DEFEAT, no mesmo padrão do act
        // (issue #23): só a primeira finalização vence; um act/forfeit
        // concorrente que já encerrou a batalha faz esta tentativa devolver
        // o resultado existente, sem tocar na missão duas vezes.
        const flipped = await tx.combatBattle.updateMany({
          where: { id: battle.id, status: 'ACTIVE' },
          data: { status: 'DEFEAT', state: state as unknown as Prisma.InputJsonValue },
        });
        if (flipped.count === 0) {
          const finished = await tx.combatBattle.findUnique({ where: { id: battle.id } });
          if (!finished) throw new NotFoundException('Confronto não encontrado.');
          return this.presentFinishedBattle(tx, finished, character);
        }

        if (state.mission) {
          await failMission(tx, character.id, state.mission.code);
        }

        const saved = await tx.combatBattle.findUnique({ where: { id: battle.id } });
        if (!saved) throw new NotFoundException('Confronto não encontrado.');
        return { battle: presentBattle(saved), character, reward: null };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
    );
  }
}

