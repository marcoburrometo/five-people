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
