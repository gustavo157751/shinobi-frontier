import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AccountStatus, Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './dto';
import { normalizeEmail, toPublicAccount } from './account.util';
import { refreshEnergy } from '../character/energy';
import { AuthThrottleService } from './auth-throttle.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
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

    try {
      const user = await this.prisma.$transaction(async (tx) => {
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

      return this.issue(user, user.characters[0] ?? null);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('E-mail ou nome de personagem já cadastrado.');
      }

      throw error;
    }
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
      accessToken: this.jwt.sign({ sub: user.id }),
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

    if (!user || user.status !== AccountStatus.ACTIVE || user.deletedAt) {
      throw new UnauthorizedException('Sua conta não está disponível.');
    }

    return {
      user: toPublicAccount(user),
      character: user.characters[0] ? await refreshEnergy(this.prisma, user.characters[0]) : null,
    };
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

  private issue(user: {
    id: string;
    status: AccountStatus;
    emailVerifiedAt: Date | null;
    lastLoginAt: Date | null;
    createdAt: Date;
    characters: unknown[];
  }, character: unknown) {
    return {
      accessToken: this.jwt.sign({ sub: user.id }),
      user: toPublicAccount(user),
      character,
    };
  }
}
