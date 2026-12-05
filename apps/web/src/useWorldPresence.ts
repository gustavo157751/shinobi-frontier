import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';

export type WorldPresence = {
  online: number | null;
  connected: boolean;
  emitMove: (x: number, y: number, mapId: string) => void;
  joinMap: (mapId: string) => void;
};

/**
 * Reconexão do socket (issue #30, M24): antes o default reconectava
 * para sempre; agora são no máximo 5 tentativas com backoff (1s a 10s)
 * e depois o mundo fica offline até a página recarregar.
 */
export const SOCKET_RECONNECTION_ATTEMPTS = 5;
export const SOCKET_RECONNECTION_DELAY_MS = 1_000;
export const SOCKET_RECONNECTION_DELAY_MAX_MS = 10_000;

function socketEndpoint(): string {
  const configured = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:3000/api' : '/api');
  const base = configured.replace(/\/api\/?$/, '');
  return `${base}/game`;
}

/**
 * Assina a presença do mundo no namespace `/game`. A sessão viaja no cookie
 * HttpOnly, por isso `withCredentials` é obrigatório e nenhum token é exposto
 * ao JavaScript.
 *
 * Fim de sessão (issue #30, M24): o gateway emite `session:ended` quando
 * a sessão deixa de ser válida no meio da partida, e desconecta em
 * silêncio quando o JWT já expirou na conexão. Os dois casos chamam
 * `onSessionEnded` (logout), em vez de manter a UI logada com o mundo
 * offline. A desconexão por excesso de mensagens (`world:rate-limited`)
 * NÃO é fim de sessão e não desloga.
 */
export function useWorldPresence(
  enabled: boolean,
  options?: { onSessionEnded?: () => void },
): WorldPresence {
  const [online, setOnline] = useState<number | null>(null);
  const [connected, setConnected] = useState(false);
  const [socket, setSocket] = useState<any>(null);

  useEffect(() => {
    if (!enabled) {
      setOnline(null);
      setConnected(false);
      return;
    }

    const onSessionEnded = options?.onSessionEnded;
    let sessionEnded = false;
    let rateLimited = false;

    const s = io(socketEndpoint(), {
      withCredentials: true,
      reconnectionAttempts: SOCKET_RECONNECTION_ATTEMPTS,
      reconnectionDelay: SOCKET_RECONNECTION_DELAY_MS,
      reconnectionDelayMax: SOCKET_RECONNECTION_DELAY_MAX_MS,
    });
    setSocket(s);

    s.on('connect', () => setConnected(true));
    s.on('disconnect', (reason: string) => {
      setConnected(false);
      setOnline(null);
      // `io server disconnect` sem `session:ended` e sem rate limit é a
      // recusa da conexão por sessão inválida/expirada: o gateway só
      // desconecta em silêncio nesse caso.
      if (reason === 'io server disconnect' && !sessionEnded && !rateLimited) {
        onSessionEnded?.();
      }
    });
    s.on('connect_error', (error: Error) => {
      setConnected(false);
      if (/unauthorized|invalid session|jwt|token/i.test(error?.message ?? '')) {
        onSessionEnded?.();
      }
    });
    s.on('reconnect_failed', () => {
      setConnected(false);
      setOnline(null);
    });
    s.on('world:rate-limited', () => {
      rateLimited = true;
    });
    s.on('session:ended', () => {
      sessionEnded = true;
      onSessionEnded?.();
    });
    s.on('world:presence', (payload: { online?: number }) => {
      if (typeof payload?.online === 'number') setOnline(payload.online);
    });

    // Heartbeat (issue #26): sem renovação, a presença expira no Redis em
    // 60s (PRESENCE_TTL_SECONDS). O ping a cada 20s mantém o jogador online
    // enquanto a aba estiver aberta — inclusive parado, sem se mover.
    const heartbeat = setInterval(() => {
      if (s.connected) s.emit('world:ping', { sentAt: Date.now() });
    }, 20_000);

    return () => {
      clearInterval(heartbeat);
      s.removeAllListeners();
      s.disconnect();
    };
  }, [enabled]);

  const emitMove = (x: number, y: number, mapId: string) => {
    if (socket) socket.emit('world:move', { x, y, mapId });
  };

  const joinMap = (mapId: string) => {
    if (socket) socket.emit('world:join-map', { mapId });
  };

  return { online, connected, emitMove, joinMap };
}
