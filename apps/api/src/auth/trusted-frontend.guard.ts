import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { trustedFrontendOrigin } from './account.util';

type OriginCheckedRequest = {
  method: string;
  headers: { origin?: string };
};

@Injectable()
export class TrustedFrontendGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<OriginCheckedRequest>();
    // Preflight: o middleware de CORS responde ao OPTIONS antes do guard,
    // então liberá-lo aqui não abre nada — ele nem chega a ser avaliado
    // como requisição da API. Todo o resto (incluindo GET/HEAD, antes
    // liberados sem checar nada) precisa vir da origem do frontend.
    if (request.method.toUpperCase() === 'OPTIONS') return true;

    const origin = request.headers.origin;
    if (!origin || origin !== trustedFrontendOrigin()) {
      throw new ForbiddenException('Origem da requisição não autorizada.');
    }
    return true;
  }
}
