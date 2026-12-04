/**
 * Energia é o recurso que limita treinos e missões. Ela regenera de forma
 * preguiçosa (1 ponto por minuto) sempre que o personagem é lido, sem depender
 * de job ou cron: o intervalo é calculado a partir de `energyUpdatedAt`.
 */


export const MAX_ENERGY = 100;

export const ENERGY_REGEN_INTERVAL_MS = 60_000;


export type EnergyState = {
  energy: number;
  energyUpdatedAt: Date;
};


export type EnergyTick = {
  energy: number;
  energyUpdatedAt: Date;
  gained: number;
};


export function regenerateEnergy(
  energy: number,
  energyUpdatedAt: Date,
  now = new Date(),
): EnergyTick {
  const currentEnergy = Number.isFinite(energy) ? energy : MAX_ENERGY;

  const anchor = energyUpdatedAt instanceof Date ? energyUpdatedAt : new Date(energyUpdatedAt ?? now);

  if (currentEnergy >= MAX_ENERGY) {
    return { energy: currentEnergy, energyUpdatedAt: anchor, gained: 0 };
  }

  const elapsed = now.getTime() - anchor.getTime();

  if (elapsed < ENERGY_REGEN_INTERVAL_MS) {
    return { energy: currentEnergy, energyUpdatedAt: anchor, gained: 0 };
  }

  const gained = Math.floor(elapsed / ENERGY_REGEN_INTERVAL_MS);

  const next = Math.min(MAX_ENERGY, currentEnergy + gained);

  // Ao encher, o excedente é descartado; senão preserva a fração do minuto.
  const nextAnchor = next >= MAX_ENERGY
    ? now
    : new Date(anchor.getTime() + (next - currentEnergy) * ENERGY_REGEN_INTERVAL_MS);

  return { energy: next, energyUpdatedAt: nextAnchor, gained: next - currentEnergy };
}


type CharacterEnergyWriter<T> = {
  character: {
    /**
     * Escrita condicional: só persiste quando a linha ainda tem a âncora
     * (`energyUpdatedAt`) que o chamador leu. Qualquer gasto ou regeneração
     * concorrente move a âncora e faz o `count` voltar 0, em vez de deixar
     * uma escrita antiga sobrescrever o valor novo (lost update).
     */
    updateMany(args: {
      where: { id: string; energyUpdatedAt: Date };
      data: { energy: number; energyUpdatedAt: Date };
    }): Promise<{ count: number }>;
    findUnique(args: { where: { id: string } }): Promise<T | null>;
  };
};


/**
 * Aplica a regeneração pendente e devolve o personagem atualizado. Só escreve
 * no banco quando há ganho, para não transformar leitura em escrita à toa.
 *
 * A escrita é condicional na âncora `energyUpdatedAt` lida: se outro fluxo
 * gastou energia (ou já regenerou) entre a leitura e a escrita, o `count`
 * volta 0 e o estado fresco é relido — nunca é sobrescrito pelo snapshot
 * antigo. Sem isso, um `overview` concorrente com um `accept` ressuscitava
 * a energia já gasta: overview lia 50 (+30 pendentes), o accept completava
 * (50 → 80 via regen, −12 → 68) e o `refreshEnergy` do overview gravava 80
 * por cima dos 68.
 */
export async function refreshEnergy<T extends EnergyState & { id: string }>(
  client: CharacterEnergyWriter<T>,
  character: T,
  now = new Date(),
): Promise<T> {
  const tick = regenerateEnergy(character.energy, character.energyUpdatedAt, now);
  if (tick.gained === 0) return character;

  const anchor =
    character.energyUpdatedAt instanceof Date
      ? character.energyUpdatedAt
      : new Date(character.energyUpdatedAt ?? now);

  const written = await client.character.updateMany({
    where: { id: character.id, energyUpdatedAt: anchor },
    data: { energy: tick.energy, energyUpdatedAt: tick.energyUpdatedAt },
  });

  if (written.count === 1) {
    return { ...character, energy: tick.energy, energyUpdatedAt: tick.energyUpdatedAt };
  }

  // Outra escrita venceu a corrida (gasto ou regeneração): o valor no banco
  // já é mais novo que este snapshot. Devolve o estado fresco em vez de
  // gravar por cima dele; os gastos que usam este retorno fazem a própria
  // escrita condicional e falham com segurança se a linha tiver mudado.
  const fresh = await client.character.findUnique({ where: { id: character.id } });
  return fresh ?? { ...character, energy: tick.energy, energyUpdatedAt: tick.energyUpdatedAt };
}
