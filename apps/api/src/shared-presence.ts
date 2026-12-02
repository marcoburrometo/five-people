import type { WebSocket } from 'ws';

export class SharedPresencePublisher {
  private readonly timer: ReturnType<typeof setInterval>;
  private pending = false;
  private stopped = false;
  private running: Promise<void> | undefined;

  constructor(
    privateViewers: Set<WebSocket>,
    privatePublish: (present: boolean) => Promise<void>,
    heartbeatMs = 10_000,
  ) {
    this.viewers = privateViewers;
    this.publish = privatePublish;
    this.timer = setInterval(() => {
      if (this.viewers.size > 0) this.request();
    }, heartbeatMs);
  }

  private readonly viewers: Set<WebSocket>;
  private readonly publish: (present: boolean) => Promise<void>;

  request(): void {
    if (this.stopped) return;
    this.pending = true;
    if (!this.running) {
      this.running = this.flush().finally(() => {
        this.running = undefined;
        if (this.pending && !this.stopped) this.request();
      });
    }
  }

  private async flush(): Promise<void> {
    while (this.pending && !this.stopped) {
      this.pending = false;
      try {
        await this.publish(this.viewers.size > 0);
      } catch {
        console.error('Shared viewer presence synchronization failed.');
        for (const socket of this.viewers) socket.terminate();
        this.pending = false;
        return;
      }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
    try {
      await this.publish(false);
    } catch {
      console.error('Shared viewer presence removal failed; it will expire.');
    }
  }
}
