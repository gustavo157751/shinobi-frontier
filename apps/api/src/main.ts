import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { RedisService } from './redis/redis.service';
import { RedisIoAdapter } from './realtime/redis-io.adapter';
async function bootstrap() {
 const app = await NestFactory.create(AppModule);
 app.setGlobalPrefix('api');
 app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173', credentials: true });
 app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
 // Adapter Redis do Socket.IO (issue #28): sem ele, os broadcasts só
 // alcançam os sockets da instância que emitiu. Sem Redis, sobe sem
 // adapter (modo single-instance) com aviso no log.
 app.useWebSocketAdapter(new RedisIoAdapter(app.get(RedisService)));
 await app.listen(Number(process.env.API_PORT ?? 3000));
}
bootstrap();
