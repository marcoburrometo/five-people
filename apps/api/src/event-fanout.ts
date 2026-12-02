import type { PublicWorldEvent } from '@five-people/contracts';
import { WebSocket } from 'ws';

interface EventSocket {
  readyState: number;
  send(data: string): void;
  close(code: number, reason: string): void;
  on(event: 'close', listener: () => void): unknown;
}

interface EventReader {
  currentEpisode(): Promise<{ id: string }>;
  events(
    episodeId: string,
    after: number,
    limit: number,
  ): Promise<PublicWorldEvent[]>;
}

export class EventFanout {
  private readonly clients = new Map<
    EventSocket,
    { episode: string; cursor: number }
  >();
  private timer: ReturnType<typeof setInterval> | undefined;
  private reading = false;
  private stopped = false;
  private readonly reader: EventReader;
  private readonly intervalMs: number;
  private readonly pageSize: number;

  constructor(reader: EventReader, intervalMs = 500, pageSize = 100) {
    this.reader = reader;
    this.intervalMs = intervalMs;
    this.pageSize = pageSize;
  }

  add(socket: EventSocket, episode: string, cursor: number): void {
    if (this.stopped) throw new Error('Event fanout is stopped');
    this.clients.set(socket, { episode, cursor });
    socket.on('close', () => {
      this.clients.delete(socket);
      if (this.clients.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    });
    if (!this.timer)
      this.timer = setInterval(() => void this.poll(), this.intervalMs);
    void this.poll();
  }

  async poll(): Promise<void> {
    if (this.reading || this.stopped || this.clients.size === 0) return;
    this.reading = true;
    try {
      const current = (await this.reader.currentEpisode()).id;
      for (const [socket, client] of this.clients) {
        if (client.episode !== current) socket.close(4001, 'Episode changed');
      }
      let fullPage: boolean;
      do {
        const active = [...this.clients.entries()].filter(
          ([socket, client]) =>
            socket.readyState === WebSocket.OPEN && client.episode === current,
        );
        if (this.stopped || active.length === 0) return;
        const cursor = active.reduce(
          (minimum, [, client]) => Math.min(minimum, client.cursor),
          Number.MAX_SAFE_INTEGER,
        );
        const events = await this.reader.events(current, cursor, this.pageSize);
        if (this.stopped) return;
        let expected = cursor + 1;
        for (const event of events) {
          if (event.sequence !== expected)
            throw new Error('Noncontiguous public event log');
          expected += 1;
          const serialized = JSON.stringify(event);
          for (const [socket, client] of this.clients) {
            if (
              socket.readyState === WebSocket.OPEN &&
              client.episode === current &&
              client.cursor + 1 === event.sequence
            ) {
              socket.send(serialized);
              client.cursor = event.sequence;
            }
          }
        }
        fullPage = events.length === this.pageSize;
      } while (fullPage && (await this.reader.currentEpisode()).id === current);
    } catch (error) {
      console.error('Event stream failed:', error);
      for (const socket of this.clients.keys())
        socket.close(1011, 'Event stream unavailable');
    } finally {
      this.reading = false;
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
