import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createAdminApi } from '../apps/api/src/admin-api.ts';
import { FirestoreSimulationRepository } from '../packages/database/src/index.ts';

const require = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const auditId = 'c0de1e55-e12e-455e-a5a2-f5cab14a3fc5';
const at = '2035-05-01T12:00:00.000Z';

async function request(api, authorization, body = { running: false }) {
  const result = { status: 200 };
  await api(
    {
      originalUrl: '/api/root/simulation',
      method: 'POST',
      headers: { authorization },
      body,
    },
    {
      status(status) {
        result.status = status;
        return this;
      },
      json(body) {
        result.body = body;
        return body;
      },
      setHeader(name, value) {
        result[name] = value;
      },
    },
    () => {
      throw new Error('Unexpected next');
    },
  );
  return result;
}

test('only an explicitly claimed, non-revoked administrator can control the simulation', async () => {
  const calls = [];
  const api = createAdminApi(
    {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (token === 'invalid') throw new Error('invalid');
        return {
          uid: 'operator',
          root: token === 'root',
          admin: token === 'admin' ? true : 'true',
        };
      },
    },
    {
      async setSimulationRunningAsAdmin(running, audit) {
        calls.push({ running, audit });
        return { running };
      },
    },
    { now: () => new Date(at) },
    () => auditId,
  );
  assert.equal((await request(api)).status, 401);
  assert.equal((await request(api, 'Bearer invalid')).status, 401);
  assert.equal((await request(api, 'Bearer root')).status, 403);
  assert.equal((await request(api, 'Bearer admin', {})).status, 400);
  assert.deepEqual((await request(api, 'Bearer admin')).body, {
    running: false,
  });
  assert.deepEqual(calls, [
    { running: false, audit: { id: auditId, actorId: 'operator', at } },
  ]);
});

test('admin control fails closed when the audit transaction fails', async () => {
  const api = createAdminApi(
    {
      async verifyIdToken() {
        return { uid: 'operator', admin: true };
      },
    },
    {
      async setSimulationRunningAsAdmin() {
        throw new Error('write failed');
      },
    },
    { now: () => new Date(at) },
    () => auditId,
  );
  const result = await request(api, 'Bearer admin');
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, { error: 'Simulation control unavailable' });
  assert.equal(result['Cache-Control'], 'no-store');
});

test(
  'admin audit and pause are committed atomically',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-admin-${randomUUID()}` },
      `admin-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
    });
    const audit = { id: auditId, actorId: 'operator', at };
    try {
      const now = Date.parse(at);
      const lease = await repository.acquireWorkerLease(
        'episode-2035-05-01',
        'worker',
        60000,
        now,
      );
      assert.ok(lease);
      assert.deepEqual(
        await repository.setSimulationRunningAsAdmin(false, audit),
        { running: false },
      );
      assert.equal(
        await repository.renewWorkerLease(
          'episode-2035-05-01',
          'worker',
          lease.fencingToken,
          60000,
          now,
        ),
        undefined,
      );
      assert.deepEqual(
        (await firestore.collection('adminAudit').doc(auditId).get()).data(),
        {
          actorId: 'operator',
          at,
          action: 'simulation-control',
          running: false,
        },
      );
      await assert.rejects(repository.setSimulationRunningAsAdmin(true, audit));
      assert.deepEqual(await repository.simulationControl(), {
        running: false,
      });
    } finally {
      await deleteApp(app);
    }
  },
);
