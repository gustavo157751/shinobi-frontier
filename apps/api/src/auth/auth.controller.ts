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
  SESSION_COOKIE_NAME,
  normalizeEmail,
  readSessionCookie,
  sessionCookieOptions,
} from './account.util';
import { AuthThrottle, AuthThrottleGuard, ClientRequest, requestClientIp } from './auth-throttle.guard';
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

  @Post('register')
  @UseGuards(AuthThrottleGuard)
  @AuthThrottle('register')
  async register(@Body() dto: RegisterDto) {
    // Sem cookie de sessão: a conta só entra depois de confirmar o e-mail.
    return this.auth.register(dto);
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
    return this.setSessionCookie(response, await this.auth.login(dto, key));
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
    response.clearCookie(SESSION_COOKIE_NAME, cookieOptions);
    const cookieHeader = request.headers?.cookie;
    const cookie = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
    const rawToken = cookie ? readSessionCookie(cookie) : null;
    if (rawToken) {
      const session = this.auth.decodeSession(rawToken);
      if (session?.sub) {
        try {
          await this.auth.logout(session.sub, session.jti, session.exp);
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
    await this.auth.changePassword(request.user.sub, dto, request.user.jti, request.user.exp);
    const { maxAge: _maxAge, ...cookieOptions } = sessionCookieOptions();
    response.clearCookie(SESSION_COOKIE_NAME, cookieOptions);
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
  async confirmPasswordReset(@Body() dto: ResetPasswordDto) {
    await this.auth.confirmPasswordReset(dto);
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
    response.cookie(SESSION_COOKIE_NAME, result.accessToken, sessionCookieOptions());
    const { accessToken: _accessToken, ...publicResponse } = result;
    return publicResponse;
  }
}
