import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PresenceController } from './presence.controller';
import { PresenceService } from './presence.service';
import { RealtimeGateway } from './realtime.gateway';
@Module({imports:[AuthModule],controllers:[PresenceController],providers:[RealtimeGateway,PresenceService],exports:[PresenceService]})
export class RealtimeModule {}
