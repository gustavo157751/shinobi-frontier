import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  normalizeEmail,
  readSessionCookie,
  sessionCookieName,
  sessionCookieOptions,
  type AuditContext,
} from './account.util';
import { AuthThrottle, AuthThrottleGuard, ClientRequest, requestClientIp, requestUserAgent } from './auth-throttle.guard';
import { authThrottleKey } from './auth-throttle.service';
import {
  ChangePasswordDto,
  LoginDto,
  RegisterDto,
  RequestPasswordResetDto,
  ResetPasswordDto,
  ResendVerificationDto,
  VerifyEmailDto,
} from './dto';
import { AuthenticatedRequest, JwtAuthGuard } from './jwt-auth.guard';
import { EmailVerificationService } from './email-verification.service';
import { TrustedFrontendGuard } from './trusted-frontend.guard';

type AuthResponse = {
  accessToken: string;
  user: unknown;
  character: unknown;
};

type SessionResponse = {
  cookie(name: string, value: string, options: ReturnType<typeof sessionCookieOptions>): unknown;
  clearCookie(name: string, options: Omit<ReturnType<typeof sessionCookieOptions>, 'maxAge'>): unknown;
};

@Controller('auth')
@UseGuards(TrustedFrontendGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly verification: EmailVerificationService,
  ) {}

  /**
   * Contexto de auditoria da requisição (issue #30, M10): IP e user-agent
   * para os eventos de auth. Sem IP conhecido, o campo fica ausente.
   */
  private auditOf(request: ClientRequest): AuditContext {
    const ip = requestClientIp(request);
    const userAgent = requestUserAgent(request);
    return {
      ...(ip !== 'unknown' ? { ipAddress: ip } : {}),
      ...(userAgent ? { userAgent } : {}),
    };
  }

  @Post('register')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('register')
  async register(@Body() dto: RegisterDto, @Req() request: ClientRequest) {
    // Sem cookie de sessão: a conta só entra depois de confirmar o e-mail.
    return this.auth.register(dto, this.auditOf(request));
  }

  @Post('login')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('login')
  async login(
    @Body() dto: LoginDto,
    @Req() request: ClientRequest,
    @Res({ passthrough: true }) response: SessionResponse,
  ) {
    const key = authThrottleKey('login', requestClientIp(request), normalizeEmail(dto.email));
    return this.setSessionCookie(response, await this.auth.login(dto, key, this.auditOf(request)));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  current(@Req() request: AuthenticatedRequest) {
    return this.auth.current(request.user.sub);
  }

  /**
   * Encerra a sessão de verdade: o token atual entra na denylist e o
   * cookie é limpo. Nunca falha — sem cookie ou com token inválido ou
   * expirado, só o cookie é limpo.
   */
  @Post('logout')
  async logout(
    @Req() request: ClientRequest,
    @Res({ passthrough: true }) response: SessionResponse,
  ) {
    const { maxAge: _maxAge, ...cookieOptions } = sessionCookieOptions();
    response.clearCookie(sessionCookieName(), cookieOptions);
    const cookieHeader = request.headers?.cookie;
    const cookie = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
    const rawToken = cookie ? readSessionCookie(cookie) : null;
    if (rawToken) {
      const session = this.auth.decodeSession(rawToken);
      if (session?.sub) {
        try {
          await this.auth.logout(session.sub, session.jti, session.exp, this.auditOf(request));
        } catch {
          // A revogação é melhor esforço; o cookie já foi limpo.
        }
      }
    }
    return { ok: true };
  }

  /**
   * Troca a senha da conta autenticada. Invalida todas as sessões,
   * incluindo a atual: o cookie é limpo e é preciso entrar novamente.
   */
  @Post('password/change')
  @UseGuards(JwtAuthGuard, AuthThrottleGuard)
  @AuthThrottle('password-change')
  async changePassword(
    @Req() request: AuthenticatedRequest,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) response: SessionResponse,
  ) {
    await this.auth.changePassword(request.user.sub, dto, request.user.jti, request.user.exp, this.auditOf(request));
    const { maxAge: _maxAge, ...cookieOptions } = sessionCookieOptions();
    response.clearCookie(sessionCookieName(), cookieOptions);
    return { ok: true };
  }

  /**
   * Pede o link de redefinição de senha. Responde sucesso sempre, mesmo
   * para e-mail inexistente, para não revelar se a conta existe.
   */
  @Post('password/reset/request')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('reset-request')
  async requestPasswordReset(@Body() dto: RequestPasswordResetDto) {
    await this.auth.requestPasswordReset(dto.email);
    return { ok: true };
  }

  /**
   * Confirma o link de redefinição e troca a senha. Não cria sessão:
   * depois de redefinir, é preciso entrar com a nova senha.
   */
  @Post('password/reset/confirm')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('reset-confirm')
  async confirmPasswordReset(@Body() dto: ResetPasswordDto, @Req() request: ClientRequest) {
    await this.auth.confirmPasswordReset(dto, this.auditOf(request));
    return { ok: true };
  }

  /**
   * Confirma o e-mail com o token do link. Não cria sessão: depois da
   * confirmação, é preciso entrar com e-mail e senha.
   */
  @Post('verify')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('verify')
  async verify(@Body() dto: VerifyEmailDto) {
    await this.verification.verifyToken(dto.token);
    return { ok: true, emailVerified: true };
  }

  /**
   * Reenvia o link de confirmação. Responde sucesso sempre, mesmo para
   * e-mail inexistente ou já verificado, para não revelar se a conta existe.
   */
  @Post('verify/resend')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('resend')
  async resend(@Body() dto: ResendVerificationDto) {
    await this.verification.resendVerification(dto.email);
    return { ok: true };
  }

  private setSessionCookie(response: SessionResponse, result: AuthResponse) {
    response.cookie(sessionCookieName(), result.accessToken, sessionCookieOptions());
    const { accessToken: _accessToken, ...publicResponse } = result;
    return publicResponse;
  }
}
