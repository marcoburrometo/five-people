import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { FirestoreSimulationRepository } from '../packages/database/src/index.ts';

const require = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

test(
  'a replacement instance fences old presence, worker leases and admin writes',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-single-${randomUUID()}` },
      `single-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = () =>
      new FirestoreSimulationRepository(firestore, {
        enforceCurrentEpisode: true,
        requireViewers: true,
        singleInstanceId: randomUUID(),
      });
    const old = repository();
    const next = repository();
    const now = Date.parse('2035-05-01T12:00:00Z');
    const episode = 'episode-2035-05-01';
    try {
      await old.claimSingleInstance();
      await old.setViewersPresent(true);
      const lease = await old.acquireWorkerLease(episode, 'old', 60000, now);
      assert.ok(lease);
      await next.claimSingleInstance();
      await assert.rejects(
        old.claimSingleInstance(),
        /only be claimed at startup/,
      );
      await assert.rejects(old.setViewersPresent(false), /ownership/);
      await assert.rejects(
        old.renewWorkerLease(episode, 'old', lease.fencingToken, 60000, now),
        /ownership/,
      );
      await assert.rejects(
        old.setSimulationRunningAsAdmin(false, {
          id: randomUUID(),
          actorId: 'operator',
          at: new Date(now).toISOString(),
        }),
        /ownership/,
      );
      assert.equal((await firestore.collection('adminAudit').get()).size, 0);
      await next.setViewersPresent(true);
      assert.ok(await next.acquireWorkerLease(episode, 'new', 60000, now));
    } finally {
      await deleteApp(app);
    }
  },
);
