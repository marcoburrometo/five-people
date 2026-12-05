import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { createPublicReflectionProvider } from '../apps/api/src/reflections.ts';
import { episodeAt, LiveRoom } from '../apps/api/src/room.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import { describeCondition } from '../apps/web/src/characters.ts';
import {
  buildAgentContext,
  DailyBudget,
} from '../packages/agent-engine/src/index.ts';
import {
  createFakeProvider,
  createScriptedFakeProvider,
} from '../packages/ai-provider/src/index.ts';
import {
  PublicReflectionDecisionSchema,
  PublicSnapshotSchema,
  toPublicSnapshot,
  toPublicWorldEvent,
  WorldEventSchema,
} from '../packages/contracts/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import {
  applySceneChange,
  createSeededRandom,
  reduceWorld,
  replayWorldEvents,
} from '../packages/world-engine/src/index.ts';

test('episodes switch at UTC midnight and last exactly 24 hours', () => {
  const first = episodeAt(new Date('2035-05-01T23:59:59.999Z'));
  const second = episodeAt(new Date('2035-05-02T00:00:00.000Z'));
  assert.equal(first.endsAt, second.startsAt);
  assert.equal(Date.parse(first.endsAt) - Date.parse(first.startsAt), 86400000);
  assert.notEqual(first.id, second.id);
  assert.equal(first.scenarioId, 'the-open-office');
});

test('generated public profiles use only allowlisted details and exclude initial prompts and private facts', () => {
  const setup = {
    premise: 'A new team gathers.',
    cast: ['Ava', 'Bea', 'Cora', 'Dara', 'Eva'].map((name, index) => ({
      name,
      role: [
        'designer',
        'doctor',
        'manager',
        'invented private role',
        'engineer',
      ][index],
      age: 30,
      historyDraft: `Private history draft ${index}`,
      goal: `Finish task ${index}`,
      secret: index === 1 ? 'The doctor hid a file.' : `Private fact ${index}`,
      traits: index === 0 ? ['curious', 'password: abcdefgh123'] : ['friendly'],
    })),
  };
  const world = createOfficeWorld('generated', '2035-05-01T12:00:00.000Z', {
    setup,
    initialSuggestion: 'A manager arrives',
  });
  const snapshot = toPublicSnapshot(world);
  assert.deepEqual(snapshot.agents[0].profile, {
    role: 'designer',
    traits: ['curious'],
  });
  assert.equal(snapshot.agents[1].profile.role, undefined);
  assert.equal(snapshot.agents[2].profile.role, undefined);
  assert.equal(snapshot.agents[3].profile.role, undefined);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /A manager arrives|Private fact|Private history draft|hid a file|password:/,
  );
  assert.equal(
    world.agents[0].private.setup.historyDraft,
    'Private history draft 0',
  );
  world.agents[0].private.memories.push({
    recordedAt: world.updatedAt,
    content: 'Unrelated memory',
  });
  assert.deepEqual(
    toPublicSnapshot(world).agents[0].profile,
    snapshot.agents[0].profile,
  );
});

test('older generated episodes get safe public details without changing their checkpoint', async () => {
  const episode = {
    ...episodeAt(new Date('2035-05-01T12:00:00.000Z')),
    id: 'episode-2035-05-01-r-ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  };
  const world = createOfficeWorld(episode.id, episode.startsAt, {
    setup: {
      premise: 'A team arrives.',
      cast: ['Ava', 'Bea', 'Cora', 'Dara', 'Eva'].map((name, i) => ({
        name,
        role: 'designer',
        age: 30,
        goal: `Finish ${i}`,
        secret: `Private secret ${i}`,
        traits: ['curious'],
      })),
    },
  });
  for (const agent of world.agents) delete agent.private.setup.publicProfile;
  const before = structuredClone(world);
  const repository = {
    async reviewedCast() {
      return null;
    },
    async currentLiveEpisode() {
      return episode;
    },
    async loadLatestPublicSnapshot() {
      return toPublicSnapshot(world);
    },
    async loadInitialCheckpoint() {
      return world;
    },
    async initialRestartSuggestion() {
      return 'A designer arrives';
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => new Date(episode.startsAt) },
    createFakeProvider(),
    'legacy',
    { episodeRestarts: true },
  );
  const live = await room.snapshot();
  const replay = await room.replay();
  assert.deepEqual(live.snapshot.agents[0].profile, { traits: ['curious'] });
  assert.deepEqual(replay.snapshot.agents[0].profile, { traits: ['curious'] });
  assert.deepEqual(world, before);
  assert.doesNotMatch(
    JSON.stringify({ live, replay }),
    /A designer arrives|Private secret/,
  );
});

test('restart persists the generated private setup and keeps the initial suggestion separate', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const results = new Map();
  const initialStates = [];
  const received = [];
  const repository = {
    async existingEpisodeRestart(_user, request) {
      const saved = results.get(request.idempotencyKey);
      return saved && { ...saved, duplicate: true };
    },
    async loadInitialCheckpoint(id) {
      return initialStates.find(({ initial }) => initial.episodeId === id)
        ?.initial;
    },
    async restartLiveEpisode(_user, request, episode, initial, state, event) {
      initialStates.push({ initial, state, event });
      const result = { episodeId: episode.id, duplicate: false };
      results.set(request.idempotencyKey, result);
      return result;
    },
  };
  const makeSetup = (seed) => ({
    premise: `Private premise ${seed}`,
    roomTheme: seed === 'first' ? 'cafe' : 'library',
    cast: Array.from({ length: 5 }, (_, i) => ({
      name: `${['Ava', 'Bea', 'Cora', 'Dara', 'Eva'][i]} ${seed === 'first' ? 'North' : 'South'}`,
      role: `Role ${i}`,
      age: 30 + i,
      goal: `Goal ${i}`,
      secret: `Private secret ${i}`,
      traits: [`Trait ${i}`],
    })),
  });
  const room = new LiveRoom(
    repository,
    { now: () => date },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      officeSetupProvider: async (text, seed) => {
        received.push({ text, seed });
        return makeSetup(received.length === 1 ? 'first' : 'second');
      },
    },
  );
  const first = {
    expectedEpisodeId: 'episode-2035-05-01',
    idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
    text: 'A secret fictional premise.',
  };
  const result = await room.restartEpisode('root', first);
  assert.equal((await room.restartEpisode('root', first)).duplicate, true);
  await room.restartEpisode('root', {
    expectedEpisodeId: result.episodeId,
    idempotencyKey: 'bc3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  });
  assert.equal(received.length, 2);
  assert.equal(received[0].text, first.text);
  assert.equal(received[1].text, undefined);
  const firstWorld = initialStates[0].initial;
  assert.match(firstWorld.map.id, /^room-cafe-/);
  assert.match(initialStates[1].initial.map.id, /^room-library-/);
  const shuffled = createOfficeWorld('shuffle', date.toISOString(), {
    setup: makeSetup('first'),
    random: { next: () => 0 },
  });
  const otherOrder = createOfficeWorld('shuffle', date.toISOString(), {
    setup: makeSetup('first'),
    random: { next: () => 0.99 },
  });
  assert.notDeepEqual(
    shuffled.agents.map((agent) => agent.position),
    otherOrder.agents.map((agent) => agent.position),
  );
  assert.equal(
    new Set(shuffled.agents.map(({ position }) => JSON.stringify(position)))
      .size,
    5,
  );
  assert.notDeepEqual(
    firstWorld.agents.map((agent) => agent.name),
    initialStates[1].initial.agents.map((agent) => agent.name),
  );
  assert.equal(initialStates[0].event.payload.text, first.text);
  assert.equal(
    firstWorld.agents[0].private.setup.premise,
    'Private premise first',
  );
  assert.equal(firstWorld.agents[0].private.goals[0], 'Goal 0');
  const context = buildAgentContext(firstWorld, firstWorld.agents[0].id);
  assert.deepEqual(context.decisionGuidance.traits, ['Trait 0']);
  assert.doesNotMatch(JSON.stringify(context), /Private secret 1|Role 1/);
  assert.doesNotMatch(
    JSON.stringify(toPublicSnapshot(firstWorld)),
    /Private premise|Private secret|Trait 0/,
  );
});

test('invalid generated setup explicitly falls back to the authored office', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  let saved;
  const repository = {
    async existingEpisodeRestart() {},
    async loadInitialCheckpoint() {},
    async restartLiveEpisode(
      _user,
      _request,
      episode,
      initial,
      _state,
      _event,
      _now,
      _audit,
      fallback,
    ) {
      saved = initial;
      return {
        episodeId: episode.id,
        duplicate: false,
        setupFallback: fallback,
      };
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => date },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      officeSetupProvider: async () => ({ premise: 'invalid', cast: [] }),
    },
  );
  const result = await room.restartEpisode('root', {
    expectedEpisodeId: 'episode-2035-05-01',
    idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  });
  assert.equal(result.setupFallback, true);
  assert.equal(saved.agents[0].name, 'Mara Chen');
});

test('a repeated story theme changes its persisted room layout on each restart', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const worlds = new Map();
  const setup = {
    roomTheme: 'cafe',
    premise: 'Five colleagues work at a cafe.',
    cast: ['Ava', 'Bea', 'Cora', 'Dara', 'Eva'].map((name, i) => ({
      name,
      age: 30,
      role: 'Barista',
      goal: `Goal ${i}`,
      secret: `Secret ${i}`,
      traits: ['Kind'],
    })),
  };
  const repository = {
    async existingEpisodeRestart() {},
    async loadInitialCheckpoint(id) {
      return worlds.get(id);
    },
    async restartLiveEpisode(_user, _request, episode, initial) {
      worlds.set(episode.id, initial);
      return { episodeId: episode.id, duplicate: false };
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => date },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      officeSetupProvider: async () => setup,
    },
  );
  const first = await room.restartEpisode('root', {
    expectedEpisodeId: 'episode-2035-05-01',
    idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  });
  const second = await room.restartEpisode('root', {
    expectedEpisodeId: first.episodeId,
    idempotencyKey: 'bc3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  });
  const firstWorld = worlds.get(first.episodeId);
  const secondWorld = worlds.get(second.episodeId);
  assert.notEqual(firstWorld.map.id, secondWorld.map.id);
  assert.notDeepEqual(firstWorld.objects, secondWorld.objects);
  assert.ok(firstWorld.map.id.startsWith('room-cafe-'));
  assert.ok(secondWorld.map.id.startsWith('room-cafe-'));
});

test('replay projects the stored initial checkpoint and fixes the public cursor', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const episode = episodeAt(date);
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const current = toPublicSnapshot(initial);
  current.sequence = 3;
  const room = new LiveRoom(
    {
      async reviewedCast() {
        return null;
      },
      async loadLatestPublicSnapshot() {
        return current;
      },
      async loadInitialCheckpoint() {
        return initial;
      },
    },
    { now: () => date },
    createFakeProvider(),
    'worker',
  );
  const replay = await room.replay();
  assert.equal(replay.throughSequence, 3);
  assert.deepEqual(replay.snapshot, toPublicSnapshot(initial));
  assert.doesNotMatch(
    JSON.stringify(replay),
    /privateAgents|privateMemory|secret/,
  );
});

test('replay refuses missing initial checkpoints for nonempty histories', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const episode = episodeAt(date);
  const snapshot = toPublicSnapshot(
    createOfficeWorld(episode.id, episode.startsAt),
  );
  const repository = {
    async reviewedCast() {
      return null;
    },
    async loadLatestPublicSnapshot() {
      return snapshot;
    },
    async loadInitialCheckpoint() {},
  };
  const room = new LiveRoom(
    repository,
    { now: () => date },
    createFakeProvider(),
    'worker',
  );
  assert.equal((await room.replay()).snapshot.sequence, 0);
  snapshot.sequence = 1;
  await assert.rejects(room.replay(), /Initial checkpoint unavailable/);
});

test('room logs safe fallback details while committing WAIT', async () => {
  const messages = [];
  const trace = createRootDiagnostics({
    now: () => new Date('2035-05-01T12:00:00.000Z'),
  });
  let committed;
  const repository = {
    async acquireWorkerLease() {
      return { fencingToken: 1 };
    },
    async renewWorkerLease() {
      return { fencingToken: 1 };
    },
    async loadCheckpoint() {},
    async readEventsAfter() {
      return [];
    },
    async saveCheckpoint() {},
    async commitEvent(event) {
      committed = event;
    },
    async releaseWorkerLease() {},
  };
  const room = new LiveRoom(
    repository,
    { now: () => new Date('2035-05-01T12:00:00.000Z') },
    createFakeProvider({
      action: { type: 'WAIT', seconds: -1, 'secret-field': 'private-text' },
    }),
    'worker',
    {
      budget: new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 100000,
        maxOutputTokens: 200,
      }),
      timeoutMs: 2000,
      diagnostics: createLiveDiagnostics({
        info: (message) => messages.push(message),
        error: (message) => messages.push(message),
      }),
      rootDiagnostics: trace,
    },
  );
  await room.tick();
  await room.stop();
  assert.match(messages.join('\n'), /invalid-output.*too_small at seconds/);
  assert.doesNotMatch(messages.join('\n'), /secret-field|private-text/);
  assert.deepEqual(committed.payload.action, { type: 'WAIT', seconds: 20 });
  const entries = trace.snapshot().entries;
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    [
      'provider-started',
      'provider-usage',
      'decision-finished',
      'action-committed',
    ],
  );
  assert.equal(entries[2].reason, 'invalid-output');
  assert.match(entries[2].detail, /too_small at seconds/);
  assert.equal(entries[3].actionType, 'WAIT');
  assert.doesNotMatch(JSON.stringify(entries), /secret-field|private-text/);
});

test('worker failures are visible without exposing error contents', async () => {
  const trace = createRootDiagnostics({
    now: () => new Date('2035-05-01T12:00:00.000Z'),
  });
  const room = new LiveRoom(
    {
      async acquireWorkerLease() {
        throw new Error('private-error');
      },
    },
    { now: () => new Date('2035-05-01T12:00:00.000Z') },
    createFakeProvider({ action: { type: 'WAIT', seconds: 1 } }),
    'worker',
    { rootDiagnostics: trace },
  );
  await assert.rejects(room.tick(), /private-error/);
  assert.equal(trace.snapshot().entries[0].kind, 'worker-error');
  assert.doesNotMatch(JSON.stringify(trace.snapshot()), /private-error/);
});

test('public reflections use committed public context and replay with the action', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const episode = episodeAt(clock.now());
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const prior = reduceWorld(
    initial,
    {
      agentId: initial.agents[1].id,
      action: { type: 'SPEAK', text: 'Fire! Leave now.' },
    },
    clock.now(),
    undefined,
    true,
    true,
  );
  assert.equal(prior.ok, true);
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0.000001,
    outputCostPerToken: 0.000002,
    maxInputTokens: 10000,
    maxOutputTokens: 1000,
  });
  let prompt;
  const reflectionProvider = createPublicReflectionProvider({
    budget,
    clock,
    timeoutMs: 2000,
    async request(messages) {
      prompt = messages;
      return {
        output: { text: 'The fire may block our way out.', mood: 'tense' },
        usage: { inputTokens: 100, outputTokens: 10 },
      };
    },
  });
  let committed;
  let savedState;
  let publicSnapshot;
  const repository = {
    async acquireWorkerLease() {
      return { fencingToken: 1 };
    },
    async renewWorkerLease() {
      return { fencingToken: 1 };
    },
    async loadCheckpoint() {},
    async readEventsAfter(_episodeId, sequence) {
      return prior.event.sequence > sequence ? [prior.event] : [];
    },
    async readPublicEventsAfter() {
      return [toPublicWorldEvent(prior.event)];
    },
    async saveCheckpoint() {},
    async commitEvent(event, state, snapshot) {
      committed = structuredClone(event);
      savedState = structuredClone(state);
      publicSnapshot = structuredClone(snapshot);
    },
    async releaseWorkerLease() {},
  };
  const diagnostics = createRootDiagnostics(clock);
  const room = new LiveRoom(
    repository,
    clock,
    createFakeProvider({
      action: { type: 'SPEAK', text: 'This is not committed yet.' },
    }),
    'worker',
    {
      budget,
      timeoutMs: 2000,
      reflectionProvider,
      rootDiagnostics: diagnostics,
    },
  );
  await room.tick();
  await room.stop();

  assert.match(JSON.stringify(prompt), /possible-fire/);
  assert.match(JSON.stringify(prompt), /possible-evacuation/);
  assert.match(JSON.stringify(prompt), /Fire! Leave now/);
  assert.doesNotMatch(JSON.stringify(prompt), /This is not committed yet/);
  WorldEventSchema.parse(committed);
  PublicSnapshotSchema.parse(publicSnapshot);
  const actor = publicSnapshot.agents.find(
    (agent) => agent.id === committed.payload.agentId,
  );
  assert.deepEqual(actor.condition.reflection, {
    text: 'The fire may block our way out.',
    basedOnSequence: 2,
  });
  assert.deepEqual(actor.condition.mood, { valence: -30, arousal: 55 });
  const publicEvent = toPublicWorldEvent(committed);
  assert.deepEqual(
    publicEvent.payload.characterUpdates.find(
      (update) => update.agentId === actor.id,
    ).condition.reflection,
    actor.condition.reflection,
  );
  assert.deepEqual(
    replayWorldEvents(initial, [prior.event, committed]),
    savedState,
  );
  assert.ok(
    diagnostics
      .snapshot()
      .entries.some(
        (entry) =>
          entry.kind === 'provider-usage' && entry.purpose === 'reflection',
      ),
  );
});

test('invalid reflection output is rejected without publishing provider content', async () => {
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0,
    outputCostPerToken: 0,
    maxInputTokens: 10000,
    maxOutputTokens: 1000,
  });
  const provider = createPublicReflectionProvider({
    budget,
    clock: { now: () => new Date('2035-05-01T12:00:00.000Z') },
    timeoutMs: 2000,
    async request() {
      return {
        output: { text: 'secret-provider-text', mood: 'invalid' },
        usage: { inputTokens: 100, outputTokens: 10 },
      };
    },
  });
  assert.equal(
    await provider(
      [
        {
          type: 'action.applied',
          payload: {
            agentId: 'agent',
            action: { type: 'SPEAK', text: 'Fire!' },
          },
        },
      ],
      { valence: 0, arousal: 20, rest: 25, connection: 35 },
    ),
    undefined,
  );
});

test('reflection input and output reject recognizable credentials and invalid text', async () => {
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0,
    outputCostPerToken: 0,
    maxInputTokens: 10000,
    maxOutputTokens: 1000,
  });
  let prompt;
  let output = { text: 'The room is smoky.', mood: 'alert' };
  const provider = createPublicReflectionProvider({
    budget,
    clock: { now: () => new Date('2035-05-01T12:00:00.000Z') },
    timeoutMs: 2000,
    apiKey: 'configured-private-key',
    async request(messages) {
      prompt = messages;
      return { output, usage: { inputTokens: 100, outputTokens: 10 } };
    },
  });
  const events = [
    'password=some-sensitive-password',
    'The hallway is smoky.',
    ...Array.from(
      { length: 5 },
      (_, i) => `Public dialogue ${i} ${'x'.repeat(220)}`,
    ),
    'configured-private-key',
  ].map((text) => ({
    type: 'action.applied',
    payload: { agentId: 'mara-chen', action: { type: 'SPEAK', text } },
  }));
  const condition = { valence: 0, arousal: 20, rest: 25, connection: 35 };
  assert.deepEqual(await provider(events, condition), output);
  const context = JSON.parse(prompt[1].content);
  assert.equal(context.dialogue.length, 4);
  assert.ok(context.dialogue.every((entry) => entry.text.length <= 200));
  assert.doesNotMatch(
    JSON.stringify(prompt),
    /sensitive-password|configured-private-key/,
  );
  for (const text of [
    '',
    'x'.repeat(241),
    'A thought\nwith another line',
    'configured-private-key',
    'token=an-obvious-long-token',
  ]) {
    output = { text, mood: 'alert' };
    assert.equal(await provider(events, condition), undefined);
  }
  assert.equal(
    await provider(
      [{ type: 'action.applied', payload: { action: { type: 'WAIT' } } }],
      condition,
    ),
    undefined,
  );
});

test('a failed reflection preserves the acting character’s last thought', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const episode = episodeAt(clock.now());
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const previous = reduceWorld(
    initial,
    { agentId: initial.agents[1].id, action: { type: 'SPEAK', text: 'Fire!' } },
    clock.now(),
    undefined,
    true,
    true,
  );
  assert.equal(previous.ok, true);
  const remembered = { text: 'The hallway is smoky.', basedOnSequence: 1 };
  previous.state.agents[0].dynamics.reflection = remembered;
  const repository = concurrentRepository();
  await repository.saveCheckpoint({
    episodeId: episode.id,
    sequence: 1,
    state: previous.state,
  });
  const room = new LiveRoom(
    repository,
    clock,
    createFakeProvider({
      action: { type: 'SPEAK', text: 'Is everyone safe?' },
    }),
    'worker',
    {
      async reflectionProvider() {
        return undefined;
      },
    },
  );
  try {
    await room.tick();
    const update = repository.events[0].payload.characterUpdates.find(
      (item) => item.agentId === initial.agents[0].id,
    );
    assert.deepEqual(update.dynamics.reflection, remembered);
  } finally {
    await room.stop();
  }
});

test('private whispers do not trigger public reflection requests', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  let committed;
  const room = new LiveRoom(
    {
      async acquireWorkerLease() {
        return { fencingToken: 1 };
      },
      async renewWorkerLease() {
        return { fencingToken: 1 };
      },
      async loadCheckpoint() {},
      async readEventsAfter() {
        return [];
      },
      async saveCheckpoint() {},
      async commitEvent(event) {
        committed = event;
      },
      async releaseWorkerLease() {},
    },
    clock,
    createScriptedFakeProvider((context) => ({
      output: {
        action: {
          type: 'WHISPER',
          targetAgentId:
            context.self.id === 'mara-chen' ? 'inez-ortega' : 'mara-chen',
          text: 'private-whisper',
        },
      },
      usage: { inputTokens: 0, outputTokens: 0 },
    })),
    'worker',
    {
      budget: new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 100000,
        maxOutputTokens: 200,
      }),
      timeoutMs: 2000,
      async reflectionProvider() {
        throw new Error('Private action reached reflection provider');
      },
    },
  );
  await room.tick();
  await room.stop();
  const event = toPublicWorldEvent(committed);
  assert.equal(event.type, 'agent.action_hidden');
  assert.doesNotMatch(JSON.stringify(event), /private-whisper|reflection/);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('every reflection mood reaches recorded events, replay and cast labels', async () => {
  for (const mood of PublicReflectionDecisionSchema.shape.mood.options) {
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const episode = episodeAt(clock.now());
    const repository = concurrentRepository();
    let reflectionCalls = 0;
    const budget = new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 10000,
      maxOutputTokens: 1000,
    });
    const reflectionProvider = createPublicReflectionProvider({
      budget,
      clock,
      timeoutMs: 2000,
      async request(messages) {
        reflectionCalls += 1;
        assert.match(messages[0].content, /acting character's emotion/);
        assert.match(
          messages[0].content,
          /Do not rotate moods just for variety/,
        );
        return {
          output: { text: 'I am thinking about our conversation.', mood },
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    });
    const room = new LiveRoom(
      repository,
      clock,
      createFakeProvider({
        action: { type: 'SPEAK', text: 'What do you think about this?' },
      }),
      `mood-${mood}`,
      { budget, reflectionProvider },
    );
    try {
      await room.tick();
      await room.tick();
      assert.equal(reflectionCalls, 1, mood);
      const event = repository.events.at(-1);
      WorldEventSchema.parse(event);
      const publicEvent = toPublicWorldEvent(event);
      const condition = publicEvent.payload.characterUpdates.find(
        (update) => update.agentId === event.payload.agentId,
      ).condition;
      assert.match(describeCondition(condition), new RegExp(`Mood: ${mood} ·`));
      const replayed = replayWorldEvents(
        createOfficeWorld(episode.id, episode.startsAt),
        repository.events,
      );
      const snapshot = PublicSnapshotSchema.parse(toPublicSnapshot(replayed));
      const replayedActor = snapshot.agents.find(
        (agent) => agent.id === event.payload.agentId,
      );
      assert.deepEqual(replayedActor.condition, condition, mood);
    } finally {
      await room.stop();
    }
  }
});

function concurrentRepository() {
  const checkpoints = new Map();
  let intervention;
  const events = [];
  return {
    events,
    setIntervention(value) {
      intervention = value;
    },
    async acquireWorkerLease() {
      return { fencingToken: 1 };
    },
    async renewWorkerLease() {
      return { fencingToken: 1 };
    },
    async releaseWorkerLease() {},
    async loadCheckpoint(episodeId) {
      return checkpoints.get(episodeId);
    },
    async readEventsAfter(episodeId, sequence) {
      return events.filter(
        (event) => event.episodeId === episodeId && event.sequence > sequence,
      );
    },
    async readPublicEventsAfter(episodeId, sequence, limit) {
      return events
        .filter(
          (event) => event.episodeId === episodeId && event.sequence > sequence,
        )
        .slice(0, limit)
        .map(toPublicWorldEvent);
    },
    async saveCheckpoint(value) {
      checkpoints.set(value.episodeId, structuredClone(value));
    },
    async nextRootIntervention() {
      return intervention;
    },
    async commitEvent(
      event,
      _state,
      _snapshot,
      _token,
      _options,
      _now,
      queued,
    ) {
      events.push(structuredClone(event));
      if (queued) intervention = undefined;
    },
  };
}

test('independent agents overlap and conflicting decisions commit in order', async () => {
  let milliseconds = Date.parse('2035-05-01T12:00:00.000Z');
  const clock = { now: () => new Date(milliseconds) };
  const episode = episodeAt(clock.now());
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const position = { x: 0, y: 0 };
  assert.ok(
    initial.agents.every(
      (agent) =>
        agent.position.x !== position.x || agent.position.y !== position.y,
    ),
  );
  const repository = concurrentRepository();
  const started = Array.from({ length: 5 }, deferred);
  const responses = Array.from({ length: 5 }, deferred);
  const agents = [];
  const provider = {
    async decide(context) {
      const index = agents.length;
      agents.push(context.self.id);
      started[index].resolve();
      await responses[index].promise;
      return {
        output: { action: { type: 'MOVE_TO', position } },
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
  const room = new LiveRoom(repository, clock, provider, 'worker');
  const tasks = [];
  try {
    for (let index = 0; index < 5; index += 1) {
      tasks.push(room.tick());
      await started[index].promise;
      milliseconds += 4000;
    }
    assert.equal(new Set(agents).size, 5);
    await room.tick();
    assert.equal(agents.length, 5);
    responses[0].resolve();
    await tasks[0];
    for (let index = 1; index < 5; index += 1) responses[index].resolve();
    await Promise.all(tasks);
    assert.deepEqual(
      repository.events.map((event) => event.sequence),
      [1, 2, 3, 4, 5],
    );
    assert.ok(
      repository.events.every(
        (event) => event.payload.action.type === 'MOVE_TO',
      ),
    );
    // Colliding intents are repaired onto distinct free tiles.
    assert.equal(
      new Set(
        repository.events.map(
          (event) =>
            `${event.payload.action.position.x},${event.payload.action.position.y}`,
        ),
      ).size,
      5,
    );
    assert.equal(replayWorldEvents(initial, repository.events).sequence, 5);
  } finally {
    for (const response of responses) response.resolve();
    await Promise.allSettled(tasks);
    await room.stop();
  }
});

test('a slow reflection does not block another character', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const repository = concurrentRepository();
  const reflectionStarted = deferred();
  const reflectionResponse = deferred();
  let calls = 0;
  const room = new LiveRoom(
    repository,
    clock,
    createFakeProvider({ action: { type: 'SPEAK', text: 'Fire!' } }),
    'worker',
    {
      async reflectionProvider() {
        calls += 1;
        if (calls === 1) {
          reflectionStarted.resolve();
          await reflectionResponse.promise;
        }
        return { text: 'The fire may block our way out.', mood: 'tense' };
      },
    },
  );
  const first = room.tick();
  try {
    await reflectionStarted.promise;
    await room.tick();
    assert.equal(repository.events.length, 1);
    reflectionResponse.resolve();
    await first;
    assert.equal(repository.events.length, 2);
    assert.notEqual(
      repository.events[0].payload.agentId,
      repository.events[1].payload.agentId,
    );
    const laterActor = repository.events[1].payload.agentId;
    const staleUpdate = repository.events[1].payload.characterUpdates.find(
      (item) => item.agentId === laterActor,
    );
    assert.equal(staleUpdate.dynamics.reflection, undefined);
    const episode = episodeAt(clock.now());
    const replayed = replayWorldEvents(
      createOfficeWorld(episode.id, episode.startsAt),
      repository.events,
    );
    assert.equal(replayed.sequence, 2);
  } finally {
    reflectionResponse.resolve();
    await Promise.allSettled([first]);
    await room.stop();
  }
});

test('a reflection prepared before a scene change cannot overwrite the new mood', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const episode = episodeAt(clock.now());
  const repository = concurrentRepository();
  const started = deferred();
  const response = deferred();
  const room = new LiveRoom(
    repository,
    clock,
    createFakeProvider({ action: { type: 'SPEAK', text: 'Hello.' } }),
    'worker',
    {
      async reflectionProvider() {
        started.resolve();
        await response.promise;
        return { text: 'Everything is fine.', mood: 'positive' };
      },
    },
  );
  const task = room.tick();
  try {
    await started.promise;
    const scene = applySceneChange(
      createOfficeWorld(episode.id, episode.startsAt),
      { type: 'fire', position: { x: 8, y: 4 }, smoke: true },
      clock.now(),
      'scene',
    );
    repository.events.push(scene.event);
    response.resolve();
    await task;
    const action = repository.events[1];
    const update = action.payload.characterUpdates.find(
      (item) => item.agentId === action.payload.agentId,
    );
    assert.notEqual(update.dynamics.reflection?.text, 'Everything is fine.');
    assert.notEqual(update.dynamics.mood.valence, 30);
  } finally {
    response.resolve();
    await Promise.allSettled([task]);
    await room.stop();
  }
});

test('an in-flight decision is discarded after the lease is lost', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const repository = concurrentRepository();
  const started = deferred();
  const response = deferred();
  const room = new LiveRoom(
    repository,
    clock,
    {
      async decide() {
        started.resolve();
        await response.promise;
        return {
          output: { action: { type: 'WAIT', seconds: 20 } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    'worker',
  );
  const task = room.tick();
  try {
    await started.promise;
    repository.renewWorkerLease = async () => undefined;
    response.resolve();
    await task;
    assert.equal(repository.events.length, 0);
  } finally {
    response.resolve();
    await Promise.allSettled([task]);
    await room.stop();
  }
});

test('viewer synchronization fails closed and retries before starting work', async () => {
  const repository = concurrentRepository();
  const writes = [];
  let fails = true;
  repository.setViewersPresent = async (present, invalidate) => {
    writes.push([present, invalidate]);
    if (fails) throw new Error('presence unavailable');
  };
  let calls = 0;
  const room = new LiveRoom(
    repository,
    { now: () => new Date('2035-05-01T12:00:00.000Z') },
    {
      async decide() {
        calls += 1;
        return {
          output: { action: { type: 'WAIT', seconds: 1 } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    'worker',
    { requireViewers: true },
  );
  await assert.rejects(room.setViewersPresent(true), /presence unavailable/);
  await assert.rejects(room.tick(), /presence unavailable/);
  assert.equal(calls, 0);
  fails = false;
  await room.tick();
  assert.equal(calls, 1);
  await room.setViewersPresent(false);
  await room.tick();
  assert.equal(calls, 1);
  assert.ok(writes.some(([present, invalidated]) => !present && invalidated));
  await room.stop();
});

test('a failed departure fence is retried even if a viewer immediately returns', async () => {
  const repository = concurrentRepository();
  const writes = [];
  let failDeparture = true;
  repository.setViewersPresent = async (present, invalidate) => {
    writes.push([present, invalidate]);
    if (invalidate && failDeparture) throw new Error('presence unavailable');
  };
  let calls = 0;
  const room = new LiveRoom(
    repository,
    { now: () => new Date('2035-05-01T12:00:00.000Z') },
    {
      async decide() {
        calls += 1;
        return {
          output: { action: { type: 'WAIT', seconds: 1 } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    'worker',
    { requireViewers: true },
  );
  await room.setViewersPresent(true);
  const left = room.setViewersPresent(false);
  const returned = room.setViewersPresent(true);
  const results = await Promise.allSettled([left, returned]);
  assert.ok(results.every((result) => result.status === 'rejected'));
  await assert.rejects(room.tick(), /presence unavailable/);
  assert.equal(calls, 0);
  failDeparture = false;
  await room.tick();
  assert.equal(calls, 1);
  assert.deepEqual(writes.slice(-2), [
    [false, true],
    [true, undefined],
  ]);
  await room.stop();
});

test(
  'audience departure fences old decisions even after immediate reconnection',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { randomUUID } = await import('node:crypto');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-viewers-${Date.now()}` },
      `viewers-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const episode = episodeAt(clock.now());
    const started = deferred();
    const response = deferred();
    let calls = 0;
    const room = new LiveRoom(
      repository,
      clock,
      {
        async decide() {
          calls += 1;
          if (calls === 1) {
            started.resolve();
            await response.promise;
          }
          return {
            output: { action: { type: 'WAIT', seconds: 1 } },
            usage: { inputTokens: 0, outputTokens: 0 },
          };
        },
      },
      'worker',
      { requireViewers: true, simulationControls: true },
    );
    let task;
    try {
      await repository.setViewersPresent(true);
      await room.tick();
      assert.equal(calls, 0);
      assert.equal(
        (await firestore.collection('liveRoom').doc('control').get()).data()
          .viewersPresent,
        false,
      );
      await room.setViewersPresent(true);
      task = room.tick();
      await started.promise;
      const leaseRef = firestore
        .collection('episodes')
        .doc(episode.id)
        .collection('leases')
        .doc('simulation');
      const lease = (await leaseRef.get()).data();
      const left = room.setViewersPresent(false);
      const joined = room.setViewersPresent(true);
      await Promise.all([left, joined]);
      assert.equal(
        await repository.renewWorkerLease(
          episode.id,
          'worker',
          lease.fencingToken,
          15000,
          clock.now().getTime(),
        ),
        undefined,
      );
      response.resolve();
      await task;
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 0);
      await room.setSimulationRunning(false);
      await room.setViewersPresent(false);
      await room.setViewersPresent(true);
      await room.tick();
      assert.equal(calls, 1);
      assert.equal((await room.simulationControl()).running, false);
      await room.setSimulationRunning(true);
      await room.tick();
      assert.equal(calls, 2);
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 1);
    } finally {
      response.resolve();
      if (task) await Promise.allSettled([task]);
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'room runs one iteration per idle interval while no viewer is connected',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { randomUUID } = await import('node:crypto');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-idle-${Date.now()}` },
      `idle-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      idleSimulation: true,
    });
    let nowMs = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(nowMs) };
    const episode = episodeAt(clock.now());
    let calls = 0;
    const room = new LiveRoom(
      repository,
      clock,
      {
        async decide() {
          calls += 1;
          return {
            output: { action: { type: 'WAIT', seconds: 1 } },
            usage: { inputTokens: 0, outputTokens: 0 },
          };
        },
      },
      'worker',
      { requireViewers: true, simulationControls: true, idleTickMs: 600_000 },
    );
    try {
      await room.setViewersPresent(false);
      await room.tick();
      nowMs += 599_000;
      await room.tick();
      assert.equal(calls, 0);
      nowMs += 1000;
      await room.tick();
      assert.equal(calls, 1);
      const leaseRef = firestore
        .collection('episodes')
        .doc(episode.id)
        .collection('leases')
        .doc('simulation');
      const firstLease = (await leaseRef.get()).data();
      await room.tick();
      assert.equal(calls, 1);
      nowMs += 600_000;
      await room.tick();
      assert.equal(calls, 2);
      const secondLease = (await leaseRef.get()).data();
      assert.ok(secondLease.fencingToken > firstLease.fencingToken);
      assert.equal(
        await repository.renewWorkerLease(
          episode.id,
          'worker',
          firstLease.fencingToken,
          15_000,
          nowMs,
        ),
        undefined,
      );
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 2);
      nowMs += 600_000;
      const otherLease = await repository.acquireWorkerLease(
        episode.id,
        'other-worker',
        15_000,
        nowMs,
      );
      assert.ok(otherLease);
      await room.tick();
      assert.equal(calls, 2);
      assert.equal((await leaseRef.get()).data().workerId, 'other-worker');
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 2);
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'paused worker survives restart, preserves the queue and fences old decisions',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { randomUUID } = await import('node:crypto');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-pause-${Date.now()}` },
      `pause-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const episode = episodeAt(clock.now());
    const started = deferred();
    const response = deferred();
    let calls = 0;
    const provider = {
      async decide() {
        calls += 1;
        if (calls === 1) {
          started.resolve();
          await response.promise;
        }
        return {
          output: { action: { type: 'WAIT', seconds: 20 } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
    const options = { rootInterventions: true, simulationControls: true };
    const room = new LiveRoom(repository, clock, provider, 'worker', options);
    const task = room.tick();
    try {
      await started.promise;
      const lease = (
        await firestore
          .collection('episodes')
          .doc(episode.id)
          .collection('leases')
          .doc('simulation')
          .get()
      ).data();
      await room.setSimulationRunning(false);
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A visitor arrives.',
      });
      await room.tick();
      assert.equal(calls, 1);
      assert.equal(
        await repository.acquireWorkerLease(
          episode.id,
          'other-worker',
          15000,
          clock.now().getTime(),
        ),
        undefined,
      );
      const restarted = new LiveRoom(
        repository,
        clock,
        provider,
        'restart',
        options,
      );
      await restarted.tick();
      await restarted.stop();
      assert.deepEqual(await restarted.simulationControl(), {
        running: false,
        waitingForViewers: false,
      });
      assert.equal(
        (await repository.publicSuggestionQueue()).entries.length,
        1,
      );
      await room.setSimulationRunning(true);
      assert.equal(
        await repository.renewWorkerLease(
          episode.id,
          'worker',
          lease.fencingToken,
          15000,
          clock.now().getTime(),
        ),
        undefined,
      );
      const initial = createOfficeWorld(episode.id, episode.startsAt);
      const old = reduceWorld(
        initial,
        {
          agentId: initial.agents[0].id,
          action: { type: 'WAIT', seconds: 20 },
        },
        clock.now(),
        undefined,
        true,
        true,
      );
      assert.equal(old.ok, true);
      await assert.rejects(
        repository.commitEvent(
          old.event,
          old.state,
          toPublicSnapshot(old.state),
          lease.fencingToken,
          {},
          clock.now().getTime(),
        ),
        /fenced/,
      );
      response.resolve();
      await task;
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 0);
      await room.tick();
      assert.equal(
        (await repository.publicSuggestionQueue()).entries.length,
        0,
      );
      await room.tick();
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        ['root.intervention', 'action.applied'],
      );
    } finally {
      response.resolve();
      await Promise.allSettled([task]);
      await room.stop();
      await deleteApp(app);
    }
  },
);

test('an in-flight decision is discarded at episode rollover', async () => {
  let time = Date.parse('2035-05-01T23:59:59.000Z');
  const clock = { now: () => new Date(time) };
  const repository = concurrentRepository();
  const started = deferred();
  const response = deferred();
  const room = new LiveRoom(
    repository,
    clock,
    {
      async decide() {
        started.resolve();
        await response.promise;
        return {
          output: { action: { type: 'WAIT', seconds: 20 } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    'worker',
  );
  const task = room.tick();
  try {
    await started.promise;
    time += 2000;
    response.resolve();
    await task;
    assert.equal(repository.events.length, 0);
  } finally {
    response.resolve();
    await Promise.allSettled([task]);
    await room.stop();
  }
});

test('an in-flight decision is checked against newly committed root suggestions', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
  const repository = concurrentRepository();
  const started = deferred();
  const response = deferred();
  const text = 'A private suggestion arrives.';
  const room = new LiveRoom(
    repository,
    clock,
    {
      async decide() {
        started.resolve();
        await response.promise;
        return {
          output: { action: { type: 'SPEAK', text } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    'worker',
    { rootInterventions: true },
  );
  const task = room.tick();
  try {
    await started.promise;
    repository.setIntervention({ sequence: 1, text });
    await room.tick();
    response.resolve();
    await task;
    assert.equal(repository.events[0].type, 'root.intervention');
    assert.deepEqual(repository.events[1].payload.action, {
      type: 'WAIT',
      seconds: 20,
    });
  } finally {
    response.resolve();
    await Promise.allSettled([task]);
    await room.stop();
  }
});

test(
  'concurrent decisions commit and replay through Firestore',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-live-concurrent-${Date.now()}` },
      `live-concurrent-${Date.now()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const starts = [deferred(), deferred()];
    const responses = [deferred(), deferred()];
    let calls = 0;
    const room = new LiveRoom(
      repository,
      clock,
      {
        async decide() {
          const index = calls++;
          starts[index].resolve();
          await responses[index].promise;
          return {
            output: { action: { type: 'MOVE_TO', position: { x: 0, y: 0 } } },
            usage: { inputTokens: 0, outputTokens: 0 },
          };
        },
      },
      'worker',
    );
    const tasks = [];
    try {
      tasks.push(room.tick());
      await starts[0].promise;
      tasks.push(room.tick());
      await starts[1].promise;
      responses[0].resolve();
      await tasks[0];
      responses[1].resolve();
      await tasks[1];
      const { episode, snapshot } = await room.snapshot();
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.sequence),
        [1, 2],
      );
      assert.deepEqual(
        events.map((event) => event.payload.action.type),
        ['MOVE_TO', 'MOVE_TO'],
      );
      assert.equal(snapshot.sequence, 2);
      assert.equal(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ).sequence,
        snapshot.sequence,
      );
    } finally {
      for (const response of responses) response.resolve();
      await Promise.allSettled(tasks);
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'fenced workers recover a committed event and keep public history ordered',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-live-test-${Date.now()}` },
      `live-test-${Date.now()}`,
    );
    class InterruptedRepository extends FirestoreSimulationRepository {
      interrupted = false;
      async saveCheckpoint(checkpoint, ...args) {
        if (checkpoint.sequence === 1 && !this.interrupted) {
          this.interrupted = true;
          throw new Error('Simulated checkpoint interruption');
        }
        return super.saveCheckpoint(checkpoint, ...args);
      }
    }
    const repository = new InterruptedRepository(getFirestore(app));
    let milliseconds = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(milliseconds) };
    const provider = createFakeProvider({
      action: { type: 'SPEAK', text: 'Public hello' },
    });
    const first = new LiveRoom(repository, clock, provider, 'first');
    const second = new LiveRoom(repository, clock, provider, 'second');
    try {
      await assert.rejects(first.tick(), /Simulated checkpoint interruption/);
      await second.tick();
      const { episode, snapshot } = await first.snapshot();
      assert.equal(snapshot.sequence, 1);
      assert.equal(JSON.stringify(snapshot).includes('secret'), false);
      assert.ok(snapshot.agents.every((agent) => agent.condition));
      assert.doesNotMatch(JSON.stringify(snapshot), /"evidence":|ChangedAt/);
      milliseconds += 16_000;
      await second.tick();
      const events = await second.events(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.sequence),
        [1, 2],
      );
      assert.deepEqual(
        events[0].payload.characterUpdates.map((update) => update.condition),
        snapshot.agents.map((agent) => agent.condition),
      );
      assert.equal(JSON.stringify(events).includes('private'), false);
      await first.tick();
      assert.equal((await first.snapshot()).snapshot.sequence, 2);
      assert.deepEqual(await second.events(episode.id, 1), [events[1]]);
      milliseconds = Date.parse('2035-05-02T00:00:00.000Z');
      await second.tick();
      assert.equal((await second.snapshot()).snapshot.sequence, 1);
      assert.notEqual((await second.snapshot()).episode.id, episode.id);
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);

test('an injected random source biases selection toward agents that heard speech', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const episode = episodeAt(date);
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const speaker = initial.agents[0];
  const spoken = reduceWorld(
    initial,
    { agentId: speaker.id, action: { type: 'SPEAK', text: 'Morning, team.' } },
    date,
    'evt-1',
    true,
  );
  assert.equal(spoken.ok, true);
  const budget = () =>
    new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 100000,
      maxOutputTokens: 200,
    });
  const run = async (random, events = [spoken.event]) => {
    let committed;
    const repository = {
      async acquireWorkerLease() {
        return { fencingToken: 1 };
      },
      async renewWorkerLease() {
        return { fencingToken: 1 };
      },
      async loadCheckpoint() {},
      async readEventsAfter() {
        return events;
      },
      async saveCheckpoint() {},
      async commitEvent(event) {
        committed = event;
      },
      async releaseWorkerLease() {},
    };
    const room = new LiveRoom(
      repository,
      { now: () => new Date(date.getTime() + 60000) },
      createFakeProvider({ action: { type: 'REACT', reaction: 'neutral' } }),
      'worker',
      {
        budget: budget(),
        timeoutMs: 2000,
        ...(random ? { random } : {}),
      },
    );
    await room.tick();
    await room.stop();
    return committed;
  };
  // Seed 11 draws below the response bias, so the pool is the only agent
  // within hearing range of the speaker.
  const biased = await run(createSeededRandom(11));
  assert.equal(biased.payload.agentId, initial.agents[1].id);
  assert.notEqual(biased.payload.agentId, speaker.id);
  // Without an injected random source the deterministic round-robin keeps
  // selecting the first agent.
  const roundRobin = await run(undefined);
  assert.equal(roundRobin.payload.agentId, speaker.id);

  const laterSpeech = reduceWorld(
    spoken.state,
    {
      agentId: initial.agents[4].id,
      action: { type: 'SPEAK', text: 'Anyone have a minute?' },
    },
    date,
    'evt-2',
    true,
  );
  assert.equal(laterSpeech.ok, true);
  const latestHearer = await run({ next: () => 0 }, [
    spoken.event,
    laterSpeech.event,
  ]);
  assert.equal(latestHearer.payload.agentId, initial.agents[3].id);

  for (const action of [
    { type: 'WAIT', seconds: 1 },
    {
      type: 'WHISPER',
      targetAgentId: initial.agents[1].id,
      text: 'Between us.',
    },
  ]) {
    const laterAction = reduceWorld(
      laterSpeech.state,
      { agentId: initial.agents[0].id, action },
      date,
      'evt-3',
      true,
    );
    assert.equal(laterAction.ok, true);
    const unbiased = await run({ next: () => 0 }, [
      spoken.event,
      laterSpeech.event,
      laterAction.event,
    ]);
    assert.equal(unbiased.payload.agentId, initial.agents[0].id);
  }
});

test('random scheduling without speech draws uniformly across agents', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const episode = episodeAt(date);
  const initial = createOfficeWorld(episode.id, episode.startsAt);
  const seed = 3;
  const replica = createSeededRandom(seed);
  const expected =
    initial.agents[Math.floor(replica.next() * initial.agents.length)];
  let committed;
  const repository = {
    async acquireWorkerLease() {
      return { fencingToken: 1 };
    },
    async renewWorkerLease() {
      return { fencingToken: 1 };
    },
    async loadCheckpoint() {},
    async readEventsAfter() {
      return [];
    },
    async saveCheckpoint() {},
    async commitEvent(event) {
      committed = event;
    },
    async releaseWorkerLease() {},
  };
  const room = new LiveRoom(
    repository,
    { now: () => date },
    createFakeProvider({ action: { type: 'WAIT', seconds: 20 } }),
    'worker',
    {
      budget: new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 100000,
        maxOutputTokens: 200,
      }),
      timeoutMs: 2000,
      random: createSeededRandom(seed),
    },
  );
  await room.tick();
  await room.stop();
  assert.equal(committed.payload.agentId, expected.id);
  assert.notEqual(expected.id, initial.agents[0].id);
});
