import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { RedisService } from './redis/redis.service';
import { RedisIoAdapter } from './realtime/redis-io.adapter';
import { validateEnv } from './config/env';
import { securityHeadersMiddleware } from './config/security-headers';
async function bootstrap() {
 const app = await NestFactory.create<NestExpressApplication>(AppModule);
 // O ConfigModule já carregou o .env em process.env; valida agora, antes
 // de servir (issue #30, M11): API_PORT numérico e WEB_ORIGIN válida, com
 // falha rápida e mensagem clara. O JWT_SECRET já é exigido pela #17.
 const { apiPort, webOrigin } = validateEnv();
 app.disable('x-powered-by');
 // Headers de segurança sem helmet (issue #30, M13): o helmet não está
 // instalado e o lockfile não pode ser atualizado via API.
 app.use(securityHeadersMiddleware);
 app.setGlobalPrefix('api');
 app.enableCors({ origin: webOrigin, credentials: true });
 // forbidNonWhitelisted (issue #30, B3): campo fora do DTO vira 400 em
 // vez de ser descartado em silêncio. forbidUnknownValues fica no padrão:
 // todos os corpos usam DTOs decorados, e o comportamento atual já basta.
 app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
 // Adapter Redis do Socket.IO (issue #28): sem ele, os broadcasts só
 // alcançam os sockets da instância que emitiu. Sem Redis, sobe sem
 // adapter (modo single-instance) com aviso no log.
 app.useWebSocketAdapter(new RedisIoAdapter(app.get(RedisService)));
 await app.listen(apiPort);
}
bootstrap();
