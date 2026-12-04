import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { CombatActionDto } from './combat.dto';
import { CombatService } from './combat.service';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrustedFrontendGuard } from '../auth/trusted-frontend.guard';

@Controller('combat')
@UseGuards(TrustedFrontendGuard, JwtAuthGuard)
export class CombatController {
  constructor(private readonly combat: CombatService) {}

  @Get('current')
  current(@Req() request: AuthenticatedRequest) {
    return this.combat.current(request.user.sub);
  }

  @Post('start')
  start(@Req() request: AuthenticatedRequest) {
    return this.combat.start(request.user.sub);
  }

  @Post('action')
  act(@Req() request: AuthenticatedRequest, @Body() dto: CombatActionDto) {
    return this.combat.act(request.user.sub, dto.action);
  }

  // Desistência (issue #30, M19): válvula de escape quando a batalha
  // trava — sem ela, só vitória ou derrota encerravam o confronto.
  @Post('forfeit')
  forfeit(@Req() request: AuthenticatedRequest) {
    return this.combat.forfeit(request.user.sub);
  }
}
