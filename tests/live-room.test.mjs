import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { episodeAt, LiveRoom } from '../apps/api/src/room.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import { DailyBudget } from '../packages/agent-engine/src/index.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';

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
