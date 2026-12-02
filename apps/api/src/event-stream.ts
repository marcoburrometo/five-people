import type { WebSocket } from 'ws';
import type { EventFanout } from './event-fanout.ts';
import type { LiveRoom } from './room.ts';
import { trackRoomViewer } from './room-stats.ts';

export async function initializeEventStream(
  socket: WebSocket,
  requestUrl: string | undefined,
  options: {
    room: LiveRoom;
    fanout: EventFanout;
    viewers: Set<WebSocket>;
    shuttingDown: () => boolean;
    onPresenceChange: (present: boolean) => void;
  },
): Promise<void> {
  const url = new URL(requestUrl ?? '/', 'http://localhost');
  const episode = url.searchParams.get('episode');
  const rawCursor = url.searchParams.get('after');
  const cursor =
    rawCursor !== null && /^\d+$/.test(rawCursor) ? Number(rawCursor) : NaN;
  if (!episode || !Number.isSafeInteger(cursor)) {
    socket.close(1008, 'Invalid episode or cursor');
    return;
  }
  try {
    if ((await options.room.currentEpisode()).id !== episode) {
      socket.close(4001, 'Episode changed');
      return;
    }
  } catch {
    console.error('Event stream initialization failed.');
    socket.close(1011, 'Event stream unavailable');
    return;
  }
  if (socket.readyState !== socket.OPEN) return;
  if (options.shuttingDown()) {
    socket.close(1012, 'Service unavailable');
    return;
  }
  trackRoomViewer(socket, options.viewers, 15_000, options.onPresenceChange);
  options.fanout.add(socket, episode, cursor);
}
