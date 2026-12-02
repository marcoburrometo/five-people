import type { PublicWorldEvent } from '@five-people/contracts';

export class ReplayPlayer {
  private position = 0;
  private playing = false;
  private requestedSeek: number | undefined;
  private running = false;
  private speed = 1;
  private readonly events: readonly PublicWorldEvent[];
  private readonly renderer: {
    reset(): Promise<void>;
    apply(event: PublicWorldEvent, instant: boolean): Promise<void>;
    setSpeed(speed: number): void;
  };
  private readonly onChange: (position: number, playing: boolean) => void;
  private readonly onError: (error: unknown) => void;

  constructor(
    events: readonly PublicWorldEvent[],
    renderer: {
      reset(): Promise<void>;
      apply(event: PublicWorldEvent, instant: boolean): Promise<void>;
      setSpeed(speed: number): void;
    },
    onChange: (position: number, playing: boolean) => void,
    onError: (error: unknown) => void,
  ) {
    this.events = events;
    this.renderer = renderer;
    this.onChange = onChange;
    this.onError = onError;
  }

  play() {
    if (this.events.length === 0) return;
    if (
      this.position === this.events.length &&
      this.requestedSeek === undefined
    )
      this.requestedSeek = 0;
    this.playing = true;
    this.onChange(this.position, this.playing);
    this.start();
  }

  pause() {
    this.playing = false;
    this.onChange(this.position, this.playing);
  }

  seek(position: number) {
    if (
      !Number.isInteger(position) ||
      position < 0 ||
      position > this.events.length
    )
      throw new RangeError('Invalid replay position');
    this.playing = false;
    this.requestedSeek = position;
    this.onChange(this.position, this.playing);
    this.start();
  }

  setSpeed(speed: number) {
    if (![1, 2, 4].includes(speed))
      throw new RangeError('Invalid replay speed');
    this.speed = speed;
    this.renderer.setSpeed(speed);
  }

  private start() {
    if (this.running) return;
    this.running = true;
    void this.run()
      .catch((error: unknown) => {
        this.playing = false;
        this.requestedSeek = undefined;
        this.onError(error);
      })
      .finally(() => {
        this.running = false;
        if (this.requestedSeek !== undefined || this.playing) this.start();
      });
  }

  private async run() {
    while (this.requestedSeek !== undefined || this.playing) {
      if (this.requestedSeek !== undefined) {
        const target = this.requestedSeek;
        this.requestedSeek = undefined;
        await this.renderer.reset();
        this.position = 0;
        while (this.position < target && this.requestedSeek === undefined) {
          await this.renderer.apply(this.eventAtPosition(), true);
          this.position += 1;
        }
        this.onChange(this.position, this.playing);
        continue;
      }
      if (this.position === this.events.length) {
        this.playing = false;
        this.onChange(this.position, false);
        continue;
      }
      await this.renderer.apply(this.eventAtPosition(), false);
      this.position += 1;
      this.onChange(this.position, this.playing);
      if (this.playing && this.requestedSeek === undefined)
        await new Promise<void>((resolve) =>
          setTimeout(resolve, 300 / this.speed),
        );
    }
  }

  private eventAtPosition(): PublicWorldEvent {
    const event = this.events[this.position];
    if (!event) throw new Error('Replay event missing');
    return event;
  }
}
