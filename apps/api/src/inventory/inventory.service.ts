import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MAX_ENERGY, refreshEnergy } from '../character/energy';
import { withSerializableRetry } from '../combat/serializable-retry';
import { PrismaService } from '../prisma/prisma.service';
import { findItem, ITEM_CATALOGUE, ItemDefinition } from './item-catalogue';

const CATALOGUE_ORDER = new Map(ITEM_CATALOGUE.map((item, index) => [item.code, index]));

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  async overview(userId: string) {
    const found = await this.prisma.character.findFirst({ where: { userId } });
    if (!found) throw new NotFoundException('Personagem não encontrado.');

    const character = await refreshEnergy(this.prisma, found);

    const rows = await this.prisma.characterItem.findMany({
      where: { characterId: character.id },
    });

    const entries = rows
      .filter((row) => row.quantity > 0)
      .map((row) => ({ row, definition: findItem(row.itemCode) }));

    // Itens órfãos (issue #30, B8): linhas cujo código saiu do catálogo
    // eram escondidas do inventário sem deixar rastro. Registra para
    // investigação em vez de sumir silenciosamente; as linhas seguem fora
    // da resposta até o catálogo ou o dado ser corrigido.
    const orphans = entries.filter((entry) => !entry.definition);
    if (orphans.length > 0) {
      this.logger.warn(
        `Itens órfãos no inventário de ${character.id}: ${orphans.map((entry) => entry.row.itemCode).join(', ')}`,
      );
    }

    const items = entries
      .filter((entry): entry is { row: (typeof rows)[number]; definition: ItemDefinition } => Boolean(entry.definition))
      .sort((a, b) => (CATALOGUE_ORDER.get(a.row.itemCode) ?? 99) - (CATALOGUE_ORDER.get(b.row.itemCode) ?? 99))
      .map(({ row, definition }) => ({
        ...this.present(definition),
        quantity: row.quantity,
      }));

    return { energy: character.energy, maxEnergy: MAX_ENERGY, items };
  }

  async use(userId: string, itemCode: string) {
    const definition = findItem(itemCode);
    if (!definition) throw new BadRequestException('Item desconhecido.');

    // A transação roda em Serializable com retry (issue #24). Em Read
    // Committed, dois usos concorrentes liam o mesmo snapshot: dois itens
    // diferentes perdiam uma restauração, e dois usos do último item
    // passavam no `quantity < 1` e o segundo falhava com P2025 no delete.
    // Em Serializable a perdedora é abortada com P2034 e o retry a leva a
    // reler o estado fresco — sem duplo consumo e sem 500.
    return withSerializableRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const found = await tx.character.findFirst({ where: { userId } });
        if (!found) throw new NotFoundException('Personagem não encontrado.');

        const character = await refreshEnergy(tx, found);

        const row = await tx.characterItem.findUnique({
          where: { characterId_itemCode: { characterId: character.id, itemCode } },
        });

        if (!row || row.quantity < 1) {
          throw new BadRequestException(`Você não possui ${definition.name}.`);
        }

        if (!definition.effect?.energy) {
          throw new BadRequestException(`${definition.name} é um material e não pode ser consumido.`);
        }

        if (character.energy >= MAX_ENERGY) {
          throw new BadRequestException('Sua energia já está cheia; guarde o item para depois.');
        }

        const restored = Math.min(MAX_ENERGY, character.energy + definition.effect.energy) - character.energy;

        // Restauração por incremento, condicional na âncora lida — nunca
        // por valor absoluto (issues #21 e #24). O incremento parte da
        // energia que o banco tem no momento da escrita, e a âncora impede
        // que uma escrita antiga sobrescreva um gasto concorrente caso o
        // isolamento seja rebaixado no futuro.
        // O relógio de regen só avança pelo ganho real (issue #30, B8):
        // sem ganho, `energyUpdatedAt` não se move — antes, o uso zerava o
        // relógio mesmo quando nada era restaurado.
        let updated = character;
        if (restored > 0) {
          const restoredAt = new Date();
          const restoredRow = await tx.character.updateMany({
            where: { id: character.id, energyUpdatedAt: character.energyUpdatedAt },
            data: { energy: { increment: restored }, energyUpdatedAt: restoredAt },
          });

          if (restoredRow.count === 0) {
            throw new ConflictException('Sua energia mudou enquanto o item era usado; tente novamente.');
          }

          updated = { ...character, energy: character.energy + restored, energyUpdatedAt: restoredAt };
        }

        // Consumo condicional e atômico: só decrementa quando ainda há ao
        // menos uma unidade. A segunda tentativa concorrente do último item
        // encontra count 0 e recebe 409 para tentar de novo, em vez de
        // passar no `quantity < 1` e falhar com P2025 no delete. A linha
        // zerada é removida para não acumular linhas com quantidade 0.
        const consumed = await tx.characterItem.updateMany({
          where: { id: row.id, quantity: { gte: 1 } },
          data: { quantity: { decrement: 1 } },
        });

        if (consumed.count === 0) {
          throw new ConflictException('O item já foi usado por outra ação ao mesmo tempo; tente novamente.');
        }

        await tx.characterItem.deleteMany({ where: { id: row.id, quantity: 0 } });

        return {
          item: { code: definition.code, name: definition.name, remaining: Math.max(0, row.quantity - 1) },
          restored,
          character: updated,
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
    );
  }

  private present(definition: ItemDefinition) {
    return {
      code: definition.code,
      name: definition.name,
      kind: definition.kind,
      rarity: definition.rarity,
      description: definition.description,
      usable: Boolean(definition.effect?.energy),
      effect: definition.effect ?? null,
    };
  }
}
