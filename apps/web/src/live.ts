import {
  PublicRoomSchema,
  PublicWorldEventSchema,
} from '@five-people/contracts';
import { createRoomGame, type RoomScene } from '@five-people/game-engine/scene';
import './live.css';

const parent = document.querySelector<HTMLElement>('#room');
const episodeLabel = document.querySelector<HTMLElement>('#episode');
const status = document.querySelector<HTMLElement>('#status');
if (!parent || !episodeLabel || !status)
  throw new Error('Room elements are missing');
const roomElement = parent;
const episodeElement = episodeLabel;
const statusElement = status;
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function run() {
  for (;;) {
    let game: ReturnType<typeof createRoomGame> | undefined;
    try {
      statusElement.textContent = 'Loading room...';
      const response = await fetch('/api/room', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Room HTTP ${response.status}`);
      const { snapshot, episode } = PublicRoomSchema.parse(
        await response.json(),
      );
      episodeElement.textContent = `${episode.scenario} · ${snapshot.episodeId} · ends ${episode.endsAt}`;
      game = createRoomGame(roomElement, snapshot);
      let scene: RoomScene | undefined;
      while (!scene?.sys.isActive()) {
        await delay(50);
        scene = game.scene.getScene('FivePeopleRoom') as RoomScene | undefined;
      }
      let cursor = snapshot.sequence;
      let reset = false;
      while (!reset) {
        statusElement.textContent = 'Connecting...';
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = new URL(`${protocol}//${location.host}/api/events`);
        url.searchParams.set('episode', snapshot.episodeId);
        url.searchParams.set('after', String(cursor));
        const socket = new WebSocket(url);
        let queue = Promise.resolve();
        socket.onopen = () => {
          statusElement.textContent = 'Live';
        };
        socket.onmessage = (message) => {
          queue = queue
            .then(async () => {
              const event = PublicWorldEventSchema.parse(
                JSON.parse(String(message.data)),
              );
              if (event.episodeId !== snapshot.episodeId)
                throw new Error('Unexpected episode');
              if (event.sequence <= cursor) return;
              if (event.sequence !== cursor + 1) throw new Error('Event gap');
              await scene.applyPublicEvent(event);
              cursor = event.sequence;
            })
            .catch((error: unknown) => {
              console.error('Playback interrupted:', error);
              reset = true;
              socket.close();
            });
        };
        const close = await new Promise<CloseEvent>((resolve) => {
          socket.onclose = resolve;
          socket.onerror = () => {
            statusElement.textContent = 'Reconnecting...';
          };
        });
        await queue;
        if (close.code === 4001 || close.code === 1008) reset = true;
        if (!reset) {
          statusElement.textContent = 'Reconnecting...';
          await delay(1000);
        }
      }
    } catch (error) {
      console.error('Room unavailable:', error);
      statusElement.textContent = 'Room unavailable; retrying...';
      await delay(1000);
    } finally {
      game?.destroy(true);
    }
  }
}

void run();
