import { createHash, randomBytes } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { AccountStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from './account.util';
import { VERIFICATION_MAILER, VerificationMailer } from './mailer';

/** Validade do link de verificação: 24 h, uso único. */
export const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** Tempo mínimo entre reenvios para o mesmo e-mail (além do rate limit HTTP). */
export const RESEND_COOLDOWN_MS = 60_000;
/** Máximo de reenvios por e-mail em uma hora (além do rate limit HTTP). */
export const RESEND_MAX_PER_HOUR = 5;
const RESEND_WINDOW_MS = 60 * 60 * 1000;

export function hashVerificationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function verificationUrl(token: string): string {
  const origin = new URL(process.env.WEB_ORIGIN ?? 'http://localhost:5173').origin;
  return `${origin}/verify-email?token=${token}`;
}

/**
 * Verificação de e-mail (issue #19).
 *
 * O token é aleatório (32 bytes), vale 24 h e só existe no banco como hash
 * SHA-256 — vazar o banco não permite verificar e-mails. Cada novo token
 * invalida os pendentes anteriores, e a confirmação é de uso único: a
 * marcação de `usedAt` é feita com `updateMany` condicional, então duas
 * confirmações simultâneas com o mesmo link só confirmam uma vez.
 */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);
  /** Últimos reenvios por e-mail normalizado: proteção extra além do guard HTTP. */
  private readonly resends = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(VERIFICATION_MAILER) private readonly mailer: VerificationMailer,
  ) {}

  /**
   * Cria um token novo para o usuário e envia o link. Melhor esforço: uma
   * falha no envio não desfaz o registro — o link pode ser reenviado.
   */
  async requestVerification(userId: string, email: string): Promise<void> {
    const { token } = await this.issueToken(userId);
    try {
      await this.mailer.sendVerificationEmail({ to: email, verifyUrl: verificationUrl(token) });
    } catch (error) {
      this.logger.error(
        `Falha ao enviar e-mail de verificação para o usuário ${userId}: ` +
          `${error instanceof Error ? error.message : 'erro desconhecido'}`,
      );
    }
  }

  /**
   * Gera um token de uso único e o grava apenas como hash. Retorna o token
   * em claro para quem vai enviá-lo (o remetente) — nunca devolvido em
   * resposta HTTP.
   */
  async issueToken(userId: string, now = Date.now()): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(now + VERIFICATION_TOKEN_TTL_MS);
    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.deleteMany({ where: { userId, usedAt: null } });
      await tx.emailVerificationToken.create({
        data: { userId, tokenHash: hashVerificationToken(token), expiresAt },
      });
    });
    return { token, expiresAt };
  }

  /** Confirma o e-mail com o token do link. Sem sessão: depois é preciso entrar. */
  async verifyToken(rawToken: string): Promise<{ userId: string }> {
    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash: hashVerificationToken(rawToken) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Link de verificação inválido ou expirado.');
    }
    const user = record.user;
    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt || user.emailVerifiedAt) {
      // Já verificado, suspenso ou removido: a resposta é a mesma, sem vazar o motivo.
      throw new UnauthorizedException('Link de verificação inválido ou expirado.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count === 0) {
        throw new UnauthorizedException('Link de verificação inválido ou expirado.');
      }
      await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now } });
      await tx.accountAuditEvent.create({ data: { userId: user.id, event: 'EMAIL_VERIFIED' } });
    });
    return { userId: user.id };
  }

  /**
   * Reenvio sem enumeração: para e-mail inexistente, já verificado ou de
   * conta indisponível, responde sucesso sem fazer nada — e sem revelar
   * qual foi o caso.
   */
  async resendVerification(email: string, now = Date.now()): Promise<void> {
    const normalized = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({ where: { email: normalized } });
    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt || user.emailVerifiedAt) {
      return;
    }
    if (!this.resendAllowed(normalized, now)) return;
    await this.requestVerification(user.id, normalized);
  }

  private resendAllowed(email: string, now: number): boolean {
    const timestamps = (this.resends.get(email) ?? []).filter((at) => at > now - RESEND_WINDOW_MS);
    if (timestamps.length >= RESEND_MAX_PER_HOUR) {
      this.resends.set(email, timestamps);
      return false;
    }
    if (timestamps.length > 0 && timestamps[timestamps.length - 1] > now - RESEND_COOLDOWN_MS) {
      this.resends.set(email, timestamps);
      return false;
    }
    timestamps.push(now);
    this.resends.set(email, timestamps);
    return true;
  }
}
