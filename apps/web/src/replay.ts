import {
  PublicReplaySchema,
  type PublicSnapshot,
  type PublicWorldEvent,
  PublicWorldEventSchema,
} from '@five-people/contracts';
import {
  ROOM_TILE_SIZE,
  SCENE_HORIZONTAL_PADDING,
  SCENE_VERTICAL_PADDING,
} from '@five-people/game-engine';
import type {
  createRoomGame as createRoomGameType,
  RoomScene,
} from '@five-people/game-engine/scene';
import { describePublicEvent, PublicEventCursor } from './history.js';
import './live-firebase.js';
import { apiUrl, eventStreamUrl } from './live-transport.js';
import { createPremiseView } from './premise.js';
import { ReplayPlayer } from './replay-player.js';
import { initializeTheme } from './theme.js';
import './live.css';
import './experience.css';
import './replay.css';

initializeTheme();

function element<T extends HTMLElement>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing replay element ${selector}`);
  return result;
}

const room = element<HTMLElement>('#room');
const episodeLabel = element<HTMLElement>('#episode');
const premiseLabel = element<HTMLElement>('#episode-premise');
const status = element<HTMLElement>('#status');
const play = element<HTMLButtonElement>('#play');
const timeline = element<HTMLInputElement>('#timeline');
const positionLabel = element<HTMLOutputElement>('#position');
const speed = element<HTMLSelectElement>('#speed');
const eventLabel = element<HTMLElement>('#event');

function loadEvents(
  episodeId: string,
  through: number,
): Promise<PublicWorldEvent[]> {
  if (through === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const url = eventStreamUrl();
    url.searchParams.set('episode', episodeId);
    url.searchParams.set('after', '0');
    const socket = new WebSocket(url);
    const cursor = new PublicEventCursor(episodeId);
    const events: PublicWorldEvent[] = [];
    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(events);
    };
    const resetTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => finish(new Error('Public event stream timed out')),
        30_000,
      );
    };
    resetTimeout();
    socket.onmessage = ({ data }) => {
      if (finished) return;
      try {
        const event = PublicWorldEventSchema.parse(JSON.parse(String(data)));
        if (!cursor.accept(event)) return;
        events.push(event);
        status.textContent = `Loading public history: ${events.length} of ${through} events`;
        resetTimeout();
        if (event.sequence === through) finish();
      } catch (error) {
        finish(
          error instanceof Error ? error : new Error('Invalid public event'),
        );
      }
    };
    socket.onerror = () => finish(new Error('Public event stream unavailable'));
    socket.onclose = (event) =>
      finish(
        new Error(
          event.code === 4001
            ? 'Episode changed; reload to replay the current story'
            : 'Public event stream closed before history loaded',
        ),
      );
  });
}

async function main() {
  const response = await fetch(apiUrl('/api/replay'), { cache: 'no-store' });
  if (!response.ok) throw new Error(`Replay HTTP ${response.status}`);
  const { episode, snapshot, throughSequence } = PublicReplaySchema.parse(
    await response.json(),
  );
  episodeLabel.textContent = `${episode.scenario} · ${episode.id} · captured through event ${throughSequence}`;
  void createPremiseView(premiseLabel, () => episode.id).refresh();
  room.style.aspectRatio = `${snapshot.map.width * ROOM_TILE_SIZE + SCENE_HORIZONTAL_PADDING} / ${snapshot.map.height * ROOM_TILE_SIZE + SCENE_VERTICAL_PADDING}`;
  const [events, sceneModule] = await Promise.all([
    loadEvents(episode.id, throughSequence),
    import('@five-people/game-engine/scene'),
  ]);
  const names = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  let game: ReturnType<typeof createRoomGameType>;
  let scene: RoomScene;
  let currentSpeed = 1;
  const reset = async (initial: PublicSnapshot) => {
    if (game) {
      game.destroy(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    game = sceneModule.createRoomGame(room, initial);
    const deadline = Date.now() + 10_000;
    do {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      scene = game.scene.getScene('FivePeopleRoom') as RoomScene;
      if (Date.now() > deadline)
        throw new Error('Replay renderer did not start');
    } while (!scene?.sys.isActive());
    scene.time.timeScale = currentSpeed;
    scene.tweens.timeScale = currentSpeed;
  };
  await reset(snapshot);
  let playing = false;
  const player = new ReplayPlayer(
    events,
    {
      reset: () => reset(snapshot),
      apply: (event, instant) => scene.applyPublicEvent(event, instant),
      setSpeed: (value) => {
        currentSpeed = value;
        scene.time.timeScale = value;
        scene.tweens.timeScale = value;
      },
    },
    (position, isPlaying) => {
      playing = isPlaying;
      play.textContent = isPlaying
        ? 'Pause'
        : position === events.length && position > 0
          ? 'Replay'
          : 'Play';
      timeline.value = String(position);
      positionLabel.textContent = `Event ${position} of ${events.length}`;
      const event = events[position - 1];
      eventLabel.textContent = event
        ? `#${event.sequence} · ${new Date(event.occurredAt).toISOString()} · ${describePublicEvent(event, names)}`
        : 'Beginning of story';
    },
    (error) => {
      console.error('Replay interrupted:', error);
      status.textContent = 'Replay interrupted; reload to try again.';
      play.disabled = true;
      timeline.disabled = true;
      speed.disabled = true;
    },
  );
  timeline.max = String(events.length);
  play.disabled = events.length === 0;
  timeline.disabled = events.length === 0;
  speed.disabled = events.length === 0;
  positionLabel.textContent = `Event 0 of ${events.length}`;
  status.textContent = events.length
    ? 'Ready to replay.'
    : 'No public events yet.';
  play.addEventListener('click', () =>
    playing ? player.pause() : player.play(),
  );
  timeline.addEventListener('input', () => player.seek(Number(timeline.value)));
  speed.addEventListener('change', () => player.setSpeed(Number(speed.value)));
}

void main().catch((error: unknown) => {
  console.error('Replay unavailable:', error);
  status.textContent = `Replay unavailable: ${error instanceof Error ? error.message : 'unknown error'}.`;
});
