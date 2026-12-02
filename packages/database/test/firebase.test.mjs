import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { toPublicSnapshot } from '@five-people/contracts';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  reduceWorld,
  replayWorldEvents,
} from '../../world-engine/src/index.ts';
import {
  FirestoreSimulationRepository,
  restoreFromRepository,
} from '../src/index.ts';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const emulator = emulatorHost?.split(':');
const integrationEnabled = Boolean(emulatorHost && emulator?.length === 2);

function makeWorld() {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    version: 1,
    episodeId: `firebase-test-${Date.now()}`,
    sequence: 0,
    updatedAt: timestamp,
    map: { id: 'office', width: 10, height: 8 },
    agents: Array.from({ length: 5 }, (_, index) => ({
      id: `agent-${index + 1}`,
      name: `Agent ${index + 1}`,
      position: { x: index, y: 0 },
      status: 'idle',
      private: {
        goals: ['Make a friend'],
        secrets: ['A private secret'],
        memories: [],
      },
    })),
    objects: [],
  };
}

function reduce(
  world,
  agentId,
  action,
  sequence,
  eventId = `event-${sequence}`,
  recordMemories = false,
) {
  const timestamp = Date.parse(world.updatedAt) + sequence * 1000;
  const result = reduceWorld(
    world,
    { agentId, action },
    new Date(timestamp),
    eventId,
    recordMemories,
  );
  assert.equal(result.ok, true);
  return result;
}

test(
  'Firestore commits fenced state and events atomically and enforces public rules',
  { skip: !integrationEnabled },
  async () => {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const rulesEnvironment = await initializeTestEnvironment({
      projectId,
      firestore: {
        host: emulator[0],
        port: Number(emulator[1]),
        rules: readFileSync(join(workspaceRoot, 'firestore.rules'), 'utf8'),
      },
    });
    const adminApp = initializeApp(
      { projectId },
      `firebase-test-${Date.now()}`,
    );

    try {
      const adminDb = getFirestore(adminApp);
      const repository = new FirestoreSimulationRepository(adminDb);
      const initialWorld = makeWorld();
      const firstLease = await repository.acquireWorkerLease(
        initialWorld.episodeId,
        'worker-one',
        100,
        1_000,
      );
      assert.ok(firstLease);

      const first = reduce(
        initialWorld,
        'agent-1',
        {
          type: 'WHISPER',
          targetAgentId: 'agent-2',
          text: 'Private message that must not be public',
        },
        1,
        'event-1',
        true,
      );
      assert.equal(
        await repository.commitEvent(
          first.event,
          first.state,
          toPublicSnapshot(first.state),
          firstLease.fencingToken,
          {},
          1_001,
        ),
        true,
      );
      assert.equal(
        await repository.commitEvent(
          first.event,
          first.state,
          toPublicSnapshot(first.state),
          firstLease.fencingToken,
          {},
          1_001,
        ),
        false,
      );
      assert.deepEqual(
        await repository.loadCurrentState(initialWorld.episodeId),
        first.state,
      );
      assert.equal(
        (
          await repository.loadPrivateAgentState(
            initialWorld.episodeId,
            'agent-1',
          )
        ).secrets[0],
        'A private secret',
      );
      assert.match(
        JSON.stringify(
          await repository.loadPrivateAgentState(
            initialWorld.episodeId,
            'agent-2',
          ),
        ),
        /Private message/,
      );

      await repository.saveCheckpoint(
        {
          version: 1,
          episodeId: first.state.episodeId,
          sequence: first.state.sequence,
          capturedAt: first.state.updatedAt,
          state: first.state,
        },
        firstLease.fencingToken,
        1_002,
      );

      const publicDb = rulesEnvironment.unauthenticatedContext().firestore();
      const publicSnapshotRef = doc(
        publicDb,
        `episodes/${initialWorld.episodeId}/publicSnapshots/0000000000000001`,
      );
      const publicSnapshot = await assertSucceeds(getDoc(publicSnapshotRef));
      assert.equal('private' in publicSnapshot.data().agents[0], false);
      const publicEventRef = doc(
        publicDb,
        `episodes/${initialWorld.episodeId}/publicEvents/${first.event.eventId}`,
      );
      const publicEventSnapshot = await assertSucceeds(getDoc(publicEventRef));
      assert.equal(publicEventSnapshot.data().type, 'agent.action_hidden');
      assert.equal(
        JSON.stringify(publicEventSnapshot.data()).includes('Private message'),
        false,
      );
      await assertFails(
        getDoc(
          doc(
            publicDb,
            `episodes/${initialWorld.episodeId}/events/${first.event.eventId}`,
          ),
        ),
      );
      await assertFails(
        getDoc(
          doc(
            publicDb,
            `episodes/${initialWorld.episodeId}/privateAgents/agent-1`,
          ),
        ),
      );
      await assertFails(
        setDoc(
          doc(
            publicDb,
            `episodes/${initialWorld.episodeId}/publicSnapshots/0000000000000001`,
          ),
          {},
        ),
      );

      const secondLease = await repository.acquireWorkerLease(
        initialWorld.episodeId,
        'worker-two',
        100_000,
        1_101,
      );
      assert.ok(secondLease);
      const second = reduce(
        first.state,
        'agent-2',
        { type: 'SPEAK', text: 'Hello.' },
        2,
      );
      await assert.rejects(
        repository.commitEvent(
          second.event,
          second.state,
          toPublicSnapshot(second.state),
          firstLease.fencingToken,
          {},
          1_102,
        ),
        /fenced/,
      );
      assert.equal(
        await repository.commitEvent(
          second.event,
          second.state,
          toPublicSnapshot(second.state),
          secondLease.fencingToken,
          {},
          1_102,
        ),
        true,
      );

      const competingA = reduce(
        second.state,
        'agent-3',
        { type: 'SPEAK', text: 'I agree.' },
        3,
        'event-3a',
      );
      const competingB = reduce(
        second.state,
        'agent-4',
        { type: 'SPEAK', text: 'I disagree.' },
        3,
        'event-3b',
      );
      const commits = await Promise.allSettled([
        repository.commitEvent(
          competingA.event,
          competingA.state,
          toPublicSnapshot(competingA.state),
          secondLease.fencingToken,
          {},
          1_103,
        ),
        repository.commitEvent(
          competingB.event,
          competingB.state,
          toPublicSnapshot(competingB.state),
          secondLease.fencingToken,
          {},
          1_103,
        ),
      ]);
      assert.equal(
        commits.filter(
          (commit) => commit.status === 'fulfilled' && commit.value,
        ).length,
        1,
      );

      const restored = await restoreFromRepository(
        repository,
        initialWorld.episodeId,
        initialWorld,
        replayWorldEvents,
      );
      assert.equal(restored.sequence, 3);
      assert.equal(
        (await repository.readEventsAfter(initialWorld.episodeId, 0)).length,
        3,
      );
    } finally {
      await rulesEnvironment.cleanup();
      await adminApp.delete();
    }
  },
);
