import { IsString, Matches } from 'class-validator';

/**
 * Identificador da conexão de presença via HTTP (cliente Godot, Fase 1).
 * Gerado pelo cliente a cada abertura do hub; o formato fechado impede
 * string arbitrária virando chave no Redis.
 */
const CONNECTION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export class PresenceConnectionDto {
  @IsString()
  @Matches(CONNECTION_ID)
  connectionId: string;
}
