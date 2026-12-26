import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrustedFrontendGuard } from '../auth/trusted-frontend.guard';
import { PresenceConnectionDto } from './presence.dto';
import { PresenceService } from './presence.service';

/**
 * Presença via HTTP para clientes sem Socket.IO (Godot, Fase 1 do cliente
 * novo). O Godot não fala o protocolo do Socket.IO e o pacote `ws` não é
 * dependência declarada da API, então o hub usa polling: join ao abrir,
 * heartbeat periódico (TTL da presença é de 60s) e leave ao sair. A
 * contagem é a mesma do gateway Socket.IO — mesmo PresenceService, mesmo
 * Redis — então web e Godot contam juntos, sem inflar por aba/instância.
 *
 * As checagens de sessão são as do JwtAuthGuard (revogação, suspensão,
 * e-mail confirmado, tokenVersion), equivalentes às do gateway.
 */
@Controller('world/presence')
@UseGuards(TrustedFrontendGuard, JwtAuthGuard)
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  @Post('join')
  join(@Req() request: AuthenticatedRequest, @Body() dto: PresenceConnectionDto) {
    return this.presence.join(request.user.sub, this.connectionKey(dto.connectionId));
  }

  @Post('heartbeat')
  async heartbeat(@Req() request: AuthenticatedRequest, @Body() dto: PresenceConnectionDto) {
    await this.presence.heartbeat(request.user.sub, this.connectionKey(dto.connectionId));
    return this.presence.snapshot();
  }

  @Post('leave')
  leave(@Req() request: AuthenticatedRequest, @Body() dto: PresenceConnectionDto) {
    return this.presence.leave(request.user.sub, this.connectionKey(dto.connectionId));
  }

  @Get()
  snapshot() {
    return this.presence.snapshot();
  }

  /**
   * Prefixo separa as conexões HTTP dos ids de socket do Socket.IO no
   * mesmo store: um leave HTTP nunca remove a presença de uma aba web.
   */
  private connectionKey(connectionId: string): string {
    return `http:${connectionId}`;
  }
}
