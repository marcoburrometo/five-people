import {
  PublicRoomSchema,
  PublicWorldEventSchema,
} from '@five-people/contracts';
import { createRoomGame, type RoomScene } from '@five-people/game-engine/scene';
import { initializeAccountUi } from './account.js';
import { describePublicEvent, PublicEventCursor } from './history.js';
import './live.css';

initializeAccountUi();
const parent = document.querySelector<HTMLElement>('#room');
const episodeLabel = document.querySelector<HTMLElement>('#episode');
const status = document.querySelector<HTMLElement>('#status');
const historyList = document.querySelector<HTMLOListElement>('#history-list');
const historyStatus = document.querySelector<HTMLElement>('#history-status');
const castList = document.querySelector<HTMLElement>('#cast-list');
const characterDetails =
  document.querySelector<HTMLElement>('#character-details');
if (
  !parent ||
  !episodeLabel ||
  !status ||
  !historyList ||
  !historyStatus ||
  !castList ||
  !characterDetails
)
  throw new Error('Room elements are missing');
const roomElement = parent;
const episodeElement = episodeLabel;
const statusElement = status;
const historyElement = historyList;
const historyStatusElement = historyStatus;
const castElement = castList;
const detailsElement = characterDetails;
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function run() {
  for (;;) {
    let game: ReturnType<typeof createRoomGame> | undefined;
    let historyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      statusElement.textContent = 'Loading room...';
      const response = await fetch('/api/room', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Room HTTP ${response.status}`);
      const { snapshot, episode } = PublicRoomSchema.parse(
        await response.json(),
      );
      episodeElement.textContent = `${episode.scenario} · ${snapshot.episodeId} · ends ${episode.endsAt}`;
      historyElement.replaceChildren();
      historyStatusElement.textContent =
        snapshot.sequence === 0
          ? 'No events yet.'
          : 'Loading earlier events...';
      const names = new Map(
        snapshot.agents.map((agent) => [agent.id, agent.name]),
      );
      const showCharacter = (agentId: string) => {
        const agent = snapshot.agents.find(
          (candidate) => candidate.id === agentId,
        );
        if (!agent) return;
        const title = document.createElement('h3');
        title.textContent = agent.name;
        detailsElement.replaceChildren(title);
        if (!agent.narrative) {
          const unavailable = document.createElement('p');
          unavailable.textContent =
            'Character details are not available for this episode.';
          detailsElement.append(unavailable);
          return;
        }
        for (const [label, value] of [
          ['Traits', agent.narrative.traits.join(', ')],
          ['Needs', agent.narrative.needs.join('; ')],
          ['Thoughts', agent.narrative.thoughts.join(' ')],
          ['History', agent.narrative.history],
        ]) {
          const paragraph = document.createElement('p');
          const heading = document.createElement('strong');
          heading.textContent = `${label}: `;
          paragraph.append(heading, document.createTextNode(value ?? ''));
          detailsElement.append(paragraph);
        }
      };
      castElement.replaceChildren();
      detailsElement.textContent = 'Select a character to see their details.';
      for (const agent of snapshot.agents) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = agent.name;
        button.addEventListener('pointerenter', () => showCharacter(agent.id));
        button.addEventListener('focus', () => showCharacter(agent.id));
        button.addEventListener('click', () => showCharacter(agent.id));
        castElement.append(button);
      }
      game = createRoomGame(roomElement, snapshot, showCharacter);
      let scene: RoomScene | undefined;
      while (!scene?.sys.isActive()) {
        await delay(50);
        scene = game.scene.getScene('FivePeopleRoom') as RoomScene | undefined;
      }
      const cursor = new PublicEventCursor(snapshot.episodeId);
      let pending: HTMLLIElement[] = [];
      const flushHistory = () => {
        historyTimer = undefined;
        const following =
          historyElement.scrollHeight -
            historyElement.scrollTop -
            historyElement.clientHeight <
          24;
        const fragment = document.createDocumentFragment();
        fragment.append(...pending);
        pending = [];
        historyElement.append(fragment);
        if (following) historyElement.scrollTop = historyElement.scrollHeight;
        historyStatusElement.textContent =
          cursor.sequence < snapshot.sequence
            ? `Loading earlier events (${cursor.sequence} of ${snapshot.sequence})...`
            : `${cursor.sequence} public events`;
      };
      let reset = false;
      while (!reset) {
        statusElement.textContent = 'Connecting...';
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = new URL(`${protocol}//${location.host}/api/events`);
        url.searchParams.set('episode', snapshot.episodeId);
        url.searchParams.set('after', String(cursor.sequence));
        const socket = new WebSocket(url);
        let queue = Promise.resolve();
        socket.onopen = () => {
          statusElement.textContent = 'Live';
        };
        socket.onmessage = (message) => {
          queue = queue
            .then(async () => {
              if (reset) return;
              const event = PublicWorldEventSchema.parse(
                JSON.parse(String(message.data)),
              );
              if (!cursor.accept(event)) return;
              const entry = document.createElement('li');
              const timestamp = new Date(event.occurredAt).toISOString();
              entry.textContent = `#${event.sequence} · ${timestamp} · ${describePublicEvent(event, names)}`;
              pending.push(entry);
              if (historyTimer === undefined)
                historyTimer = setTimeout(flushHistory, 50);
              if (event.sequence > snapshot.sequence)
                await scene.applyPublicEvent(event);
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
      if (historyTimer !== undefined) clearTimeout(historyTimer);
      game?.destroy(true);
    }
  }
}

void run();
