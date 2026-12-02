import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  applyCharacterUpdates,
  describeCondition,
  describeReflection,
} from '../apps/web/src/characters.ts';
import {
  describePublicEvent,
  LivePlaybackBacklog,
  PublicEventCursor,
} from '../apps/web/src/history.ts';

const event = (
  sequence,
  type = 'action.applied',
  payload = {
    agentId: 'mara',
    action: { type: 'SPEAK', text: 'Hello <world>' },
  },
) => ({
  version: 1,
  episodeId: 'episode-one',
  eventId: `event-${sequence}`,
  sequence,
  occurredAt: '2026-01-01T00:00:00.000Z',
  type,
  payload,
});

test('history resumes without duplicates and rejects gaps or another episode', () => {
  const cursor = new PublicEventCursor('episode-one');
  assert.equal(cursor.accept(event(1)), true);
  assert.equal(cursor.accept(event(1)), false);
  assert.throws(() => cursor.accept(event(3)), /gap/i);
  assert.equal(cursor.sequence, 1);
  assert.throws(
    () => cursor.accept({ ...event(2), episodeId: 'other' }),
    /episode/i,
  );
  assert.equal(cursor.accept(event(2)), true);
});

test('only live events count toward bounded playback and completed events free space', () => {
  const backlog = new LivePlaybackBacklog();
  for (let sequence = 1; sequence <= 100; sequence += 1) {
    assert.equal(backlog.add(sequence, 100), true);
    backlog.complete(sequence, 100);
  }
  for (let sequence = 101; sequence <= 120; sequence += 1)
    assert.equal(backlog.add(sequence, 100), true);
  backlog.complete(101, 100);
  assert.equal(backlog.add(121, 100), true);
  assert.equal(backlog.add(122, 100), false);
});

test('history describes public dialogue, movement and hidden actions', () => {
  const names = new Map([['mara', 'Mara']]);
  assert.equal(describePublicEvent(event(1), names), 'Mara: Hello <world>');
  assert.equal(
    describePublicEvent(
      event(2, 'action.applied', {
        agentId: 'mara',
        action: { type: 'MOVE_TO', position: { x: 2, y: 3 } },
      }),
      names,
    ),
    'Mara moved to (2, 3).',
  );
  assert.equal(
    describePublicEvent(event(3, 'agent.action_hidden', {}), names),
    'A private action occurred.',
  );
});

test('cast conditions update from ordered public actions and hidden events', () => {
  const agents = Array.from({ length: 5 }, (_, index) => ({
    id: `agent-${index}`,
    name: `Agent ${index}`,
    position: { x: index, y: 0 },
    status: 'idle',
  }));
  const condition = {
    mood: { valence: -30, arousal: 55 },
    needs: { rest: 67.2, connection: 32.8 },
    personality: { sociability: 51, reactivity: 50 },
  };
  const characterUpdates = agents.map(({ id }) => ({ agentId: id, condition }));
  applyCharacterUpdates(
    agents,
    event(1, 'agent.action_hidden', { characterUpdates }),
  );
  assert.match(
    describeCondition(agents[0].condition),
    /Mood: tense.*Rest need: 67\/100.*Connection need: 33\/100/,
  );
  const altered = structuredClone(characterUpdates);
  altered[0].condition.mood.valence = 30;
  altered[0].condition.reflection = {
    thought: 'safety',
    basedOnSequence: 2,
  };
  applyCharacterUpdates(
    agents,
    event(2, 'action.applied', {
      agentId: 'agent-0',
      action: { type: 'WAIT', seconds: 1 },
      characterUpdates: altered,
    }),
  );
  assert.match(describeCondition(agents[0].condition), /Mood: positive/);
  assert.equal(
    describeReflection(agents[0].condition.reflection),
    'I should find a safe way out.',
  );
  altered[1].agentId = altered[0].agentId;
  assert.throws(
    () =>
      applyCharacterUpdates(
        agents,
        event(3, 'agent.action_hidden', { characterUpdates: altered }),
      ),
    /roster/,
  );
});

test(
  'public event reads page through long histories in order',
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
      { projectId: `demo-history-test-${Date.now()}` },
      `history-test-${Date.now()}`,
    );
    try {
      const db = getFirestore(app);
      const batch = db.batch();
      const episodeId = 'history-test';
      for (let sequence = 1; sequence <= 205; sequence++) {
        batch.set(
          db.doc(`episodes/${episodeId}/publicEvents/event-${sequence}`),
          {
            version: 1,
            episodeId,
            eventId: `event-${sequence}`,
            sequence,
            occurredAt: '2026-01-01T00:00:00.000Z',
            type: 'agent.action_hidden',
            payload: {},
          },
        );
      }
      await batch.commit();
      const repository = new FirestoreSimulationRepository(db);
      const first = await repository.readPublicEventsAfter(episodeId, 0, 100);
      const second = await repository.readPublicEventsAfter(
        episodeId,
        100,
        100,
      );
      const third = await repository.readPublicEventsAfter(episodeId, 200, 100);
      assert.deepEqual(
        [first.length, second.length, third.length],
        [100, 100, 5],
      );
      assert.deepEqual(
        [...first, ...second, ...third].map((item) => item.sequence),
        Array.from({ length: 205 }, (_, index) => index + 1),
      );
      await assert.rejects(
        repository.readPublicEventsAfter(episodeId, 0, 0),
        /Limit/,
      );
    } finally {
      await deleteApp(app);
    }
  },
);
