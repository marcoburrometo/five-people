import {
  PublicRoomSchema,
  PublicRoomStatsSchema,
  PublicSuggestionQueueSchema,
  PublicWorldEventSchema,
} from '@five-people/contracts';
import {
  ROOM_TILE_SIZE,
  SCENE_HORIZONTAL_PADDING,
  SCENE_VERTICAL_PADDING,
} from '@five-people/game-engine';
import { createRoomGame, type RoomScene } from '@five-people/game-engine/scene';
import { initializeAccountUi } from './account.js';
import './live-firebase.js';
import {
  applyCharacterUpdates,
  describeCondition,
  describeReflection,
} from './characters.js';
import {
  describePublicEvent,
  EpisodeRecap,
  historyEventCategory,
  LivePlaybackBacklog,
  LiveSceneContext,
  PublicEventCursor,
  showInHistory,
} from './history.js';
import { apiUrl, eventStreamUrl } from './live-transport.js';
import { formatWorkerUptime } from './stats.js';
import { initializeSuggestionDrawer } from './suggestion-drawer.js';
import { initializeTheme } from './theme.js';
import './live.css';
import './experience.css';

initializeTheme();
initializeSuggestionDrawer();
initializeAccountUi();
const uptimeStat = document.querySelector<HTMLElement>('#stat-uptime');
const viewersStat = document.querySelector<HTMLElement>('#stat-viewers');
const contributorsStat =
  document.querySelector<HTMLElement>('#stat-contributors');
if (!uptimeStat || !viewersStat || !contributorsStat)
  throw new Error('Room statistics elements are missing');
const statsElements = {
  uptime: uptimeStat,
  viewers: viewersStat,
  contributors: contributorsStat,
};
let workerStartedAt: string | undefined;
let statsLoading = false;
const renderUptime = () => {
  statsElements.uptime.textContent = workerStartedAt
    ? formatWorkerUptime(workerStartedAt, Date.now())
    : 'Unavailable';
};
async function refreshStats() {
  if (statsLoading) return;
  statsLoading = true;
  try {
    const response = await fetch(apiUrl('/api/stats'), { cache: 'no-store' });
    if (!response.ok)
      throw new Error(`Room statistics HTTP ${response.status}`);
    const stats = PublicRoomStatsSchema.parse(await response.json());
    workerStartedAt = stats.workerStartedAt;
    statsElements.viewers.textContent = stats.viewers.toLocaleString();
    statsElements.contributors.textContent =
      stats.contributors.toLocaleString();
  } catch (error) {
    console.error('Room statistics unavailable:', error);
    workerStartedAt = undefined;
    statsElements.viewers.textContent = 'Unavailable';
    statsElements.contributors.textContent = 'Unavailable';
  } finally {
    renderUptime();
    statsLoading = false;
  }
}
void refreshStats();
setInterval(() => void refreshStats(), 5000);
setInterval(renderUptime, 1000);
const suggestionList =
  document.querySelector<HTMLOListElement>('#suggestions-list');
const suggestionStatus = document.querySelector<HTMLElement>(
  '#suggestions-status',
);
const followThroughList = document.querySelector<HTMLUListElement>(
  '#suggestion-follow-through',
);
if (!suggestionList || !suggestionStatus || !followThroughList)
  throw new Error('Suggestion queue elements are missing');
const queueList = suggestionList;
const queueStatus = suggestionStatus;
const responseList = followThroughList;
let queueLoading = false;
async function refreshSuggestions() {
  if (queueLoading) return;
  queueLoading = true;
  try {
    const response = await fetch(apiUrl('/api/suggestions/queue'), {
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Queue HTTP ${response.status}`);
    const queue = PublicSuggestionQueueSchema.parse(await response.json());
    const fragment = document.createDocumentFragment();
    for (const [index, entry] of queue.entries.entries()) {
      const item = document.createElement('li');
      const position = document.createElement('strong');
      position.textContent =
        index === 0 ? `Next · #${entry.sequence}` : `#${entry.sequence}`;
      const text = document.createElement('span');
      text.textContent = entry.text;
      item.append(position, text);
      fragment.append(item);
    }
    queueList.replaceChildren(fragment);
    const responses = document.createDocumentFragment();
    for (const entry of queue.followThrough ?? []) {
      const item = document.createElement('li');
      const descriptions = {
        processing: 'Interpreting the suggestion',
        'awaiting-response': 'Waiting for an independent character response',
        retrying:
          entry.reason === 'unrelated'
            ? 'Waiting for a relevant response'
            : 'Processing failed; will retry',
        responded: 'Relevant response recorded',
        unsupported: 'Could not interpret or support this suggestion',
      };
      const label =
        entry.sequence !== undefined
          ? `#${entry.sequence} ${entry.text}`
          : entry.legacyEpisodeId
            ? `Earlier suggestion (${entry.legacyEpisodeId})`
            : `Initial suggestion (${entry.initialEpisodeId})`;
      item.textContent = `${label}: ${descriptions[entry.status]}${
        entry.response
          ? ` (episode ${entry.response.episodeId}, event #${entry.response.sequence})`
          : ''
      }`;
      responses.append(item);
    }
    responseList.replaceChildren(responses);
    if (queue.entries.length === 0) {
      queueStatus.textContent = 'No suggestions waiting.';
    } else if (
      queue.nextEligibleAt &&
      Date.parse(queue.nextEligibleAt) > Date.now()
    ) {
      queueStatus.textContent = `${queue.entries.length} waiting · next eligible after ${new Date(queue.nextEligibleAt).toLocaleTimeString()}`;
    } else {
      queueStatus.textContent = `${queue.entries.length} waiting · next eligible now`;
    }
  } catch (error) {
    console.error('Suggestion queue unavailable:', error);
    queueList.replaceChildren();
    responseList.replaceChildren();
    queueStatus.textContent = 'Queue unavailable; retrying...';
  } finally {
    queueLoading = false;
  }
}
window.addEventListener('suggestion-queued', () => void refreshSuggestions());
void refreshSuggestions();
setInterval(() => void refreshSuggestions(), 2000);
const parent = document.querySelector<HTMLElement>('#room');
const placeholder = document.querySelector<HTMLElement>('#room-placeholder');
const episodeLabel = document.querySelector<HTMLElement>('#episode');
const status = document.querySelector<HTMLElement>('#status');
const historyList = document.querySelector<HTMLOListElement>('#history-list');
const historyStatus = document.querySelector<HTMLElement>('#history-status');
const recapStatus = document.querySelector<HTMLElement>('#recap-status');
const recapDevelopments = document.querySelector<HTMLUListElement>(
  '#recap-developments',
);
const recapInteractions = document.querySelector<HTMLUListElement>(
  '#recap-interactions',
);
const castList = document.querySelector<HTMLElement>('#cast-list');
const characterDetails =
  document.querySelector<HTMLElement>('#character-details');
const sceneConditions =
  document.querySelector<HTMLUListElement>('#scene-conditions');
const sceneDialogue = document.querySelector<HTMLElement>('#scene-dialogue');
const sceneAction = document.querySelector<HTMLElement>('#scene-action');
if (
  !parent ||
  !placeholder ||
  !episodeLabel ||
  !status ||
  !historyList ||
  !historyStatus ||
  !recapStatus ||
  !recapDevelopments ||
  !recapInteractions ||
  !castList ||
  !characterDetails ||
  !sceneConditions ||
  !sceneDialogue ||
  !sceneAction
)
  throw new Error('Room elements are missing');
const roomElement = parent;
const placeholderElement = placeholder;
const episodeElement = episodeLabel;
const statusElement = status;
const historyElement = historyList;
const historyStatusElement = historyStatus;
const recapStatusElement = recapStatus;
const recapDevelopmentsElement = recapDevelopments;
const recapInteractionsElement = recapInteractions;
const castElement = castList;
const detailsElement = characterDetails;
const conditionsElement = sceneConditions;
const dialogueElement = sceneDialogue;
const actionElement = sceneAction;
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function run() {
  for (;;) {
    let game: ReturnType<typeof createRoomGame> | undefined;
    let historyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await fetch(apiUrl('/api/room'), { cache: 'no-store' });
      if (!response.ok) throw new Error(`Room HTTP ${response.status}`);
      const { snapshot, episode } = PublicRoomSchema.parse(
        await response.json(),
      );
      roomElement.style.aspectRatio = `${snapshot.map.width * ROOM_TILE_SIZE + SCENE_HORIZONTAL_PADDING} / ${snapshot.map.height * ROOM_TILE_SIZE + SCENE_VERTICAL_PADDING}`;
      episodeElement.dataset.episodeId = episode.id;
      episodeElement.textContent = `${episode.scenario} · ${snapshot.episodeId} · ends ${episode.endsAt}`;
      historyElement.replaceChildren();
      recapDevelopmentsElement.replaceChildren();
      recapInteractionsElement.replaceChildren();
      recapStatusElement.textContent = 'Loading public events...';
      historyStatusElement.textContent =
        snapshot.sequence === 0
          ? 'No events yet.'
          : 'Loading earlier events...';
      const names = new Map(
        snapshot.agents.map((agent) => [agent.id, agent.name]),
      );
      const characters = structuredClone(snapshot.agents);
      const characterButtons = new Map<string, HTMLButtonElement>();
      let selectedCharacter: string | undefined;
      let detailSignature = '';
      const showCharacter = (agentId: string) => {
        const agent = characters.find((candidate) => candidate.id === agentId);
        if (!agent) return;
        selectedCharacter = agentId;
        for (const [id, button] of characterButtons)
          button.setAttribute('aria-pressed', String(id === agentId));
        const signature = JSON.stringify({
          id: agent.id,
          condition: agent.condition
            ? {
                summary: describeCondition(agent.condition),
                personality: agent.condition.personality,
                reflection: agent.condition.reflection,
              }
            : null,
        });
        if (signature === detailSignature) return;
        detailSignature = signature;
        const title = document.createElement('h3');
        title.textContent = agent.name;
        detailsElement.replaceChildren(title);
        const current = document.createElement('p');
        current.textContent = agent.condition
          ? describeCondition(agent.condition)
          : 'Current mood and needs are not available yet.';
        detailsElement.append(current);
        const reflection = document.createElement('p');
        const reflectionHeading = document.createElement('strong');
        reflectionHeading.textContent = 'Public reflection: ';
        reflection.append(
          reflectionHeading,
          document.createTextNode(
            agent.condition?.reflection
              ? `${describeReflection(agent.condition.reflection)} (recorded at event #${agent.condition.reflection.basedOnSequence})`
              : 'Not available yet.',
          ),
        );
        detailsElement.append(reflection);
        if (agent.condition) {
          const personality = document.createElement('p');
          personality.textContent = `Evolving personality: Sociability ${agent.condition.personality.sociability}/100 · Reactivity ${agent.condition.personality.reactivity}/100`;
          detailsElement.append(personality);
        }
        if (!agent.narrative) {
          const unavailable = document.createElement('p');
          unavailable.textContent =
            'Character details are not available for this episode.';
          detailsElement.append(unavailable);
          return;
        }
        for (const [label, value] of [
          ['Background traits', agent.narrative.traits.join(', ')],
          ['Long-term needs', agent.narrative.needs.join('; ')],
          ['Background perspective', agent.narrative.thoughts.join(' ')],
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
      const refreshCharacterButtons = () => {
        for (const agent of characters) {
          const button = characterButtons.get(agent.id);
          if (!button) continue;
          const name = document.createElement('span');
          name.className = 'cast-name';
          name.textContent = agent.name;
          const condition = document.createElement('span');
          condition.className = 'cast-condition';
          condition.textContent = agent.condition
            ? describeCondition(agent.condition)
            : 'Current mood and needs unavailable';
          button.replaceChildren(name, condition);
        }
      };
      for (const agent of characters) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('pointerenter', () => showCharacter(agent.id));
        button.addEventListener('focus', () => showCharacter(agent.id));
        button.addEventListener('click', () => showCharacter(agent.id));
        castElement.append(button);
        characterButtons.set(agent.id, button);
      }
      refreshCharacterButtons();
      game = createRoomGame(roomElement, snapshot, showCharacter);
      let scene: RoomScene | undefined;
      while (!scene?.sys.isActive()) {
        await delay(50);
        scene = game.scene.getScene('FivePeopleRoom') as RoomScene | undefined;
      }
      placeholderElement.hidden = true;
      const cursor = new PublicEventCursor(snapshot.episodeId);
      const recap = new EpisodeRecap();
      const sceneContext = new LiveSceneContext(snapshot);
      const renderSceneContext = () => {
        const view = sceneContext.view();
        conditionsElement.replaceChildren(
          ...view.conditions.map((condition) => {
            const item = document.createElement('li');
            item.textContent = condition;
            return item;
          }),
        );
        const loading = cursor.sequence < snapshot.sequence;
        dialogueElement.textContent = view.dialogue
          ? `#${view.dialogue.sequence} · ${describePublicEvent(view.dialogue, names)}`
          : loading
            ? 'Loading public events...'
            : 'No public dialogue yet.';
        actionElement.textContent = view.action
          ? `#${view.action.sequence} · ${describePublicEvent(view.action, names)}`
          : loading
            ? 'Loading public events...'
            : 'No visible action yet.';
      };
      renderSceneContext();
      let visibleEvents = 0;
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
            : `${visibleEvents} shown · ${cursor.sequence} public events processed`;
        const loading = cursor.sequence < snapshot.sequence;
        recapStatusElement.textContent = loading
          ? 'Loading earlier events; recap may be incomplete.'
          : 'Latest public highlights, updated live.';
        const highlights = recap.highlights();
        renderSceneContext();
        const renderHighlights = (
          list: HTMLUListElement,
          events: typeof highlights.developments,
          emptyText: string,
        ) => {
          const entries = events.map((event) => {
            const item = document.createElement('li');
            item.textContent = `#${event.sequence} · ${describePublicEvent(event, names)}`;
            return item;
          });
          if (entries.length === 0) {
            const empty = document.createElement('li');
            empty.textContent = loading ? 'Loading...' : emptyText;
            entries.push(empty);
          }
          list.replaceChildren(...entries);
        };
        renderHighlights(
          recapDevelopmentsElement,
          highlights.developments,
          'No scene developments recorded yet.',
        );
        renderHighlights(
          recapInteractionsElement,
          highlights.interactions,
          'No public interactions recorded yet.',
        );
      };
      if (snapshot.sequence === 0) flushHistory();
      let reset = false;
      while (!reset) {
        statusElement.textContent = 'Connecting...';
        statusElement.dataset.state = 'connecting';
        const url = eventStreamUrl();
        url.searchParams.set('episode', snapshot.episodeId);
        url.searchParams.set('after', String(cursor.sequence));
        const socket = new WebSocket(url);
        let queue = Promise.resolve();
        const backlog = new LivePlaybackBacklog();
        socket.onopen = () => {
          statusElement.textContent = 'Live';
          statusElement.dataset.state = 'live';
        };
        socket.onmessage = (message) => {
          if (reset) return;
          let event: ReturnType<typeof PublicWorldEventSchema.parse>;
          try {
            event = PublicWorldEventSchema.parse(
              JSON.parse(String(message.data)),
            );
          } catch (error) {
            console.error('Playback interrupted:', error);
            reset = true;
            socket.close();
            return;
          }
          if (!backlog.add(event.sequence, snapshot.sequence)) {
            statusElement.textContent = 'Catching up to live...';
            statusElement.dataset.state = 'connecting';
            reset = true;
            socket.close();
            return;
          }
          queue = queue
            .then(async () => {
              if (reset) return;
              if (!cursor.accept(event)) return;
              recap.add(event);
              sceneContext.add(event, event.sequence > snapshot.sequence);
              if (showInHistory(event)) {
                const entry = document.createElement('li');
                if (event.sequence > snapshot.sequence)
                  entry.classList.add('history-entry-new');
                const category = historyEventCategory(event);
                const metadata = document.createElement('div');
                metadata.className = 'history-meta';
                const label = document.createElement('span');
                label.className = 'history-category';
                label.dataset.kind = category.kind;
                label.textContent = category.label;
                const timestamp = document.createElement('time');
                timestamp.dateTime = event.occurredAt;
                timestamp.textContent = `#${event.sequence} · ${new Date(event.occurredAt).toISOString()}`;
                metadata.append(label, timestamp);
                const description = document.createElement('p');
                description.className = 'history-description';
                description.textContent = describePublicEvent(event, names);
                entry.append(metadata, description);
                pending.push(entry);
                visibleEvents += 1;
              }
              if (historyTimer === undefined)
                historyTimer = setTimeout(flushHistory, 50);
              if (event.sequence > snapshot.sequence) {
                applyCharacterUpdates(characters, event);
                refreshCharacterButtons();
                if (selectedCharacter) showCharacter(selectedCharacter);
                await scene.applyPublicEvent(event);
              }
            })
            .finally(() => backlog.complete(event.sequence, snapshot.sequence))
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
            statusElement.dataset.state = 'connecting';
          };
        });
        await queue;
        if (close.code === 4001 || close.code === 1008) reset = true;
        if (!reset) {
          statusElement.textContent = 'Reconnecting...';
          statusElement.dataset.state = 'connecting';
          await delay(1000);
        }
      }
    } catch (error) {
      console.error('Room unavailable:', error);
      if (historyTimer !== undefined) {
        clearTimeout(historyTimer);
        historyTimer = undefined;
      }
      statusElement.textContent = 'Room unavailable; retrying...';
      statusElement.dataset.state = 'error';
      episodeElement.textContent = 'Episode unavailable; reconnecting...';
      delete episodeElement.dataset.episodeId;
      placeholderElement.hidden = false;
      placeholderElement.replaceChildren();
      const heading = document.createElement('strong');
      heading.textContent = 'The room is unavailable';
      const detail = document.createElement('span');
      detail.textContent =
        'Trying to reconnect. If this continues, check that the local API is running.';
      placeholderElement.append(heading, detail);
      conditionsElement.replaceChildren();
      const unavailable = document.createElement('li');
      unavailable.textContent = 'Scene unavailable';
      conditionsElement.append(unavailable);
      dialogueElement.textContent = 'Public dialogue unavailable.';
      actionElement.textContent = 'Visible actions unavailable.';
      historyStatusElement.textContent = 'History unavailable; retrying...';
      recapStatusElement.textContent = 'Room unavailable; retrying...';
      historyElement.replaceChildren();
      recapDevelopmentsElement.replaceChildren();
      recapInteractionsElement.replaceChildren();
      castElement.replaceChildren();
      detailsElement.textContent = 'Character details unavailable; retrying...';
      await delay(1000);
    } finally {
      if (historyTimer !== undefined) clearTimeout(historyTimer);
      game?.destroy(true);
    }
  }
}

void run();
