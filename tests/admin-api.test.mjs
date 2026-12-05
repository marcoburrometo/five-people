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

async function request(
  api,
  authorization,
  body = { running: false },
  path = '/api/root/simulation',
  method = 'POST',
) {
  const result = { status: 200 };
  await api(
    {
      originalUrl: path,
      method,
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

test('production suggestions and restarts require admin, moderation and audited writes', async () => {
  const writes = [];
  let moderation = true;
  const diagnostics = {
    record() {},
    snapshot: () => ({
      history: 'current-process-only',
      entries: [
        {
          at,
          kind: 'director-finished',
          detail: 'private',
          suggestionFailure: 'Proposed plan failed world-rule preflight',
          validationIssues:
            'proposal attempt 1: $.steps[0].type: invalid_value',
          plannerUnsupportedReason: 'unsupported-consequence',
        },
      ],
    }),
  };
  const controls = {
    queue: {
      existingRootIntervention: async () => undefined,
      enqueueRootIntervention: async (...args) => {
        writes.push(args);
        return { sequence: 1, duplicate: false };
      },
    },
    room: {
      existingEpisodeRestart: async () => undefined,
      restartEpisode: async (...args) => {
        writes.push(args);
        return { episodeId: 'new-episode', duplicate: false };
      },
    },
    diagnostics,
    moderate: async () => {
      if (moderation === 'unavailable') throw new Error('offline');
      return moderation;
    },
  };
  const api = createAdminApi(
    {
      verifyIdToken: async (token, revoked) => {
        assert.equal(revoked, true);
        return { uid: 'operator', admin: token === 'admin', root: true };
      },
    },
    { setSimulationRunningAsAdmin: async (running) => ({ running }) },
    { now: () => new Date(at) },
    () => auditId,
    controls,
  );
  const suggestion = {
    text: 'A fictional surprise',
    idempotencyKey: randomUUID(),
  };
  const restart = {
    expectedEpisodeId: 'episode-2035-05-01',
    text: 'A fictional surprise',
    idempotencyKey: randomUUID(),
  };
  assert.equal(
    (await request(api, 'Bearer root', suggestion, '/api/root/interventions'))
      .status,
    403,
  );
  moderation = false;
  assert.equal(
    (await request(api, 'Bearer admin', suggestion, '/api/root/interventions'))
      .status,
    422,
  );
  moderation = 'unavailable';
  assert.equal(
    (await request(api, 'Bearer admin', restart, '/api/root/restart')).status,
    503,
  );
  assert.equal(writes.length, 0);
  moderation = true;
  assert.equal(
    (await request(api, 'Bearer admin', suggestion, '/api/root/interventions'))
      .status,
    200,
  );
  assert.equal(
    (await request(api, 'Bearer admin', restart, '/api/root/restart')).status,
    200,
  );
  assert.deepEqual(
    writes.map((args) => args[2]),
    [
      { id: auditId, actorId: 'operator', at },
      { id: auditId, actorId: 'operator', at },
    ],
  );
  const diagnostic = await request(
    api,
    'Bearer admin',
    undefined,
    '/api/root/diagnostics',
    'GET',
  );
  assert.equal(diagnostic.status, 200);
  assert.equal(diagnostic.body.entries[0].detail, undefined);
  assert.equal(
    diagnostic.body.entries[0].suggestionFailure,
    'Proposed plan failed world-rule preflight',
  );
  assert.equal(
    diagnostic.body.entries[0].validationIssues,
    'proposal attempt 1: $.steps[0].type: invalid_value',
  );
  assert.equal(
    diagnostic.body.entries[0].plannerUnsupportedReason,
    'unsupported-consequence',
  );
});

test('production initial setup requires the admin claim', async () => {
  let reads = 0;
  let unavailable = false;
  const setup = {
    episode: {
      id: 'episode-2035-05-01',
      scenarioId: 'the-open-office',
      scenario: 'The Open Office',
      startsAt: '2035-05-01T00:00:00.000Z',
      endsAt: '2035-05-02T00:00:00.000Z',
    },
    suggestion: 'A private suggestion.',
    agents: Array.from({ length: 5 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Character ${i}`,
      goals: [`Goal ${i}`],
      secrets: [`Secret ${i}`],
    })),
  };
  const api = createAdminApi(
    {
      verifyIdToken: async (token) => ({
        uid: token,
        admin: token === 'admin',
        root: true,
      }),
    },
    { setSimulationRunningAsAdmin: async (running) => ({ running }) },
    undefined,
    undefined,
    {
      queue: {},
      room: {
        initialSetup: async () => {
          reads += 1;
          if (unavailable) throw new Error('unavailable');
          return setup;
        },
      },
      diagnostics: {},
    },
  );
  const call = (token) =>
    request(api, token, undefined, '/api/root/initial-setup', 'GET');
  assert.equal((await call('Bearer root')).status, 403);
  assert.equal(reads, 0);
  const result = await call('Bearer admin');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, setup);
  assert.equal(result['Cache-Control'], 'no-store');
  assert.equal(reads, 1);
  unavailable = true;
  assert.equal((await call('Bearer admin')).status, 503);
});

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
