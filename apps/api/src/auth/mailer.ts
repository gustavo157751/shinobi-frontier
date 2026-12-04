import { Injectable, Logger } from '@nestjs/common';

export interface VerificationEmail {
  to: string;
  verifyUrl: string;
}

/**
 * Envio do e-mail de verificação, desacoplado do restante do fluxo.
 *
 * O projeto ainda não tem provedor de e-mail (SMTP, SES ou similar): para
 * trocar o remetente, basta implementar `VerificationMailer` e trocar o
 * provider em `AuthModule` — nenhum outro arquivo precisa mudar.
 */
export interface VerificationMailer {
  sendVerificationEmail(email: VerificationEmail): Promise<void>;
}

export const VERIFICATION_MAILER = 'VERIFICATION_MAILER';

/**
 * Remetente padrão: não envia nada de verdade.
 *
 * Em desenvolvimento/teste, registra o link no log para que o fluxo possa
 * ser testado sem um provedor real. Em produção, NÃO registra o link: sem
 * provedor configurado, o usuário simplesmente não recebe o e-mail — o
 * registro do erro no log é o sinal de que falta configurar o provedor.
 */
@Injectable()
export class LogVerificationMailer implements VerificationMailer {
  private readonly logger = new Logger(LogVerificationMailer.name);

  async sendVerificationEmail({ to, verifyUrl }: VerificationEmail): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      this.logger.error(
        'Provedor de e-mail não configurado: link de verificação não enviado. ' +
          'Configure um provedor (SMTP/SES) antes de depender da verificação em produção.',
      );
      return;
    }
    // Somente desenvolvimento/teste. Nunca registre o link em produção.
    this.logger.warn(`[DEV] Link de verificação para ${to}: ${verifyUrl}`);
  }
}
