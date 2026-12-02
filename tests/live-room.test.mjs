import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { createPublicReflectionProvider } from '../apps/api/src/reflections.ts';
import { episodeAt, LiveRoom } from '../apps/api/src/room.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import { DailyBudget } from '../packages/agent-engine/src/index.ts';
import {
  createFakeProvider,
  createScriptedFakeProvider,
} from '../packages/ai-provider/src/index.ts';
import {
  PublicSnapshotSchema,
  toPublicWorldEvent,
  WorldEventSchema,
} from '../packages/contracts/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import { replayWorldEvents } from '../packages/world-engine/src/index.ts';

test('episodes switch at UTC midnight and last exactly 24 hours', () => {
  const first = episodeAt(new Date('2035-05-01T23:59:59.999Z'));
  const second = episodeAt(new Date('2035-05-02T00:00:00.000Z'));
  assert.equal(first.endsAt, second.startsAt);
  assert.equal(Date.parse(first.endsAt) - Date.parse(first.startsAt), 86400000);
  assert.notEqual(first.id, second.id);
  assert.equal(first.scenarioId, 'the-open-office');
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

test('public reflections use only classified signals and replay with the action', async () => {
  const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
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
        output: { thought: 'safety', mood: 'tense' },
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
    async readEventsAfter() {
      return [];
    },
    async readPublicEventsAfter() {
      return [];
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
      action: { type: 'SPEAK', text: 'Fire! Leave now. private-token' },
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
  assert.doesNotMatch(JSON.stringify(prompt), /private-token|Fire!|mara-chen/);
  WorldEventSchema.parse(committed);
  PublicSnapshotSchema.parse(publicSnapshot);
  const actor = publicSnapshot.agents.find(
    (agent) => agent.id === committed.payload.agentId,
  );
  assert.deepEqual(actor.condition.reflection, {
    thought: 'safety',
    basedOnSequence: 1,
  });
  assert.deepEqual(actor.condition.mood, { valence: -30, arousal: 55 });
  const publicEvent = toPublicWorldEvent(committed);
  assert.deepEqual(
    publicEvent.payload.characterUpdates.find(
      (update) => update.agentId === actor.id,
    ).condition.reflection,
    actor.condition.reflection,
  );
  const episode = episodeAt(clock.now());
  assert.deepEqual(
    replayWorldEvents(createOfficeWorld(episode.id, episode.startsAt), [
      committed,
    ]),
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
        output: { thought: 'secret-provider-text', mood: 'tense' },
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
    assert.equal(repository.events[0].payload.action.type, 'MOVE_TO');
    assert.ok(
      repository.events
        .slice(1)
        .every((event) => event.payload.action.type === 'WAIT'),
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
        return { thought: 'safety', mood: 'tense' };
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
        ['MOVE_TO', 'WAIT'],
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
