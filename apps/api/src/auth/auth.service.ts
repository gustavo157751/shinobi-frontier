import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { AccountStatus, Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto } from './dto';
import { SESSION_DURATION_MS, normalizeEmail, toPublicAccount } from './account.util';
import { refreshEnergy } from '../character/energy';
import { AuthThrottleService } from './auth-throttle.service';
import { EmailVerificationService } from './email-verification.service';
import { PasswordResetService } from './password-reset.service';
import { SessionRevocationService } from './session-revocation.service';

export type SessionPayload = {
  sub: string;
  jti?: string;
  tv?: number;
  exp?: number;
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly verification: EmailVerificationService,
    private readonly revocation: SessionRevocationService,
    private readonly passwordReset: PasswordResetService,
    private readonly throttle?: AuthThrottleService,
  ) {}

  async register(dto: RegisterDto) {
    const email = normalizeEmail(dto.email);

    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('E-mail já cadastrado.');
    }

    if (await this.prisma.character.findUnique({ where: { name: dto.characterName } })) {
      throw new ConflictException('Nome indisponível.');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const createAccount = async () =>
      this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email,
            passwordHash,
            characters: {
              create: { name: dto.characterName, path: dto.path as any },
            },
          },
          include: { characters: true },
        });

        await tx.accountAuditEvent.create({
          data: { userId: created.id, event: 'REGISTERED' },
        });

        return created;
      });

    let user: Awaited<ReturnType<typeof createAccount>>;
    try {
      user = await createAccount();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('E-mail ou nome de personagem já cadastrado.');
      }

      throw error;
    }

    // A conta é criada sem sessão: o e-mail precisa ser confirmado antes
    // de entrar. O link é enviado (em dev, registrado no log) e pode ser
    // reenviado por POST /auth/verify/resend. Se a geração do token falhar,
    // a conta continua criada e o link pode ser pedido depois.
    let verificationEmailSent = true;
    try {
      await this.verification.requestVerification(user.id, email);
    } catch (error) {
      this.logger.warn(
        `Conta ${user.id} criada, mas não foi possível gerar o link de verificação: ` +
          `${error instanceof Error ? error.message : 'erro desconhecido'}`,
      );
      verificationEmailSent = false;
    }

    return {
      user: toPublicAccount(user),
      character: user.characters[0] ?? null,
      emailVerified: false,
      verificationEmailSent,
    };
  }

  async login(dto: LoginDto, throttleKey = '') {
    const user = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(dto.email) },
      include: { characters: true },
    });

    if (
      !user ||
      user.status !== AccountStatus.ACTIVE ||
      user.deletedAt ||
      !(await bcrypt.compare(dto.password, user.passwordHash))
    ) {
      // Falha de login: alimenta o bloqueio progressivo e, quando o usuário
      // existe, registra LOGIN_FAILED para auditoria (sem guardar a senha).
      // A mensagem continua genérica e não revela se o e-mail existe.
      this.throttle?.recordFailure(throttleKey);
      if (user) await this.auditLoginFailed(user.id);
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    // Senha correta, e-mail ainda não confirmado: sem sessão e sem atualizar
    // lastLoginAt — a conta só entra depois da verificação.
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException('Confirme seu e-mail antes de entrar no mundo.');
    }

    const loggedInAt = new Date();

    const account = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: loggedInAt },
        select: {
          id: true,
          status: true,
          emailVerifiedAt: true,
          lastLoginAt: true,
          createdAt: true,
        },
      });

      await tx.accountAuditEvent.create({
        data: { userId: user.id, event: 'LOGIN_SUCCEEDED' },
      });

      return updated;
    });

    this.throttle?.recordSuccess(throttleKey);

    return {
      // `jti` identifica esta sessão para revogação no logout; `tv` é a
      // versão do token da conta, invalidada na troca/redefinição de senha.
      accessToken: this.jwt.sign({ sub: user.id, jti: randomUUID(), tv: user.tokenVersion ?? 0 }),
      user: toPublicAccount(account),
      character: user.characters[0] ? await refreshEnergy(this.prisma, user.characters[0]) : null,
    };
  }

  async current(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        status: true,
        emailVerifiedAt: true,
        lastLoginAt: true,
        createdAt: true,
        deletedAt: true,
        characters: { take: 1 },
      },
    });

    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt || !user.emailVerifiedAt) {
      throw new UnauthorizedException('Sua conta não está disponível.');
    }

    return {
      user: toPublicAccount(user),
      character: user.characters[0] ? await refreshEnergy(this.prisma, user.characters[0]) : null,
    };
  }

  /**
   * Decodifica o token da sessão sem verificar a assinatura — usado só
   * para o logout, que nunca falha: um token inválido é tratado como
   * sessão já encerrada. A verificação de verdade acontece no guard.
   */
  decodeSession(token: string): SessionPayload | null {
    try {
      const payload = this.jwt.decode<{ sub?: unknown; jti?: unknown; tv?: unknown; exp?: unknown }>(token);
      if (!payload || typeof payload !== 'object') return null;
      return {
        sub: typeof payload.sub === 'string' ? payload.sub : undefined,
        jti: typeof payload.jti === 'string' ? payload.jti : undefined,
        tv: typeof payload.tv === 'number' ? payload.tv : undefined,
        exp: typeof payload.exp === 'number' ? payload.exp : undefined,
      };
    } catch {
      return null;
    }
  }

  /**
   * Valida uma sessão para o gateway `/game`: as mesmas checagens do
   * `JwtAuthGuard` (HTTP) — o token não pode estar na denylist, a versão
   * do token precisa ser a atual da conta, a conta precisa estar ativa e
   * com e-mail confirmado, sem exclusão. Sessões antigas, emitidas antes
   * do `jti` existir, passam com `tv` 0 — e caem assim que a senha muda
   * ou o usuário sai em outro dispositivo.
   */
  async validateSession(userId: string, jti?: string, tv?: number): Promise<boolean> {
    if (jti && (await this.revocation.isRevoked(jti))) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tokenVersion: true, status: true, deletedAt: true, emailVerifiedAt: true },
    });
    if (!user) return false;
    if (user.status !== AccountStatus.ACTIVE || user.deletedAt || !user.emailVerifiedAt) return false;
    return (tv ?? 0) === (user.tokenVersion ?? 0);
  }

  /**
   * Encerra a sessão: revoga o token atual na denylist até ele expirar e
   * registra LOGOUT na auditoria. Melhor esforço — o logout no controller
   * nunca falha por causa disto.
   */
  async logout(userId?: string, jti?: string, exp?: number): Promise<void> {
    if (jti) {
      const ttlMs = typeof exp === 'number' ? exp * 1000 - Date.now() : SESSION_DURATION_MS;
      await this.revocation.revoke(jti, ttlMs);
    }
    if (!userId) return;
    try {
      await this.prisma.accountAuditEvent.create({ data: { userId, event: 'LOGOUT' } });
    } catch {
      // Auditoria é melhor esforço; o logout já foi decidido.
    }
  }

  /**
   * Troca a senha da conta autenticada. Exige a senha atual e uma senha
   * nova diferente. Invalida todas as sessões (tokenVersion +1) e revoga
   * também o token atual — depois da troca, é preciso entrar novamente.
   */
  async changePassword(userId: string, dto: ChangePasswordDto, currentJti?: string, currentTokenExp?: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt) {
      throw new UnauthorizedException('Sua conta não está disponível.');
    }
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Senha atual incorreta.');
    }
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) {
      throw new BadRequestException('A nova senha deve ser diferente da atual.');
    }
    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, tokenVersion: { increment: 1 } },
      });
      await tx.accountAuditEvent.create({ data: { userId, event: 'PASSWORD_CHANGED' } });
    });
    if (currentJti) {
      const ttlMs =
        typeof currentTokenExp === 'number' ? currentTokenExp * 1000 - Date.now() : SESSION_DURATION_MS;
      await this.revocation.revoke(currentJti, ttlMs);
    }
    return { ok: true };
  }

  /** Pede o link de redefinição de senha. Resposta sempre sucesso (sem enumeração). */
  async requestPasswordReset(email: string): Promise<void> {
    await this.passwordReset.requestReset(normalizeEmail(email));
  }

  /** Confirma o link de redefinição e troca a senha, invalidando as sessões. */
  async confirmPasswordReset(dto: ResetPasswordDto) {
    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    return this.passwordReset.resetPassword(dto.token, passwordHash);
  }

  /**
   * Registra a falha de login na trilha de auditoria. Nunca pode mascarar
   * a resposta 401, então qualquer erro aqui é engolido.
   */
  private async auditLoginFailed(userId: string): Promise<void> {
    try {
      await this.prisma.accountAuditEvent.create({
        data: { userId, event: 'LOGIN_FAILED' },
      });
    } catch {
      // Auditoria é melhor esforço; o login negado já foi decidido.
    }
  }
}
