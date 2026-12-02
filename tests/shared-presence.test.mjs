import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { episodeAt, LiveRoom } from '../apps/api/src/room.ts';
import { FirestoreSimulationRepository } from '../packages/database/src/index.ts';

const require = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

async function setup() {
  const app = initializeApp(
    { projectId: `demo-shared-${randomUUID()}` },
    `shared-${randomUUID()}`,
  );
  const firestore = getFirestore(app);
  let time = Date.parse('2035-05-01T12:00:00Z');
  const clock = { now: () => new Date(time) };
  const repository = new FirestoreSimulationRepository(firestore, {
    enforceCurrentEpisode: true,
    requireViewers: true,
    sharedPresence: true,
    presenceClock: clock,
  });
  return {
    repository,
    firestore,
    now: () => time,
    advance: (milliseconds) => {
      time += milliseconds;
    },
    episodeId: episodeAt(clock.now()).id,
    close: () => deleteApp(app),
  };
}

test(
  'shared gateways fence the worker only after the last viewer leaves',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const state = await setup();
    const { repository, episodeId } = state;
    try {
      assert.equal(await repository.sharedViewersPresent(), false);
      assert.equal(
        await repository.acquireWorkerLease(
          episodeId,
          'worker',
          120000,
          state.now(),
        ),
        undefined,
      );
      await repository.setGatewayViewers('gateway-a', true);
      const lease = await repository.acquireWorkerLease(
        episodeId,
        'worker',
        120000,
        state.now(),
      );
      assert.ok(lease);
      await repository.setGatewayViewers('gateway-b', true);
      await repository.setGatewayViewers('gateway-a', false);
      assert.ok(
        await repository.renewWorkerLease(
          episodeId,
          'worker',
          lease.fencingToken,
          120000,
          state.now(),
        ),
      );
      await repository.setGatewayViewers('gateway-b', false);
      await repository.setGatewayViewers('gateway-a', true);
      assert.equal(
        await repository.renewWorkerLease(
          episodeId,
          'worker',
          lease.fencingToken,
          120000,
          state.now(),
        ),
        undefined,
      );
      assert.ok(
        await repository.acquireWorkerLease(
          episodeId,
          'next-worker',
          120000,
          state.now(),
        ),
      );
    } finally {
      await state.close();
    }
  },
);

test(
  'expired presence denies leases and a later heartbeat fences prior work',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const state = await setup();
    const { repository, episodeId } = state;
    try {
      await repository.setGatewayViewers('gateway-a', true);
      const lease = await repository.acquireWorkerLease(
        episodeId,
        'worker',
        120000,
        state.now(),
      );
      assert.ok(lease);
      state.advance(45000);
      assert.equal(await repository.sharedViewersPresent(), false);
      assert.equal(
        await repository.renewWorkerLease(
          episodeId,
          'worker',
          lease.fencingToken,
          120000,
          state.now(),
        ),
        undefined,
      );
      await repository.setGatewayViewers('gateway-a', true);
      assert.equal(
        await repository.renewWorkerLease(
          episodeId,
          'worker',
          lease.fencingToken,
          120000,
          state.now(),
        ),
        undefined,
      );
      const local = new FirestoreSimulationRepository(state.firestore, {
        enforceCurrentEpisode: true,
        requireViewers: true,
      });
      await assert.rejects(local.setViewersPresent(true), /Shared presence/);
      await assert.rejects(
        local.acquireWorkerLease(
          episodeId,
          'local-worker',
          120000,
          state.now(),
        ),
        /Shared presence/,
      );
    } finally {
      await state.close();
    }
  },
);

test(
  'shared presence rejects a new gateway at capacity but allows renewal',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const state = await setup();
    try {
      const sharedViewers = Object.fromEntries(
        Array.from({ length: 1000 }, (_, index) => [
          `gateway-${index}`,
          state.now() + 45000,
        ]),
      );
      await state.firestore.collection('liveRoom').doc('control').set({
        running: true,
        revision: 1,
        viewersPresent: true,
        sharedViewers,
      });
      await state.repository.setGatewayViewers('gateway-0', true);
      await assert.rejects(
        state.repository.setGatewayViewers('another-gateway', true),
        /capacity exceeded/,
      );
      state.advance(45000);
      await state.repository.setGatewayViewers('another-gateway', true);
      assert.equal(await state.repository.sharedViewersPresent(), true);
    } finally {
      await state.close();
    }
  },
);

test(
  'an in-flight decision cannot commit after all gateways leave and return',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const state = await setup();
    let started;
    let release;
    const decisionStarted = new Promise((resolve) => {
      started = resolve;
    });
    const decisionReleased = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(
      state.repository,
      { now: () => new Date(state.now()) },
      {
        async decide() {
          started();
          await decisionReleased;
          return {
            output: { action: { type: 'WAIT', seconds: 1 } },
            usage: { inputTokens: 0, outputTokens: 0 },
          };
        },
      },
      'worker',
      { requireViewers: true, sharedPresence: true, simulationControls: true },
    );
    let task;
    try {
      await state.repository.setGatewayViewers('gateway-a', true);
      await room.setViewersPresent(true);
      task = room.tick();
      await decisionStarted;
      await state.repository.setGatewayViewers('gateway-a', false);
      await state.repository.setGatewayViewers('gateway-b', true);
      release();
      await task;
      assert.deepEqual(
        await state.repository.readEventsAfter(state.episodeId, 0),
        [],
      );
    } finally {
      release();
      if (task) await Promise.allSettled([task]);
      await room.stop();
      await state.close();
    }
  },
);
