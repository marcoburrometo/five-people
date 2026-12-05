import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { episodeAt, LiveRoom } from '../apps/api/src/room.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import { FirestoreSimulationRepository } from '../packages/database/src/index.ts';

const dbRequire = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = dbRequire('firebase-admin/app');
const { getFirestore } = dbRequire('firebase-admin/firestore');

import {
  ScenarioIdSchema,
  toPublicSnapshot,
} from '../packages/contracts/src/index.ts';
import {
  authoredScenarioSetup,
  scenarioTemplates,
  selectScenario,
} from '../packages/scenarios/src/catalogue.ts';
import { createScenarioWorld } from '../packages/scenarios/src/scenario-world.ts';
import {
  createKeyedRandom,
  reduceWorld,
  replayWorldEvents,
} from '../packages/world-engine/src/index.ts';
import { useScenarioObject } from '../packages/world-engine/src/scenario-mechanics.ts';

test('every scenario has a validated five-adult fallback with private secrets', () => {
  assert.deepEqual(
    scenarioTemplates.map(({ id }) => id),
    ScenarioIdSchema.options,
  );
  for (const { id } of scenarioTemplates) {
    const setup = authoredScenarioSetup(id);
    assert.equal(setup.cast.length, 5);
    const world = createScenarioWorld(
      id,
      `test-${id}`,
      '2035-05-01T00:00:00.000Z',
    );
    assert.match(world.map.id, new RegExp(`^scenario-${id}-`));
    assert.equal(world.agents.length, 5);
    const publicSnapshot = JSON.stringify(toPublicSnapshot(world));
    for (const { secret } of setup.cast) {
      assert.equal(publicSnapshot.includes(secret), false);
    }
  }
});

test('scenario object effects are bounded and replay from recorded events', () => {
  for (const [id, objectId, field] of [
    ['the-family', 'scenario-chores', 'choresRemaining'],
    ['the-party', 'scenario-music', 'musicPlaying'],
    ['the-cabin', 'scenario-heater', 'heating'],
    ['the-spaceship', 'scenario-console', 'missionStage'],
    ['the-roommates', 'scenario-turn', 'turnAgentId'],
  ]) {
    const world = createScenarioWorld(
      id,
      `test-${id}`,
      '2035-05-01T00:00:00.000Z',
    );
    const object = world.objects.find((item) => item.id === objectId);
    const actor = world.agents.find(
      (agent) => agent.position.x === object.position.x,
    );
    const result = reduceWorld(
      world,
      { agentId: actor.id, action: { type: 'USE_OBJECT', objectId } },
      new Date('2035-05-01T00:00:01.000Z'),
    );
    assert.equal(result.ok, true, result.reason);
    assert.notEqual(
      result.state.scenarioState[field],
      world.scenarioState[field],
    );
    assert.deepEqual(replayWorldEvents(world, [result.event]), result.state);
  }
});

test('completed chores reject further uses without changing the world', () => {
  let world = createScenarioWorld(
    'the-family',
    'family',
    '2035-05-01T00:00:00.000Z',
  );
  const actor = world.agents.find((agent) => agent.position.x === 2);
  const action = {
    agentId: actor.id,
    action: { type: 'USE_OBJECT', objectId: 'scenario-chores' },
  };
  for (let i = 0; i < 3; i += 1) {
    const result = reduceWorld(
      world,
      action,
      new Date('2035-05-01T00:00:01.000Z'),
    );
    assert.equal(result.ok, true, result.reason);
    world = result.state;
  }
  const rejected = reduceWorld(
    world,
    action,
    new Date('2035-05-01T00:00:01.000Z'),
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /complete/);
  assert.deepEqual(rejected.state, world);
});

test('roommates request, cede, cancel and reclaim a bounded shared-space turn', () => {
  let state = createScenarioWorld(
    'the-roommates',
    'roommates',
    '2035-05-01T00:00:00.000Z',
  ).scenarioState;
  const use = (agent, sequence) => {
    const result = useScenarioObject(state, 'scenario-turn', agent, sequence);
    assert.ok(result.state);
    state = result.state;
  };
  use('agent-1', 1);
  use('agent-2', 2);
  use('agent-3', 3);
  assert.equal(state.turnAgentId, 'agent-1');
  assert.deepEqual(state.waitingAgentIds, ['agent-2', 'agent-3']);
  use('agent-3', 4);
  assert.deepEqual(state.waitingAgentIds, ['agent-2']);
  use('agent-1', 5);
  assert.equal(state.turnAgentId, 'agent-2');
  assert.equal(state.turnStartedSequence, 5);
  use('agent-1', 6);
  assert.deepEqual(state.waitingAgentIds, ['agent-1']);
  use('agent-3', 10);
  assert.equal(state.turnAgentId, 'agent-3');
  assert.deepEqual(state.waitingAgentIds, ['agent-1']);
  use('agent-3', 11);
  assert.equal(state.turnAgentId, 'agent-1');
  assert.deepEqual(state.waitingAgentIds, []);
});

test('a repeated scenario restart changes its authored room arrangement', () => {
  const first = createScenarioWorld(
    'the-family',
    'first',
    '2035-05-01T00:00:00.000Z',
  );
  const second = createScenarioWorld(
    'the-family',
    'second',
    '2035-05-01T01:00:00.000Z',
    { previousMapId: first.map.id },
  );
  assert.notEqual(first.map.id, second.map.id);
  assert.notDeepEqual(first.objects, second.objects);
});

test('scenario selection covers all six choices and rejects biased tail samples', () => {
  const range = 2 ** 32;
  assert.deepEqual(
    Array.from({ length: 6 }, (_, index) =>
      selectScenario({ next: () => index / range }),
    ),
    scenarioTemplates.map(({ id }) => id),
  );
  const values = [(range - 1) / range, 2 / range];
  assert.equal(selectScenario({ next: () => values.shift() }), 'the-party');
});

test('a selected restart generates the cast for that scenario and falls back in the same scenario', async () => {
  const date = new Date('2035-05-01T12:00:00.000Z');
  const saved = [];
  let shouldFail = false;
  let requested;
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
      setupFallback,
    ) {
      saved.push({ episode, initial, setupFallback });
      return {
        episodeId: episode.id,
        duplicate: false,
        ...(setupFallback ? { setupFallback } : {}),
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
      officeSetupProvider: async (_text, _seed, _usage, scenarioId) => {
        requested = scenarioId;
        if (shouldFail) throw new Error('unavailable');
        const setup = authoredScenarioSetup(scenarioId);
        setup.cast[0].name = 'Generated Person';
        return setup;
      },
    },
  );
  const request = {
    expectedEpisodeId: 'episode-2035-05-01',
    idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
    scenarioId: 'the-cabin',
    text: 'A spaceship arrives',
  };
  await room.restartEpisode('root', request);
  assert.equal(requested, 'the-cabin');
  assert.equal(saved[0].episode.scenarioId, 'the-cabin');
  assert.equal(saved[0].initial.agents[0].name, 'Generated Person');
  assert.equal(saved[0].initial.scenarioState.scenarioId, 'the-cabin');
  shouldFail = true;
  const result = await room.restartEpisode('root', {
    ...request,
    idempotencyKey: 'bc3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  });
  assert.equal(result.setupFallback, true);
  assert.equal(saved[1].episode.scenarioId, 'the-cabin');
  assert.equal(
    saved[1].initial.agents[0].name,
    authoredScenarioSetup('the-cabin').cast[0].name,
  );
});

test('daily generation runs once without viewers and snapshot uses its committed world', async () => {
  const now = new Date('2035-05-01T12:00:00.000Z');
  let saved;
  let generated = 0;
  const repository = {
    async currentLiveEpisode(defaultEpisode) {
      return saved?.episode ?? defaultEpisode;
    },
    async claimDailyInitialization() {
      return saved ? undefined : 1;
    },
    async initializeDailyEpisode(
      episode,
      initial,
      _worker,
      _token,
      _now,
      fallback,
    ) {
      saved = { episode, initial, fallback };
    },
    async loadInitialCheckpoint() {
      return saved?.initial;
    },
    async loadLatestPublicSnapshot() {
      return saved ? toPublicSnapshot(saved.initial) : undefined;
    },
    async reviewedCast() {
      return null;
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => now },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      scenarioCatalogue: true,
      requireViewers: true,
      sharedPresence: true,
      officeSetupProvider: async (_text, _seed, _usage, scenarioId) => {
        generated += 1;
        const setup = authoredScenarioSetup(scenarioId);
        setup.cast[0].name = 'Generated Person';
        return setup;
      },
    },
  );
  await assert.rejects(room.snapshot(), /prepared/);
  await room.tick();
  await room.tick();
  const snapshot = await room.snapshot();
  assert.equal(generated, 1);
  assert.equal(snapshot.episode.scenarioId, saved.episode.scenarioId);
  assert.equal(snapshot.snapshot.agents[0].name, 'Generated Person');
  assert.equal(saved.fallback, false);
});

test('daily setup premise and cast are published without admin review', async () => {
  const now = new Date('2035-05-01T12:00:00.000Z');
  let saved;
  let premise;
  let cast;
  const repository = {
    async currentLiveEpisode(day) {
      return saved?.episode ?? day;
    },
    async claimDailyInitialization() {
      return saved ? undefined : 1;
    },
    async initializeDailyEpisode(episode, initial) {
      saved = { episode, initial };
    },
    async loadInitialCheckpoint() {
      return saved?.initial;
    },
    async loadLatestPublicSnapshot() {
      return saved ? toPublicSnapshot(saved.initial) : undefined;
    },
    async initialRestartSuggestion() {
      return null;
    },
    async publicPremise() {
      return premise ?? null;
    },
    async publishPremise(_id, text) {
      premise = text;
    },
    async reviewedCast() {
      return cast ?? null;
    },
    async publishCast(_id, profiles) {
      cast = profiles;
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => now },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      scenarioCatalogue: true,
      requireViewers: true,
      sharedPresence: true,
      officeSetupProvider: async (_text, _seed, _usage, scenarioId) =>
        authoredScenarioSetup(scenarioId),
      castProfileProvider: async (agents) =>
        agents.map(({ id }) => ({
          agentId: id,
          role: 'Resident',
          traits: ['calm'],
          history: 'A reviewed public history.',
        })),
    },
  );
  await room.tick();
  assert.equal(
    premise,
    authoredScenarioSetup(saved.episode.scenarioId).premise,
  );
  assert.equal(cast?.length, 5);
});

test('daily scenarios reach every template across keyed daily seeds', () => {
  const seen = new Set();
  for (let day = 1; day <= 400; day += 1)
    seen.add(
      selectScenario(
        createKeyedRandom(`daily-scenario-v1:episode-2035-day-${day}`),
      ),
    );
  assert.deepEqual(
    [...seen].sort(),
    scenarioTemplates.map(({ id }) => id).sort(),
  );
});

test('UTC rollover generates a new daily episode and records same-scenario fallback', async () => {
  let now = new Date('2035-05-01T23:59:59.000Z');
  const saved = new Map();
  const requests = [];
  const repository = {
    async currentLiveEpisode(day) {
      return saved.get(day.id)?.episode ?? day;
    },
    async claimDailyInitialization(id) {
      return saved.has(id) ? undefined : 1;
    },
    async initializeDailyEpisode(
      episode,
      initial,
      _worker,
      _token,
      _now,
      fallback,
    ) {
      saved.set(episode.id, { episode, initial, fallback });
    },
    async loadInitialCheckpoint(id) {
      return saved.get(id)?.initial;
    },
  };
  const room = new LiveRoom(
    repository,
    { now: () => now },
    createFakeProvider(),
    'worker',
    {
      episodeRestarts: true,
      scenarioCatalogue: true,
      requireViewers: true,
      sharedPresence: true,
      officeSetupProvider: async (_text, _seed, _usage, id) => {
        requests.push(id);
        if (requests.length === 2) throw new Error('unavailable');
        return authoredScenarioSetup(id);
      },
    },
  );
  await room.tick();
  now = new Date('2035-05-02T00:00:00.000Z');
  await room.tick();
  await room.tick();
  assert.equal(requests.length, 2);
  const second = saved.get('episode-2035-05-02');
  assert.equal(second.fallback, true);
  assert.equal(second.episode.scenarioId, requests[1]);
  assert.equal(
    second.initial.agents[0].name,
    authoredScenarioSetup(requests[1]).cast[0].name,
  );
});

test(
  'Firestore fences concurrent daily initialization and restart scenario idempotency',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const app = initializeApp(
      { projectId: `demo-scenario-${randomUUID()}` },
      `scenario-${randomUUID()}`,
    );
    try {
      const repository = new FirestoreSimulationRepository(getFirestore(app), {
        enforceCurrentEpisode: true,
      });
      const now = new Date('2035-05-01T12:00:00.000Z');
      const day = episodeAt(now);
      const claims = await Promise.all([
        repository.claimDailyInitialization(
          day.id,
          'first',
          1000,
          now.getTime(),
        ),
        repository.claimDailyInitialization(
          day.id,
          'second',
          1000,
          now.getTime(),
        ),
      ]);
      assert.equal(claims.filter((token) => token !== undefined).length, 1);
      const owner = claims[0] === undefined ? 'second' : 'first';
      const token = claims.find((value) => value !== undefined);
      const newer = await repository.claimDailyInitialization(
        day.id,
        'replacement',
        1000,
        now.getTime() + 1001,
      );
      assert.ok(newer > token);
      const episode = {
        ...day,
        scenarioId: 'the-cabin',
        scenario: 'The Cabin',
      };
      const initial = createScenarioWorld('the-cabin', day.id, day.startsAt);
      await assert.rejects(
        repository.initializeDailyEpisode(
          episode,
          initial,
          owner,
          token,
          now.getTime() + 1001,
          false,
        ),
        /fenced|expired/,
      );
      await repository.initializeDailyEpisode(
        episode,
        initial,
        'replacement',
        newer,
        now.getTime() + 1002,
        true,
      );
      assert.deepEqual(
        await repository.currentLiveEpisode(day, now.getTime() + 1002),
        episode,
      );
      assert.deepEqual(await repository.loadInitialCheckpoint(day.id), initial);
      assert.equal(await repository.dailySetupFallback(day.id), true);
      assert.equal(await repository.initialSetupFallback(day.id), true);

      const clock = { now: () => new Date(now.getTime() + 1002) };
      let generated = 0;
      let failGeneration = false;
      const room = new LiveRoom(
        repository,
        clock,
        createFakeProvider(),
        'worker',
        {
          episodeRestarts: true,
          officeSetupProvider: async (_text, _seed, _usage, id) => {
            generated += 1;
            if (failGeneration) throw new Error('unavailable');
            return authoredScenarioSetup(id);
          },
        },
      );
      const request = {
        expectedEpisodeId: day.id,
        idempotencyKey: randomUUID(),
        scenarioId: 'the-party',
      };
      const first = await room.restartEpisode('root', request);
      assert.equal(
        (await room.restartEpisode('root', request)).duplicate,
        true,
      );
      assert.equal(generated, 1);
      await assert.rejects(
        room.restartEpisode('root', { ...request, scenarioId: 'the-family' }),
        /conflict/i,
      );
      assert.equal(
        (await repository.loadInitialCheckpoint(first.episodeId)).scenarioState
          .scenarioId,
        'the-party',
      );
      assert.equal(
        await repository.initialSetupFallback(first.episodeId),
        false,
      );
      failGeneration = true;
      const fallback = await room.restartEpisode('root', {
        expectedEpisodeId: first.episodeId,
        idempotencyKey: randomUUID(),
        scenarioId: 'the-cabin',
      });
      assert.equal(fallback.setupFallback, true);
      assert.equal(
        await repository.initialSetupFallback(fallback.episodeId),
        true,
      );
    } finally {
      await deleteApp(app);
    }
  },
);
