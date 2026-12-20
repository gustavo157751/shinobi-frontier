import { ConflictException } from '@nestjs/common';

/**
 * Um só confronto ativo por personagem (issue #22).
 *
 * A garantia vive no banco: índice único parcial
 * `CombatBattle_characterId_active_key` em (characterId)
 * WHERE status = 'ACTIVE' (migration 20261204000002_single_active_combat).
 * O `findFirst` em `start`/`accept` continua existindo para o caminho comum,
 * mas quando duas requisições passam por ele ao mesmo tempo, é o banco que
 * impede a segunda batalha — e a transação inteira é desfeita, então nem a
 * energia nem a missão da tentativa perdedora são gastas ou marcadas.
 *
 * Numa corrida, o perdedor pode falhar de dois jeitos, e os dois viram 409:
 * - P2002 (violação de unique): o `create` da batalha — ou o `upsert` do
 *   registro da missão, quando as duas tentativas aceitam a mesma missão —
 *   bateu no índice. É o próprio confronto duplicado.
 * - P2034 (falha de serialização): `start`/`accept` rodam em Serializable e
 *   as duas tentativas atualizam a mesma linha de `Character` (gasto de
 *   energia). O Postgres aborta a segunda antes mesmo do `create`; não é
 *   erro de código, é concorrência, e o cliente pode tentar de novo — quando
 *   tentar, vai ver o confronto ativo e receber o 409 do caminho comum.
 *   O mesmo abort pode chegar com o SQLSTATE cru do Postgres (`40001`)
 *   dependendo de como o driver adapter expõe o erro — é o mesmo conflito
 *   e recebe o mesmo 409, nunca 500 (ver `isSerializationFailure`).
 * - `40P01` (deadlock detectado): o Postgres aborta uma das transações
 *   em disputa; como o abort de serialização, é concorrência, não erro
 *   de código — retry e, persistindo, 409.
 * - `SF_CONCURRENT_WRITE`: a guarda do débito condicional de energia
 *   detectou que a linha do personagem mudou entre a leitura e o débito
 *   (outra ação confirmou primeiro). Também é concorrência — nunca o
 *   400 de energia insuficiente, pois na leitura havia saldo.
 */
export const ACTIVE_COMBAT_CONFLICT_MESSAGE =
  'Você já tem um confronto ativo. Termine-o antes de começar outro.';

export const CONCURRENT_ACTION_MESSAGE =
  'Outra ação foi processada ao mesmo tempo. Tente novamente.';

/** Verdadeiro quando o erro é um conflito de concorrência ao abrir confronto. */
export function isActiveCombatConflict(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  return (
    code === 'P2002' ||
    code === 'P2034' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'SF_CONCURRENT_WRITE'
  );
}

/**
 * Converte o conflito de concorrência em 409 com mensagem clara, sem vazar
 * detalhe interno; qualquer outro erro passa adiante sem alteração. Feito
 * para usar como `.catch(mapActiveCombatConflict)` na transação de
 * `start`/`accept`.
 */
export function mapActiveCombatConflict(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === 'P2002') throw new ConflictException(ACTIVE_COMBAT_CONFLICT_MESSAGE);
  if (
    code === 'P2034' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'SF_CONCURRENT_WRITE'
  ) {
    throw new ConflictException(CONCURRENT_ACTION_MESSAGE);
  }
  throw error;
}

