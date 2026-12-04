import { Logger } from '@nestjs/common';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { readSessionCookie } from '../auth/account.util';
import { AuthService } from '../auth/auth.service';
import { JWT_ALGORITHM } from '../auth/jwt-secret';
import { PresenceService, PresenceSnapshot } from './presence.service';
import { WsThrottle, WsThrottleEvent } from './ws-throttle';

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
   // Sessão revogada no logout ou invalidada na troca de senha não entra
   // no mundo, mesmo antes de expirar. A verificação de status da conta
   // no socket continua pendente (issue #25).
   if(!(await this.auth.validateSession(payload.sub,payload.jti,payload.tv))) throw new Error('revoked session');
   client.data.userId=payload.sub;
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
 ping(@ConnectedSocket() client:Socket,@MessageBody() body:{sentAt?:number}){
  if (this.throttled(client, 'world:ping')) return undefined;
  return {event:'world:pong',data:{receivedAt:Date.now(),sentAt:body?.sentAt??null}};
 }

 @SubscribeMessage('world:presence')
 async requestPresence(@ConnectedSocket() client:Socket){
  if (this.throttled(client, 'world:presence')) return undefined;
  return {event:'world:presence',data:await this.presence.snapshot()};
 }

 @SubscribeMessage('world:join-map')
 async handleJoinMap(@ConnectedSocket() client: Socket, @MessageBody() data: { mapId: string }) {
  if (this.throttled(client, 'world:join-map')) return;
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

  client.to(data.mapId).emit('world:player-moved', {
   userId,
   x: data.x,
   y: data.y,
  });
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
