import { Controller, Get, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';

/**
 * Health público (issue #30, B1): a rota é pública e antes devolvia
 * database/redis/service/timestamp — um mapa da infra para qualquer um.
 * Agora só `{ status: 'ok' }` (e 503 com `{ status: 'unavailable' }` quando
 * o banco está fora, sem dizer qual dependência falhou). O detalhe continua
 * sendo registrado no log do servidor, para quem opera a API.
 */
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly prisma: PrismaService, private readonly redis: RedisService) {}

  @Get()
  async getHealth() {
    const redis = await this.redis.health();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok' };
    } catch (error) {
      this.logger.warn(
        `Health check falhou: banco indisponível (redis: ${redis.status}) — ` +
          `${error instanceof Error ? error.message : 'erro desconhecido'}`,
      );
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
  }
}
