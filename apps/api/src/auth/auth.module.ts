import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthThrottleGuard } from './auth-throttle.guard';
import { AuthThrottleService } from './auth-throttle.service';
import { EmailVerificationService } from './email-verification.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LogVerificationMailer, VERIFICATION_MAILER } from './mailer';
import { TrustedFrontendGuard } from './trusted-frontend.guard';
import { JWT_ALGORITHM, resolveJwtSecret } from './jwt-secret';

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        // Sem JWT_SECRET válido a API nem inicia, em qualquer ambiente:
        // não existe segredo padrão nem fallback.
        const secret = resolveJwtSecret(config);
        return {
          secret,
          signOptions: { expiresIn: '2h', algorithm: JWT_ALGORITHM },
          verifyOptions: { algorithms: [JWT_ALGORITHM] },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthThrottleService,
    AuthThrottleGuard,
    EmailVerificationService,
    { provide: VERIFICATION_MAILER, useClass: LogVerificationMailer },
    JwtAuthGuard,
    TrustedFrontendGuard,
  ],
  exports: [AuthService, AuthThrottleService, EmailVerificationService, JwtModule, JwtAuthGuard, TrustedFrontendGuard],
})
export class AuthModule {}
