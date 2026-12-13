import { Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server, ServerOptions } from 'socket.io';
import { RedisService } from '../redis/redis.service';

/**
 * Adapter Socket.IO com Redis (issue #28).
 *
 * Sem adapter, cada instância da API só enxerga os seus próprios sockets:
 * `server.emit` e `client.to(mapId).emit` não cruzam instâncias, então um
 * jogador conectado na instância B não recebe o `world:presence` nem o
 * `world:player-moved` emitido na instância A. Com o adapter, os broadcasts
 * passam pelo pub/sub do Redis e chegam a todas as instâncias; a semântica
 * de rooms e de sockets específicos não muda.
 *
 * O adapter precisa de dois clientes Redis (pub e sub), criados a partir da
 * mesma REDIS_URL do RedisService. Se o Redis estiver indisponível no boot,
 * o servidor sobe sem adapter (modo single-instance) com um aviso no log,
 * seguindo a mesma filosofia do RedisService: Redis é auxiliar, a API não
 * morre sem ele. Nesse modo, cada instância volta a enxergar só os seus
 * sockets. O adapter é decidido no boot; para ativá-lo depois, reinicie a
 * API com o Redis no ar.
 *
 * O adapter não dispensa sticky sessions quando o transporte é polling:
 * o handshake HTTP precisa cair sempre na mesma instância.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly adapterLogger = new Logger(RedisIoAdapter.name);

  constructor(private readonly redis: RedisService) {
    super();
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options);
    const clients = this.redis.createAdapterClients();
    if (!clients) {
      this.adapterLogger.warn(
        'Socket.IO sem adapter Redis; broadcasts ficam na instância local (modo single-instance).',
      );
      return server;
    }
    server.adapter(createAdapter(clients.pubClient, clients.subClient));
    this.adapterLogger.log('Adapter Redis do Socket.IO ativo; broadcasts cruzam instâncias.');
    return server;
  }
}
