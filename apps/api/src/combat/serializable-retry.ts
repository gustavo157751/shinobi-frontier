import { ConflictException } from '@nestjs/common';
import { CONCURRENT_ACTION_MESSAGE } from './single-active-combat';

/**
 * Escrita concorrente detectada pela guarda do débito condicional de
 * energia (`updateMany` com `energyUpdatedAt` da leitura): a linha do
 * personagem mudou entre a leitura e o débito porque outra ação
 * confirmou primeiro. Não é falta de energia — na leitura havia saldo —
 * e a transação não confirmou nada, então o tratamento é o mesmo da
 * falha de serialização: tentar de novo (a nova tentativa vê a batalha
 * já aberta ou a energia atualizada) e, se a disputa persistir, 409.
 * Sem isso, o perdedor da corrida recebia 400 de "energia insuficiente"
 * com energia sobrando (falha intermitente do CI em 20/12/2026).
 */
export class ConcurrentWriteError extends Error {
  readonly code = 'SF_CONCURRENT_WRITE';

  constructor() {
    super('Escrita concorrente na linha do personagem.');
    this.name = 'ConcurrentWriteError';
  }
}

/**
 * Verdadeiro quando o erro é uma falha de serialização do Postgres/Prisma
 * ou uma escrita concorrente equivalente: P2034, os SQLSTATEs crus 40001
 * (serialização) e 40P01 (deadlock detectado — o Postgres aborta uma das
 * transações, que pode tentar de novo) e o ConcurrentWriteError acima.
 */
export function isSerializationFailure(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  return (
    code === 'P2034' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'SF_CONCURRENT_WRITE'
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Executa `run` com retry limitado em falha de serialização (issue #23).
 *
 * Uma transação Serializable abortada não é erro de código: é concorrência
 * legítima, e a tentativa perdedora pode simplesmente tentar de novo — a
 * transação abortada não confirmou nada, então nada é creditado duas vezes.
 * Até 3 tentativas, com backoff curto (25 ms, 50 ms). Se a disputa persistir,
 * vira 409 com mensagem para tentar de novo, nunca 500.
 *
 * Qualquer erro que não seja serialização passa adiante na hora, sem retry.
 */
export async function withSerializableRetry<T>(
  run: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isSerializationFailure(error)) throw error;
      if (attempt === attempts) throw new ConflictException(CONCURRENT_ACTION_MESSAGE);
      await sleep(25 * 2 ** (attempt - 1));
    }
  }
  // Inalcançável: o laço sempre retorna ou lança.
  throw new Error('withSerializableRetry: nenhuma tentativa executada');
}

