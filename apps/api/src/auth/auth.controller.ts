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
  sessionCookieOptions,
} from './account.util';
import { AuthThrottle, AuthThrottleGuard, ClientRequest, requestClientIp } from './auth-throttle.guard';
import { authThrottleKey } from './auth-throttle.service';
import { LoginDto, RegisterDto, ResendVerificationDto, VerifyEmailDto } from './dto';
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

  @Post('logout')
  logout(@Res({ passthrough: true }) response: SessionResponse) {
    const { maxAge: _maxAge, ...cookieOptions } = sessionCookieOptions();
    response.clearCookie(SESSION_COOKIE_NAME, cookieOptions);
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
