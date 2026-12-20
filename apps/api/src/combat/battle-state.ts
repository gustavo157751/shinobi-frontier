import { Prisma } from '@prisma/client';
import { FormationBonus } from '../roster/formation';

export type BattleLog = {
  turn: number;
  text: string;
  side: 'player' | 'enemy' | 'system';
  /** Presente só em acertos críticos do jogador (M23); a interface pode destacar. */
  critical?: boolean;
};

export type BattleTeam = {
  power: number;
  damageBonus: number;
  techniqueBonus: number;
  guardChakra: number;
  damageReduction: number;
};

export type BattleEncounter = {
  code: string;
  name: string;
  level: number;
  maxHp: number;
  /** Dano base do contra-ataque; missões podem ajustar por encontro. */
  attack: number;
};

export type BattleMission = { code: string; name: string };

export type BattleState = {
  enemy: BattleEncounter & { hp: number };
  player: { hp: number; maxHp: number; chakra: number; maxChakra: number };
  turn: number;
  logs: BattleLog[];
  /** Congelado no início do confronto: mudar a formação não altera a luta em curso. */
  team?: BattleTeam;
  /** Presente apenas em confrontos de missão; define a recompensa ao vencer. */
  mission?: BattleMission;
};

export const NO_TEAM: BattleTeam = {
  power: 0,
  damageBonus: 0,
  techniqueBonus: 0,
  guardChakra: 0,
  damageReduction: 0,
};

export function describeTeam(team: BattleTeam): string {
  if (team.power <= 0) return 'Você luta sozinho; recrute ninjas para somar poder.';
  return `Sua formação soma ${team.power} de poder e entra no confronto com você.`;
}

export function battleTeam(team: FormationBonus): BattleTeam {
  return {
    power: team.power,
    damageBonus: team.damageBonus,
    techniqueBonus: team.techniqueBonus,
    guardChakra: team.guardChakra,
    damageReduction: team.damageReduction,
  };
}

/** Monta o estado inicial de qualquer confronto (treino ou missão). */
export function buildBattleState(input: {
  character: { level: number; vitality: number; intelligence: number };
  team: FormationBonus;
  encounter: BattleEncounter;
  intro: string;
  mission?: BattleMission;
}): BattleState {
  const maxHp = input.character.vitality * 12 + input.team.maxHp;
  const maxChakra = 40 + input.character.intelligence * 8 + input.team.maxChakra;
  const state: BattleState = {
    enemy: {
      code: input.encounter.code,
      name: input.encounter.name,
      level: input.encounter.level,
      hp: input.encounter.maxHp,
      maxHp: input.encounter.maxHp,
      attack: input.encounter.attack,
    },
    player: { hp: maxHp, maxHp, chakra: maxChakra, maxChakra },
    turn: 1,
    logs: [
      { turn: 1, text: input.intro, side: 'system' },
      { turn: 1, text: describeTeam(input.team), side: 'system' },
    ],
    team: battleTeam(input.team),
  };
  if (input.mission) state.mission = input.mission;
  return state;
}


/** Número finito ou o fallback quando o valor é ausente, NaN ou infinito. */
function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Normaliza um estado de batalha lido do banco (issue #30, M20).
 *
 * O `act()` confiava no JSON da batalha com um cast direto: se `state.logs`
 * faltasse, o `push` lançava e a batalha ficava ACTIVE para sempre; se
 * `enemy.hp` faltasse, o dano virava NaN. Aqui todo campo ausente ou
 * malformado é reparado com um valor seguro — o estado reparado é o que o
 * `act()` e o `forfeit()` usam e regravam, então batalhas antigas se
 * consertam sozinhas na próxima leitura.
 */
export function normalizeBattleState(raw: unknown): BattleState {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const enemy = (typeof input.enemy === 'object' && input.enemy !== null ? input.enemy : {}) as Record<
    string,
    unknown
  >;
  const player = (typeof input.player === 'object' && input.player !== null ? input.player : {}) as Record<
    string,
    unknown
  >;
  const team = (typeof input.team === 'object' && input.team !== null ? input.team : {}) as Record<string, unknown>;
  const mission = (typeof input.mission === 'object' && input.mission !== null ? input.mission : null) as Record<
    string,
    unknown
  > | null;

  const maxHp = Math.max(1, Math.floor(finiteNumber(enemy.maxHp, 1)));
  const maxPlayerHp = Math.max(1, Math.floor(finiteNumber(player.maxHp, 1)));
  const maxChakra = Math.max(0, Math.floor(finiteNumber(player.maxChakra, 0)));

  const logs: BattleLog[] = (Array.isArray(input.logs) ? input.logs : [])
    .filter(
      (entry): entry is BattleLog =>
        typeof entry === 'object'
        && entry !== null
        && Number.isFinite((entry as { turn?: unknown }).turn)
        && typeof (entry as { text?: unknown }).text === 'string'
        && ['player', 'enemy', 'system'].includes((entry as { side?: unknown }).side as string),
    )
    // Só os campos conhecidos sobrevivem; `critical` só entra quando é
    // literalmente true (M23) — estados antigos sem o campo passam iguais.
    .map((entry) => ({
      turn: entry.turn,
      text: entry.text,
      side: entry.side,
      ...(entry.critical === true ? { critical: true } : {}),
    }))
    .slice(-12);

  // O bônus da formação é opcional em estados antigos; sem ele, o bônus
  // fica zerado em vez de quebrar o cálculo do turno.
  const teamFields = ['power', 'damageBonus', 'techniqueBonus', 'guardChakra', 'damageReduction'] as const;
  const validTeam = teamFields.every((field) => Number.isFinite(team[field] as number));
  const battleTeam: BattleTeam = validTeam
    ? {
        power: team.power as number,
        damageBonus: team.damageBonus as number,
        techniqueBonus: team.techniqueBonus as number,
        guardChakra: team.guardChakra as number,
        damageReduction: clamp(team.damageReduction as number, 0, 1),
      }
    : NO_TEAM;

  const state: BattleState = {
    enemy: {
      code: typeof enemy.code === 'string' && enemy.code ? enemy.code : 'UNKNOWN',
      name: typeof enemy.name === 'string' && enemy.name ? enemy.name : 'Inimigo desconhecido',
      level: Math.max(1, Math.floor(finiteNumber(enemy.level, 1))),
      maxHp,
      hp: clamp(Math.floor(finiteNumber(enemy.hp, maxHp)), 0, maxHp),
      attack: Math.max(0, finiteNumber(enemy.attack, 8)),
    },
    player: {
      hp: clamp(Math.floor(finiteNumber(player.hp, maxPlayerHp)), 0, maxPlayerHp),
      maxHp: maxPlayerHp,
      chakra: clamp(Math.floor(finiteNumber(player.chakra, maxChakra)), 0, maxChakra),
      maxChakra,
    },
    turn: Math.max(1, Math.floor(finiteNumber(input.turn, 1))),
    logs,
    team: battleTeam,
  };

  if (mission && typeof mission.code === 'string' && mission.code && typeof mission.name === 'string' && mission.name) {
    state.mission = { code: mission.code, name: mission.name };
  }

  return state;
}

export function presentBattle(battle: {
  id: string;
  status: string;
  state: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: battle.id,
    status: battle.status,
    // O estado passa pela normalização do M20: batalhas antigas ou
    // corrompidas chegam à interface já reparadas, nunca malformadas.
    state: normalizeBattleState(battle.state),
    createdAt: battle.createdAt,
    updatedAt: battle.updatedAt,
  };
}
