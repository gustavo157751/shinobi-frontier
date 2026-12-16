/**
 * Balanceamento do combate (issue #30, M23) — pacote simples decidido pelo
 * Gustavo em 2026-12-16.
 *
 * Antes, a técnica (`22 + intelligence*2 + level*3`, custo de 25 de chakra)
 * crescia +5/nível e era ultrapassada pelo golpe (`12 + strength*2 +
 * level*2`, que ainda recupera 5 de chakra), que cresce +6/nível: a partir
 * do nível ~13 a técnica causava menos dano que o golpe e virava armadilha
 * de recurso. E a agilidade subia de nível sem entrar em nenhuma fórmula.
 *
 * Agora:
 * - Técnica: `12 + intelligence*3 + level*3` — mesmo dano no nível 1 (45,
 *   base 10), crescimento de +6/nível igual ao do golpe e sempre 11 pontos
 *   acima dele, sem cruzamento. O custo continua 25 de chakra: o spam de
 *   técnica enquanto houver chakra foi aceito por enquanto (decisão do
 *   Gustavo); um freio real de chakra fica para um rebalanceamento futuro.
 * - Agilidade vira chance de crítico: `agility * 0,3%`, com teto de 20%,
 *   dano multiplicado por 1,5. Vale para golpe e técnica.
 *
 * As funções são puras e o sorteio entra como parâmetro (`roll` em [0, 1)):
 * o servidor é a fonte da verdade do crítico e os testes controlam o
 * resultado sem depender de aleatoriedade.
 */

/** Custo de chakra da técnica — inalterado no pacote simples do M23. */
export const TECHNIQUE_CHAKRA_COST = 25;

/** Chakra recuperado ao usar o golpe. */
export const STRIKE_CHAKRA_RECOVERY = 5;

/** Chance de crítico por ponto de agilidade: 0,3%. */
export const CRITICAL_CHANCE_PER_AGILITY = 0.003;

/** Teto da chance de crítico: 20%. */
export const CRITICAL_CHANCE_CAP = 0.2;

/** Multiplicador de dano de um acerto crítico. */
export const CRITICAL_DAMAGE_MULTIPLIER = 1.5;

/** Dano do golpe, já com o bônus de formação/talentos. */
export function strikeDamage(input: { strength: number; level: number; damageBonus?: number }): number {
  return 12 + input.strength * 2 + input.level * 2 + (input.damageBonus ?? 0);
}

/** Dano da técnica, já com o bônus de formação/talentos. */
export function techniqueDamage(input: { intelligence: number; level: number; techniqueBonus?: number }): number {
  return 12 + input.intelligence * 3 + input.level * 3 + (input.techniqueBonus ?? 0);
}

/** Chance de crítico da agilidade, entre 0 e o teto de 20%. */
export function criticalChance(agility: number): number {
  if (!Number.isFinite(agility) || agility <= 0) return 0;
  return Math.min(CRITICAL_CHANCE_CAP, agility * CRITICAL_CHANCE_PER_AGILITY);
}

export type CriticalResult = { damage: number; critical: boolean };

/**
 * Aplica o crítico sobre o dano já calculado (bônus de formação/talentos
 * inclusos): se o sorteio cair dentro da chance, o dano final é
 * `floor(dano * 1,5)` — arredondamento para baixo, consistente com o resto
 * do combate, que trabalha com inteiros.
 */
export function applyCritical(damage: number, agility: number, roll: number): CriticalResult {
  const critical = roll < criticalChance(agility);
  return {
    damage: critical ? Math.floor(damage * CRITICAL_DAMAGE_MULTIPLIER) : damage,
    critical,
  };
}
