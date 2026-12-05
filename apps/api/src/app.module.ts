import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envFilePaths } from './config/env';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { HealthController } from './health.controller';
import { AuthModule } from './auth/auth.module';
import { RealtimeModule } from './realtime/realtime.module';
import { CombatModule } from './combat/combat.module';
import { RosterModule } from './roster/roster.module';
import { MissionsModule } from './missions/missions.module';
import { InventoryModule } from './inventory/inventory.module';
import { CraftingModule } from './crafting/crafting.module';
import { TalentsModule } from './talents/talents.module';
@Module({
 imports: [
  ConfigModule.forRoot({
   isGlobal: true,
   // Caminhos relativos ao arquivo (não a process.cwd(), que muda conforme
   // de onde a API é iniciada) — ver envFilePaths().
   envFilePath: envFilePaths(),
  }),
  PrismaModule,
  RedisModule,
  AuthModule,
  RealtimeModule,
  RosterModule,
  CombatModule,
  MissionsModule,
  InventoryModule,
  CraftingModule,
  TalentsModule,
 ],
 controllers: [HealthController],
})
export class AppModule {}
