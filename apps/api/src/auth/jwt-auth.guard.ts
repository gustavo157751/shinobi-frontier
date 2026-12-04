import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AccountStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { readSessionCookie } from './account.util';
import { JWT_ALGORITHM } from './jwt-secret';
import { SessionRevocationService } from './session-revocation.service';

export interface AuthenticatedRequest {
  headers: { cookie?: string };
  user: { sub: string; jti?: string; tv?: number; exp?: number };
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly revocation: SessionRevocationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = readSessionCookie(request.headers.cookie);
    if (!token) throw new UnauthorizedException('Entre na sua conta para continuar.');

    let payload: { sub: string; jti?: string; tv?: number; exp?: number };
    try {
      payload = await this.jwt.verifyAsync<{ sub: string; jti?: string; tv?: number; exp?: number }>(token, {
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    }

    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    }
    // Token revogado no logout (denylist) não entra, mesmo antes de expirar.
    if (payload.jti && (await this.revocation.isRevoked(payload.jti))) {
      throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    }
    const account = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { status: true, deletedAt: true, emailVerifiedAt: true, tokenVersion: true },
    });
    if (!account || account.status !== AccountStatus.ACTIVE || account.deletedAt) {
      throw new UnauthorizedException('Sua conta não está disponível.');
    }
    // Troca ou redefinição de senha invalida todas as sessões: a versão do
    // token precisa ser a atual da conta. Tokens antigos, sem `tv`, valem
    // como versão 0 — e caem na primeira troca de senha.
    if ((payload.tv ?? 0) !== (account.tokenVersion ?? 0)) {
      throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    }
    // Sessões de antes da verificação (válidas por até 2h) também ficam
    // bloqueadas aqui: sem e-mail confirmado, nenhuma rota protegida abre.
    if (!account.emailVerifiedAt) {
      throw new UnauthorizedException('Confirme seu e-mail para continuar.');
    }

    request.user = { sub: payload.sub, jti: payload.jti, tv: payload.tv, exp: payload.exp };
    return true;
  }
}
