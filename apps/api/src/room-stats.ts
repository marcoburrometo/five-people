import { PublicRoomStatsSchema } from '@five-people/contracts';
import { WebSocket } from 'ws';

export function trackRoomViewer(
  socket: WebSocket,
  viewers: Set<WebSocket>,
  heartbeatMs = 15_000,
  onPresenceChange?: (present: boolean) => void,
) {
  viewers.add(socket);
  if (viewers.size === 1) onPresenceChange?.(true);
  let alive = true;
  socket.on('pong', () => {
    alive = true;
  });
  const heartbeat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!alive) {
      socket.terminate();
      return;
    }
    alive = false;
    socket.ping();
  }, heartbeatMs);
  socket.on('close', () => {
    if (viewers.delete(socket) && viewers.size === 0) onPresenceChange?.(false);
    clearInterval(heartbeat);
  });
}

export function createRoomStatsApi(options: {
  workerStartedAt: string;
  viewerCount: () => number;
  contributorCount: () => Promise<number>;
}) {
  return async (
    request: { method?: string },
    response: {
      status(code: number): typeof response;
      json(value: unknown): unknown;
      setHeader(name: string, value: string): unknown;
    },
  ) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method?.toUpperCase() !== 'GET')
      return response.status(405).json({ error: 'Method not allowed' });
    try {
      return response.json(
        PublicRoomStatsSchema.parse({
          workerStartedAt: options.workerStartedAt,
          viewers: options.viewerCount(),
          contributors: await options.contributorCount(),
        }),
      );
    } catch (error) {
      console.error('Room statistics unavailable:', error);
      return response
        .status(503)
        .json({ error: 'Room statistics unavailable' });
    }
  };
}
