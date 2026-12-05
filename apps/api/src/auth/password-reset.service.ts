import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { AccountStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail, type AuditContext } from './account.util';
import { PASSWORD_RESET_MAILER, PasswordResetMailer } from './mailer';
import { resolveWebOrigin } from '../config/env';

/** Validade do link de redefinição: 1 h, uso único. */
export const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

export function hashPasswordResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function resetPasswordUrl(token: string): string {
  const origin = resolveWebOrigin();
  return `${origin}/reset-password?token=${token}`;
}

/**
 * Redefinição de senha (issue #20), no mesmo padrão da verificação de
 * e-mail (issue #19): token aleatório (32 bytes), vale 1 h, uso único e só
 * existe no banco como hash SHA-256 — vazar o banco não permite redefinir
 * senhas. A confirmação troca a senha e incrementa `tokenVersion`, o que
 * invalida todas as sessões do usuário de uma vez.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PASSWORD_RESET_MAILER) private readonly mailer: PasswordResetMailer,
  ) {}

  /**
   * Pede o link de redefinição. Sem enumeração: para e-mail inexistente,
   * suspenso ou removido, não faz nada — e a resposta HTTP é sucesso sempre.
   */
  async requestReset(email: string): Promise<void> {
    const normalized = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({ where: { email: normalized } });
    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt) return;
    const { token } = await this.issueToken(user.id);
    try {
      await this.mailer.sendPasswordResetEmail({ to: normalized, resetUrl: resetPasswordUrl(token) });
    } catch (error) {
      this.logger.error(
        `Falha ao enviar e-mail de redefinição de senha para o usuário ${user.id}: ` +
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
    const expiresAt = new Date(now + PASSWORD_RESET_TOKEN_TTL_MS);
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({ where: { userId, usedAt: null } });
      await tx.passwordResetToken.create({
        data: { userId, tokenHash: hashPasswordResetToken(token), expiresAt },
      });
    });
    return { token, expiresAt };
  }

  /**
   * Confirma o token e troca a senha, invalidando todas as sessões. A
   * marcação de uso único é feita com `updateMany` condicional, então duas
   * confirmações simultâneas com o mesmo link só trocam a senha uma vez.
   * O evento PASSWORD_RESET passa a registrar IP/UA (issue #30, M10).
   */
  async resetPassword(rawToken: string, newPasswordHash: string, now = Date.now(), audit: AuditContext = {}): Promise<{ userId: string }> {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashPasswordResetToken(rawToken) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt.getTime() <= now) {
      throw new UnauthorizedException('Link de redefinição inválido ou expirado.');
    }
    const user = record.user;
    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt) {
      throw new UnauthorizedException('Link de redefinição inválido ou expirado.');
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date(now) },
      });
      if (claimed.count === 0) {
        throw new UnauthorizedException('Link de redefinição inválido ou expirado.');
      }
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: newPasswordHash, tokenVersion: { increment: 1 } },
      });
      const auditData: { userId: string; event: string; ipAddress?: string; userAgent?: string; detail?: string } = { userId: user.id, event: 'PASSWORD_RESET' };
      if (audit.ipAddress) auditData.ipAddress = audit.ipAddress;
      if (audit.userAgent) auditData.userAgent = audit.userAgent;
      if (audit.detail) auditData.detail = audit.detail;
      await tx.accountAuditEvent.create({ data: auditData });
    });
    return { userId: user.id };
  }
}
