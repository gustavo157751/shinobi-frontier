import { Logger } from '@nestjs/common';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { readSessionCookie } from '../auth/account.util';
import { AuthService } from '../auth/auth.service';
import { JWT_ALGORITHM } from '../auth/jwt-secret';
import { PresenceService, PresenceSnapshot } from './presence.service';
import { WsThrottle, WsThrottleEvent } from './ws-throttle';

/** Janela máxima sem revalidar a sessão de uma conexão já aberta (issue #25). */
export const SESSION_REVALIDATION_MS = 60_000;

/**
 * Limite provisório das coordenadas do mundo (issue #30, M6): ainda não
 * existe mapa jogável — o frontend só define `emitMove`/`joinMap` e nenhuma
 * View os chama — então qualquer coordenada fora deste quadrado é absurda
 * por definição. Quando o mapa existir, estes limites viram os limites
 * reais dele.
 */
export const WORLD_COORDINATE_LIMIT = 1000;

/**
 * Identificador de mapa aceito: não vazio, até 64 caracteres, só letras,
 * dígitos, `_` e `-`. Sem lista fechada de mapas — não existe mapa no jogo
 * ainda — mas nada de string vazia, caminho ou identificador arbitrário
 * com caracteres de controle entrando numa sala.
 */
export function isValidMapId(mapId: unknown): mapId is string {
  return typeof mapId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(mapId);
}

/** Coordenadas finitas dentro do quadrado do mundo; NaN e infinito fora. */
export function isValidWorldPosition(x: unknown, y: unknown): boolean {
  return (
    typeof x === 'number'
    && Number.isFinite(x)
    && Math.abs(x) <= WORLD_COORDINATE_LIMIT
    && typeof y === 'number'
    && Number.isFinite(y)
    && Math.abs(y) <= WORLD_COORDINATE_LIMIT
  );
}

@WebSocketGateway({namespace:'/game',cors:{origin:process.env.WEB_ORIGIN??'http://localhost:5173',credentials:true}})
export class RealtimeGateway implements OnGatewayConnection,OnGatewayDisconnect {
 @WebSocketServer() server:Server;
 private logger=new Logger(RealtimeGateway.name);
 private readonly wsThrottle = new WsThrottle();
 constructor(private jwt:JwtService,private presence:PresenceService,private auth:AuthService){}

 async handleConnection(client:Socket){
  try {
   const token=readSessionCookie(client.handshake.headers.cookie);
   if(!token) throw new Error('missing session cookie');
   const payload=await this.jwt.verifyAsync<{sub:string;jti?:string;tv?:number}>(token, { algorithms: [JWT_ALGORITHM] });
   if(typeof payload.sub!== 'string' || !payload.sub) throw new Error('invalid session token');
   // Mesmas checagens do guard HTTP (issue #25): sessão revogada no
   // logout, invalidada na troca de senha, conta suspensa ou excluída
   // e e-mail não confirmado não entram no mundo, mesmo antes do
   // token expirar.
   if(!(await this.auth.validateSession(payload.sub,payload.jti,payload.tv))) throw new Error('invalid session');
   client.data.userId=payload.sub;
   client.data.jti=payload.jti;
   client.data.tv=payload.tv;
   client.data.sessionValidatedAt=Date.now();
   const snapshot=await this.presence.join(payload.sub,client.id);
   client.emit('session:ready',{userId:payload.sub,online:snapshot.online});
   this.broadcastPresence(snapshot);
  } catch (error) {
   this.logger.debug(`Conexão recusada: ${error instanceof Error?error.message:'erro desconhecido'}`);
   client.disconnect(true);
  }
 }

 async handleDisconnect(client:Socket){
  this.wsThrottle.remove(client.id);
  const userId=client.data?.userId as string|undefined;
  if(!userId) return;
  this.logger.debug(`Disconnected ${userId}`);
  try {
   const snapshot=await this.presence.leave(userId,client.id);
   this.broadcastPresence(snapshot);
  } catch (error) {
   this.logger.warn(`Falha ao atualizar presença na desconexão: ${error instanceof Error?error.message:'erro desconhecido'}`);
  }
 }

 @SubscribeMessage('world:ping')
 async ping(@ConnectedSocket() client:Socket,@MessageBody() body:{sentAt?:number}){
  if (this.throttled(client, 'world:ping')) return undefined;
  await this.renewPresence(client);
  return {event:'world:pong',data:{receivedAt:Date.now(),sentAt:body?.sentAt??null}};
 }

 @SubscribeMessage('world:presence')
 async requestPresence(@ConnectedSocket() client:Socket){
  if (this.throttled(client, 'world:presence')) return undefined;
  await this.renewPresence(client);
  return {event:'world:presence',data:await this.presence.snapshot()};
 }

 @SubscribeMessage('world:join-map')
 async handleJoinMap(@ConnectedSocket() client: Socket, @MessageBody() data: { mapId: string }) {
  if (this.throttled(client, 'world:join-map')) return;
  if (!(await this.sessionStillValid(client))) return;
  // Validação (issue #30, M6): antes, qualquer mapId entrava numa sala
  // arbitrária. O mapa é guardado na conexão para o `world:move` exigir
  // join prévio no mesmo mapa.
  if (!isValidMapId(data?.mapId)) {
   this.logger.debug(`world:join-map ignorado: mapa inválido de ${client.data.userId}`);
   return;
  }
  client.data.mapId = data.mapId;
  client.join(data.mapId);
  this.logger.log(`Usuário ${client.data.userId} entrou no mapa ${data.mapId}`);
 }

 @SubscribeMessage('world:move')
 async handleMove(
  @ConnectedSocket() client: Socket,
  @MessageBody() data: { x: number; y: number; mapId: string }
 ) {
  const userId = client.data.userId;
  if (!userId) return;
  if (this.throttled(client, 'world:move')) return;
  if (!(await this.sessionStillValid(client))) return;

  // Validação (issue #30, M6): antes, coordenadas absurdas ou NaN e mapas
  // arbitrários eram repassados sem checagem, e o movimento não exigia
  // join prévio. Movimento sem entrar no mapa — ou para outro mapa — é
  // descartado em silêncio.
  if (!isValidMapId(data?.mapId) || !isValidWorldPosition(data?.x, data?.y)) {
   this.logger.debug(`world:move ignorado: coordenadas ou mapa inválidos de ${userId}`);
   return;
  }
  if (client.data.mapId !== data.mapId) {
   this.logger.debug(`world:move ignorado: ${userId} não entrou no mapa ${data.mapId}`);
   return;
  }

  client.to(data.mapId).emit('world:player-moved', {
   userId,
   x: data.x,
   y: data.y,
  });
 }

 /**
  * Revalida a sessão de uma conexão já aberta: suspensão, exclusão,
  * e-mail não confirmado, logout ou troca de senha derrubam o socket
  * sem esperar o token expirar. Para não consultar o banco a cada
  * movimento, a checagem é refeita no máximo uma vez por janela
  * (SESSION_REVALIDATION_MS). Retorna false quando a conexão foi
  * encerrada; a presença sai no handleDisconnect.
  */
 private async sessionStillValid(client: Socket): Promise<boolean> {
  const userId = client.data?.userId as string|undefined;
  if (!userId) return false;
  const lastValidated = client.data.sessionValidatedAt as number|undefined;
  if (lastValidated !== undefined && Date.now() - lastValidated < SESSION_REVALIDATION_MS) return true;
  const valid = await this.auth.validateSession(userId, client.data.jti as string|undefined, client.data.tv as number|undefined);
  if (valid) {
   client.data.sessionValidatedAt = Date.now();
   return true;
  }
  this.logger.debug(`Sessão de ${userId} deixou de ser válida; encerrando socket ${client.id}`);
  client.emit('session:ended', { reason: 'account-unavailable' });
  client.disconnect(true);
  return false;
 }

 /**
  * Renova o TTL da presença desta conexão (heartbeat, issue #26). Sem
  * renovação a chave expira em PRESENCE_TTL_SECONDS e o jogador some da
  * contagem sozinho — é o que impede fantasmas quando o processo morre
  * ou a conexão cai sem disconnect limpo. Uma falha aqui nunca impede o
  * pong nem a resposta de presença.
  */
 private async renewPresence(client: Socket): Promise<void> {
  const userId = client.data?.userId as string|undefined;
  if (!userId) return;
  try {
   await this.presence.heartbeat(userId, client.id);
  } catch (error) {
   this.logger.debug(`Falha ao renovar presença de ${userId}: ${error instanceof Error?error.message:'erro desconhecido'}`);
  }
 }

 /**
  * Aplica o limite do evento. Retorna true quando a mensagem deve ser descartada.
  * Acima de violações repetidas, desconecta o socket.
  */
 private throttled(client: Socket, event: WsThrottleEvent): boolean {
  const result = this.wsThrottle.check(client.id, event);
  if (result.decision === 'ok') return false;
  if (result.notify) {
   client.emit('world:rate-limited', { event, retryAfterMs: 1000 });
  }
  if (result.decision === 'disconnect') {
   this.logger.warn(`Socket ${client.id} desconectado por excesso de mensagens ${event}`);
   client.disconnect(true);
  }
  return true;
 }

 private broadcastPresence(snapshot:PresenceSnapshot){
  this.server?.emit('world:presence',snapshot);
 }
}
