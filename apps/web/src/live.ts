import {
  PublicEpisodeRecapSchema,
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
import type {
  createRoomGame as createRoomGameType,
  RoomScene,
} from '@five-people/game-engine/scene';
import { initializeAccountUi } from './account.js';
import './live-firebase.js';
import {
  applyCharacterUpdates,
  describeCondition,
  describeReflection,
} from './characters.js';
import { initializeFullscreen } from './fullscreen.js';
import {
  EpisodeRecap,
  formatHistoryTime,
  historyEventCategory,
  LivePlaybackBacklog,
  LiveSceneContext,
  PublicEventCursor,
  PublicEventDescriptions,
  showInHistory,
} from './history.js';
import { followHistory } from './history-scroll.js';
import { apiUrl, eventStreamUrl } from './live-transport.js';
import { createPremiseView } from './premise.js';
import { initializeShareRoom } from './share.js';
import { initializeSound } from './sound.js';
import { createStoryElapsedView } from './stats.js';
import { createSuggestionCastView } from './suggestion-cast.js';
import { initializeSuggestionDrawer } from './suggestion-drawer.js';
import { createSuggestionQueueView } from './suggestion-queue.js';
import { initializeTheme } from './theme.js';
import './live.css';
import './experience.css';

initializeTheme();
initializeSound();
initializeSuggestionDrawer();
initializeAccountUi();
initializeFullscreen();
initializeShareRoom();
const suggestionCast = createSuggestionCastView();
const storyElapsedStat = document.querySelector<HTMLElement>(
  '#stat-story-elapsed',
);
const viewersStat = document.querySelector<HTMLElement>('#stat-viewers');
const contributorsStat =
  document.querySelector<HTMLElement>('#stat-contributors');
if (!storyElapsedStat || !viewersStat || !contributorsStat)
  throw new Error('Room statistics elements are missing');
const storyElapsed = createStoryElapsedView(storyElapsedStat, Date.now);
const statsElements = {
  viewers: viewersStat,
  contributors: contributorsStat,
};
let statsLoading = false;
async function refreshStats() {
  if (statsLoading) return;
  statsLoading = true;
  try {
    const response = await fetch(apiUrl('/api/stats'), { cache: 'no-store' });
    if (!response.ok)
      throw new Error(`Room statistics HTTP ${response.status}`);
    const stats = PublicRoomStatsSchema.parse(await response.json());
    statsElements.viewers.textContent = stats.viewers.toLocaleString();
    statsElements.contributors.textContent =
      stats.contributors.toLocaleString();
  } catch (error) {
    console.error('Room statistics unavailable:', error);
    statsElements.viewers.textContent = 'Unavailable';
    statsElements.contributors.textContent = 'Unavailable';
  } finally {
    statsLoading = false;
  }
}
void refreshStats();
setInterval(() => void refreshStats(), 5000);
setInterval(storyElapsed.render, 1000);
const suggestionQueue = createSuggestionQueueView();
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
    suggestionQueue.render(queue);
  } catch (error) {
    console.error('Suggestion queue unavailable:', error);
    suggestionQueue.unavailable();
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
const premiseLabel = document.querySelector<HTMLElement>('#episode-premise');
const status = document.querySelector<HTMLElement>('#status');
const historyList = document.querySelector<HTMLOListElement>('#history-list');
const historyReturnLive = document.querySelector<HTMLButtonElement>(
  '#history-return-live',
);
const historyStatus = document.querySelector<HTMLElement>('#history-status');
const recapStatus = document.querySelector<HTMLElement>('#recap-status');
const recapSummary = document.querySelector<HTMLElement>('#recap-summary');
const recapHighlights =
  document.querySelector<HTMLUListElement>('#recap-highlights');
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
  !premiseLabel ||
  !status ||
  !historyList ||
  !historyReturnLive ||
  !historyStatus ||
  !recapStatus ||
  !recapSummary ||
  !recapHighlights ||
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
const premise = createPremiseView(
  premiseLabel,
  () => episodeElement.dataset.episodeId,
);
window.addEventListener('premise-published', () => void premise.refresh());
setInterval(() => void premise.refresh(), 15_000);
const statusElement = status;
const historyElement = historyList;
const historyFollowing = followHistory(historyElement, historyReturnLive);
const historyStatusElement = historyStatus;
const recapStatusElement = recapStatus;
const recapSummaryElement = recapSummary;
const recapHighlightsElement = recapHighlights;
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
    storyElapsed.clear();
    suggestionCast.loading();
    let game: ReturnType<typeof createRoomGameType> | undefined;
    let historyTimer: ReturnType<typeof setTimeout> | undefined;
    let stopCastRefresh: (() => void) | undefined;
    try {
      const response = await fetch(apiUrl('/api/room'), { cache: 'no-store' });
      if (!response.ok) throw new Error(`Room HTTP ${response.status}`);
      const { snapshot, episode } = PublicRoomSchema.parse(
        await response.json(),
      );
      suggestionCast.render(snapshot.agents);
      storyElapsed.setStart(episode.startsAt);
      const sceneModulePromise = import('@five-people/game-engine/scene');
      roomElement.style.aspectRatio = `${snapshot.map.width * ROOM_TILE_SIZE + SCENE_HORIZONTAL_PADDING} / ${snapshot.map.height * ROOM_TILE_SIZE + SCENE_VERTICAL_PADDING}`;
      episodeElement.dataset.episodeId = episode.id;
      episodeElement.textContent = `${episode.scenario} · ${snapshot.episodeId} · ends ${episode.endsAt}`;
      void premise.refresh();
      historyElement.replaceChildren();
      historyFollowing.reset();
      recapDevelopmentsElement.replaceChildren();
      recapInteractionsElement.replaceChildren();
      recapStatusElement.textContent = 'Loading public events...';
      recapSummaryElement.textContent =
        'The recap will be generated every 50 public events.';
      recapHighlightsElement.replaceChildren();
      historyStatusElement.textContent =
        snapshot.sequence === 0
          ? 'No events yet.'
          : 'Loading earlier events...';
      const eventDescriptions = new PublicEventDescriptions(snapshot);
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
          narrative: agent.narrative,
          profile: agent.profile,
          reviewedProfile: agent.reviewedProfile,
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
        if (agent.reviewedProfile) {
          for (const [label, value] of [
            ['Role', agent.reviewedProfile.role],
            ['Age', agent.reviewedProfile.age?.toString() ?? 'Not published'],
            ['Traits', agent.reviewedProfile.traits.join(', ')],
            ['History', agent.reviewedProfile.history],
            [
              'Public goal',
              agent.reviewedProfile.publicGoal ?? 'Not published',
            ],
          ] as const) {
            const paragraph = document.createElement('p');
            const heading = document.createElement('strong');
            heading.textContent = `${label}: `;
            paragraph.append(heading, document.createTextNode(value));
            detailsElement.append(paragraph);
          }
        } else if (agent.profile) {
          if (agent.profile.role) {
            const role = document.createElement('p');
            role.textContent = `Role: ${agent.profile.role}`;
            detailsElement.append(role);
          }
          if (agent.profile.traits.length) {
            const traits = document.createElement('p');
            traits.textContent = `Traits: ${agent.profile.traits.join(', ')}`;
            detailsElement.append(traits);
          }
        }
        if (!agent.narrative && !agent.profile && !agent.reviewedProfile) {
          const unavailable = document.createElement('p');
          unavailable.textContent =
            'Character profiles have not been published for this episode.';
          detailsElement.append(unavailable);
          return;
        }
        if (!agent.narrative) {
          if (!agent.reviewedProfile) {
            const unavailable = document.createElement('p');
            unavailable.textContent =
              'Character history has not been published yet.';
            detailsElement.append(unavailable);
          }
          return;
        }
        for (const [label, value] of [
          ...(!agent.reviewedProfile
            ? ([
                ['Background traits', agent.narrative.traits.join(', ')],
              ] as const)
            : []),
          ['Long-term needs', agent.narrative.needs.join('; ')],
          ['Background perspective', agent.narrative.thoughts.join(' ')],
          ...(!agent.reviewedProfile
            ? ([['History', agent.narrative.history]] as const)
            : []),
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
      let castRefreshActive = true;
      let castRefreshInFlight = false;
      const refreshCast = async () => {
        if (castRefreshInFlight) return;
        castRefreshInFlight = true;
        try {
          const response = await fetch(apiUrl('/api/room'), {
            cache: 'no-store',
          });
          if (!response.ok) throw new Error(`Room HTTP ${response.status}`);
          const updated = PublicRoomSchema.parse(await response.json());
          if (!castRefreshActive || updated.episode.id !== episode.id) return;
          for (const agent of characters) {
            const current = updated.snapshot.agents.find(
              (candidate) => candidate.id === agent.id,
            );
            if (!current) continue;
            if (current.reviewedProfile)
              agent.reviewedProfile = current.reviewedProfile;
            else delete agent.reviewedProfile;
          }
          if (selectedCharacter) showCharacter(selectedCharacter);
        } catch (error) {
          console.error('Public cast refresh failed:', error);
        } finally {
          castRefreshInFlight = false;
        }
      };
      const onCastPublished = () => void refreshCast();
      window.addEventListener('cast-published', onCastPublished);
      const castTimer = setInterval(onCastPublished, 15_000);
      stopCastRefresh = () => {
        castRefreshActive = false;
        clearInterval(castTimer);
        window.removeEventListener('cast-published', onCastPublished);
      };
      game = (await sceneModulePromise).createRoomGame(
        roomElement,
        snapshot,
        showCharacter,
      );
      let scene: RoomScene | undefined;
      while (!scene?.sys.isActive()) {
        await delay(50);
        scene = game.scene.getScene('FivePeopleRoom') as RoomScene | undefined;
      }
      placeholderElement.hidden = true;
      const cursor = new PublicEventCursor(snapshot.episodeId);
      const recap = new EpisodeRecap();
      const sceneContext = new LiveSceneContext(snapshot);
      const liveRecapCache = new Map<
        number,
        ReturnType<typeof PublicEpisodeRecapSchema.parse>
      >();
      const renderLiveRecap = (
        liveRecap: ReturnType<typeof PublicEpisodeRecapSchema.parse>,
      ) => {
        recapSummaryElement.textContent = liveRecap.summary;
        recapHighlightsElement.replaceChildren(
          ...liveRecap.highlights.map((text) => {
            const item = document.createElement('li');
            item.textContent = text;
            return item;
          }),
        );
        recapStatusElement.textContent = `Episode recap through public event ${liveRecap.throughSequence}.`;
      };
      const liveRecapInFlight = new Set<number>();
      const refreshLiveRecap = async (sequence: number) => {
        const boundary = Math.floor(sequence / 50) * 50;
        if (boundary < 50 || liveRecapInFlight.has(boundary)) return;
        if (liveRecapCache.has(boundary)) {
          const cached = liveRecapCache.get(boundary);
          if (cached) renderLiveRecap(cached);
          return;
        }
        liveRecapInFlight.add(boundary);
        recapStatusElement.textContent = `Generating episode recap through event ${boundary}...`;
        try {
          const response = await fetch(
            apiUrl(
              `/api/replays/${encodeURIComponent(snapshot.episodeId)}/recap?through=${boundary}`,
            ),
            { cache: 'no-store' },
          );
          if (!response.ok)
            throw new Error(`Live recap HTTP ${response.status}`);
          const liveRecap = PublicEpisodeRecapSchema.parse(
            await response.json(),
          );
          liveRecapCache.set(boundary, liveRecap);
          renderLiveRecap(liveRecap);
        } catch (error) {
          console.error('Live episode recap unavailable:', error);
          recapStatusElement.textContent = `Episode recap unavailable at event ${boundary}; retrying on the next update.`;
        } finally {
          liveRecapInFlight.delete(boundary);
        }
      };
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
          ? `#${view.dialogue.sequence} · ${eventDescriptions.describe(view.dialogue)}`
          : loading
            ? 'Loading public events...'
            : 'No public dialogue yet.';
        actionElement.textContent = view.action
          ? `#${view.action.sequence} · ${eventDescriptions.describe(view.action)}`
          : loading
            ? 'Loading public events...'
            : 'No visible action yet.';
      };
      renderSceneContext();
      void refreshLiveRecap(snapshot.sequence);
      let visibleEvents = 0;
      let pending: HTMLLIElement[] = [];
      const flushHistory = () => {
        historyTimer = undefined;
        const fragment = document.createDocumentFragment();
        fragment.append(...pending);
        pending = [];
        historyFollowing.append(fragment);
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
            item.textContent = `#${event.sequence} · ${eventDescriptions.describe(event)}`;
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
              eventDescriptions.add(event);
              recap.add(event);
              if (cursor.sequence % 50 === 0)
                void refreshLiveRecap(cursor.sequence);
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
                timestamp.title = new Date(event.occurredAt).toISOString();
                timestamp.textContent = `#${event.sequence} · ${formatHistoryTime(event.occurredAt)}`;
                metadata.append(label, timestamp);
                const description = document.createElement('p');
                description.className = 'history-description';
                description.textContent = eventDescriptions.describe(event);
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
      suggestionCast.unavailable();
      storyElapsed.clear();
      if (historyTimer !== undefined) {
        clearTimeout(historyTimer);
        historyTimer = undefined;
      }
      if (statusElement.dataset.state !== 'error')
        statusElement.textContent = 'Room unavailable; retrying...';
      statusElement.dataset.state = 'error';
      episodeElement.textContent = 'Episode unavailable; reconnecting...';
      delete episodeElement.dataset.episodeId;
      void premise.refresh();
      if (
        placeholderElement.hidden ||
        placeholderElement.firstElementChild?.textContent !==
          'The room is unavailable'
      ) {
        placeholderElement.hidden = false;
        const heading = document.createElement('strong');
        heading.textContent = 'The room is unavailable';
        const detail = document.createElement('span');
        detail.textContent =
          'Trying to reconnect. Check your connection or try again later.';
        placeholderElement.replaceChildren(heading, detail);
      }
      conditionsElement.replaceChildren();
      const unavailable = document.createElement('li');
      unavailable.textContent = 'Scene unavailable';
      conditionsElement.append(unavailable);
      dialogueElement.textContent = 'Public dialogue unavailable.';
      actionElement.textContent = 'Visible actions unavailable.';
      if (
        historyStatusElement.textContent !== 'History unavailable; retrying...'
      )
        historyStatusElement.textContent = 'History unavailable; retrying...';
      recapStatusElement.textContent = 'Room unavailable; retrying...';
      recapSummaryElement.textContent =
        'The recap is unavailable while the room is reconnecting.';
      recapHighlightsElement.replaceChildren();
      historyElement.replaceChildren();
      historyFollowing.reset();
      recapDevelopmentsElement.replaceChildren();
      recapInteractionsElement.replaceChildren();
      castElement.replaceChildren();
      detailsElement.textContent = 'Character details unavailable; retrying...';
      await delay(1000);
    } finally {
      stopCastRefresh?.();
      if (historyTimer !== undefined) clearTimeout(historyTimer);
      game?.destroy(true);
    }
  }
}

void run();
