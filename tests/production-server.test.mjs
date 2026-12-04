import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createProductionServer } from '../apps/api/src/production-server.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
} from '../packages/database/src/index.ts';

const dbRequire = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const apiRequire = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = dbRequire('firebase-admin/app');
const { getFirestore } = dbRequire('firebase-admin/firestore');
const WebSocket = apiRequire('ws');
const origin = 'https://example.test';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail('Timed out waiting for production room');
}

test(
  'production admin controls moderate, audit and deduplicate story changes',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 30000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-admin-controls-${randomUUID()}` },
      `admin-controls-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const workerId = randomUUID();
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      singleInstanceId: workerId,
    });
    const moderated = [];
    const server = await createProductionServer({
      repository,
      credits: new FirestoreCreditLedger(firestore),
      auth: {
        async verifyIdToken(token, checkRevoked) {
          assert.equal(checkRevoked, true);
          return { uid: 'operator', admin: token === 'admin', root: true };
        },
      },
      settings: {
        ...createLiveProvider({ LIVE_TICK_MS: '300000' }),
        castProfileProvider: async (agents, premise) => {
          assert.doesNotMatch(
            JSON.stringify({ agents, premise }),
            /private|secret/i,
          );
          return agents.map(({ id }) => ({
            agentId: id,
            role: 'Artist',
            traits: ['Curious'],
            history: 'A fictional artist joined the team.',
          }));
        },
      },
      moderate: async (text) => {
        moderated.push(text);
        return text !== 'reject' && !text.includes('denied-profile');
      },
      webOrigin: origin,
      clock: { now: () => new Date() },
      workerId,
      onOwnershipLost: () => assert.fail('Unexpected ownership loss'),
    });
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      const base = `http://127.0.0.1:${port}`;
      await waitFor(async () => (await fetch(`${base}/api/room`)).ok);
      const call = (path, body, token = 'admin') =>
        fetch(`${base}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
      const account = await fetch(`${base}/api/account`, {
        headers: { Authorization: 'Bearer admin' },
      });
      assert.equal((await account.json()).isAdmin, true);
      const initial = await (await fetch(`${base}/api/room`)).json();
      const submission = {
        idempotencyKey: randomUUID(),
        text: 'A fictional surprise',
      };
      const auditId = randomUUID();
      const auditRef = firestore.collection('adminAudit').doc(auditId);
      await auditRef.create({ existing: true });
      const audit = {
        id: auditId,
        actorId: 'operator',
        at: new Date().toISOString(),
      };
      await assert.rejects(
        repository.enqueueRootIntervention('operator', submission, audit),
      );
      assert.equal(
        (await repository.publicSuggestionQueue()).entries.length,
        0,
      );
      const settings = createLiveProvider({ LIVE_TICK_MS: '300000' });
      const room = new LiveRoom(
        repository,
        { now: () => new Date() },
        settings.provider,
        workerId,
        { ...settings, episodeRestarts: true },
      );
      await assert.rejects(
        room.restartEpisode(
          'operator',
          {
            expectedEpisodeId: initial.episode.id,
            idempotencyKey: randomUUID(),
          },
          audit,
        ),
      );
      assert.equal(
        (await (await fetch(`${base}/api/room`)).json()).episode.id,
        initial.episode.id,
      );
      await auditRef.delete();
      assert.equal(
        (await call('/api/root/interventions', submission, 'root')).status,
        403,
      );
      assert.equal(
        (
          await call('/api/root/interventions', {
            ...submission,
            text: 'reject',
          })
        ).status,
        422,
      );
      assert.equal(
        (await call('/api/root/interventions', submission)).status,
        200,
      );
      assert.equal(
        (await call('/api/root/interventions', submission)).status,
        200,
      );
      const queue = await (await fetch(`${base}/api/suggestions/queue`)).json();
      assert.equal(queue.entries[0].text, submission.text);
      const restart = {
        expectedEpisodeId: initial.episode.id,
        idempotencyKey: randomUUID(),
        text: 'Another fictional surprise',
      };
      assert.equal((await call('/api/root/restart', restart)).status, 200);
      assert.equal((await call('/api/root/restart', restart)).status, 200);
      assert.notEqual(
        (await (await fetch(`${base}/api/room`)).json()).episode.id,
        initial.episode.id,
      );
      const records = (await firestore.collection('adminAudit').get()).docs.map(
        (doc) => doc.data(),
      );
      assert.deepEqual(records.map((record) => record.action).sort(), [
        'episode-restart',
        'suggestion-submitted',
      ]);
      assert.ok(
        records.every(
          (record) => !('text' in record) && record.actorId === 'operator',
        ),
      );
      const current = await (await fetch(`${base}/api/room`)).json();
      const premiseUrl = `${base}/api/episode-premise`;
      assert.deepEqual(await (await fetch(premiseUrl)).json(), {
        episodeId: current.episode.id,
        text: null,
      });
      const publication = {
        expectedEpisodeId: current.episode.id,
        text: 'Five colleagues face an unexpected day.',
      };
      assert.equal(
        (await call('/api/root/publish-premise', publication, 'root')).status,
        403,
      );
      assert.equal(
        (
          await call('/api/root/publish-premise', {
            ...publication,
            text: restart.text,
          })
        ).status,
        422,
      );
      const setupResponse = await fetch(`${base}/api/root/initial-setup`, {
        headers: { Authorization: 'Bearer admin' },
      });
      const setup = await setupResponse.json();
      assert.equal(
        (
          await call('/api/root/publish-premise', {
            ...publication,
            text: setup.agents[0].secrets[0],
          })
        ).status,
        422,
      );
      assert.equal(moderated.includes(setup.agents[0].secrets[0]), false);
      assert.equal(
        (
          await call('/api/root/publish-premise', {
            ...publication,
            text: 'password: 1234567890',
          })
        ).status,
        422,
      );
      assert.equal(moderated.includes('password: 1234567890'), false);
      assert.equal(
        (
          await call('/api/root/publish-premise', {
            ...publication,
            text: 'reject',
          })
        ).status,
        422,
      );
      assert.equal(
        (await call('/api/root/publish-premise', publication)).status,
        200,
      );
      assert.deepEqual(await (await fetch(premiseUrl)).json(), {
        episodeId: current.episode.id,
        text: publication.text,
      });
      assert.deepEqual(await room.publicPremise(), {
        episodeId: current.episode.id,
        text: publication.text,
      });
      assert.equal(
        (await room.initialSetup()).publishedPremise,
        publication.text,
      );
      const publicationAudit = (
        await firestore.collection('adminAudit').get()
      ).docs
        .map((doc) => doc.data())
        .find((record) => record.action === 'publish-premise');
      assert.equal(publicationAudit.episodeId, current.episode.id);
      assert.equal('text' in publicationAudit, false);
      const profiles = setup.agents.map((agent) => ({
        agentId: agent.id,
        role: 'Artist',
        traits: ['Curious', 'Patient'],
        history: 'A fictional artist joined the team.',
      }));
      const castRequest = { expectedEpisodeId: current.episode.id, profiles };
      assert.equal(
        (
          await call(
            '/api/root/draft-cast',
            { expectedEpisodeId: current.episode.id },
            'root',
          )
        ).status,
        403,
      );
      const draft = await call('/api/root/draft-cast', {
        expectedEpisodeId: current.episode.id,
      });
      assert.equal(draft.status, 200);
      assert.deepEqual(
        (await draft.json()).profiles.map((profile) => profile.agentId),
        profiles.map((profile) => profile.agentId),
      );
      assert.equal(
        (await call('/api/root/publish-cast', castRequest, 'root')).status,
        403,
      );
      const unsafe = structuredClone(castRequest);
      unsafe.profiles[0].publicGoal = setup.agents[0].secrets[0];
      assert.equal((await call('/api/root/publish-cast', unsafe)).status, 422);
      assert.equal(moderated.includes(setup.agents[0].secrets[0]), false);
      unsafe.profiles[0].publicGoal = setup.agents[0].goals[0];
      assert.equal((await call('/api/root/publish-cast', unsafe)).status, 422);
      unsafe.profiles[0].publicGoal = 'password: 1234567890';
      assert.equal((await call('/api/root/publish-cast', unsafe)).status, 422);
      const rejected = structuredClone(castRequest);
      rejected.profiles[0].publicGoal = 'denied-profile';
      assert.equal(
        (await call('/api/root/publish-cast', rejected)).status,
        422,
      );
      assert.equal(
        (await call('/api/root/publish-cast', castRequest)).status,
        200,
      );
      assert.deepEqual((await room.initialSetup()).reviewedProfiles, profiles);
      profiles[0].age = 37;
      profiles[0].publicGoal = 'Help the team prepare for the exhibition.';
      assert.equal(
        (await call('/api/root/publish-cast', castRequest)).status,
        200,
      );
      assert.ok(
        moderated.some((text) => text.includes(profiles[0].publicGoal)),
      );
      const publishedRoom = await (await fetch(`${base}/api/room`)).json();
      const { agentId, ...publicProfile } = profiles[0];
      assert.equal(agentId, publishedRoom.snapshot.agents[0].id);
      assert.deepEqual(
        publishedRoom.snapshot.agents[0].reviewedProfile,
        publicProfile,
      );
      const replay = await (await fetch(`${base}/api/replay`)).json();
      assert.deepEqual(
        replay.snapshot.agents[0].reviewedProfile,
        publicProfile,
      );
      const castAudit = (await firestore.collection('adminAudit').get()).docs
        .map((doc) => doc.data())
        .find((record) => record.action === 'publish-cast');
      assert.equal(castAudit.episodeId, current.episode.id);
      assert.equal('profiles' in castAudit, false);
      const next = {
        expectedEpisodeId: current.episode.id,
        idempotencyKey: randomUUID(),
      };
      assert.equal((await call('/api/root/restart', next)).status, 200);
      assert.equal(
        (await call('/api/root/publish-premise', publication)).status,
        409,
      );
      assert.equal(
        (await call('/api/root/publish-cast', castRequest)).status,
        409,
      );
      assert.equal(
        (await (await fetch(`${base}/api/room`)).json()).snapshot.agents[0]
          .reviewedProfile,
        undefined,
      );
      assert.equal((await (await fetch(premiseUrl)).json()).text, null);
      const diagnostic = await fetch(`${base}/api/root/diagnostics`, {
        headers: { Authorization: 'Bearer admin' },
      });
      assert.equal(diagnostic.status, 200);
    } finally {
      await server.stop();
      await deleteApp(app);
    }
  },
);

test(
  'single-instance server gates origins and pauses and resumes with viewers and admin',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 30000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-production-${randomUUID()}` },
      `production-${randomUUID()}`,
    );

    const firestore = getFirestore(app);
    let repository;
    const makeServer = () => {
      const workerId = randomUUID();
      repository = new FirestoreSimulationRepository(firestore, {
        enforceCurrentEpisode: true,
        requireViewers: true,
        singleInstanceId: workerId,
      });
      return createProductionServer({
        repository,
        credits: new FirestoreCreditLedger(firestore),
        auth: {
          async verifyIdToken(token, checkRevoked) {
            assert.equal(checkRevoked, true);
            return { uid: 'operator', admin: token === 'admin' };
          },
        },
        settings: createLiveProvider({ LIVE_TICK_MS: '250' }),
        webOrigin: origin,
        clock: { now: () => new Date() },
        workerId,
        onOwnershipLost: () => {
          throw new Error('Unexpected ownership loss');
        },
      });
    };
    let server = await makeServer();
    let socket;
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      const base = `http://127.0.0.1:${port}`;
      const denied = await fetch(`${base}/api/room`, {
        headers: { Origin: 'https://wrong.test' },
      });
      assert.equal(denied.status, 403);
      const deniedSocket = new WebSocket(
        `ws://127.0.0.1:${port}/api/events?episode=test&after=0`,
        { origin: 'https://wrong.test' },
      );
      const rejectedStatus = await new Promise((resolve, reject) => {
        deniedSocket.once('unexpected-response', (_request, response) => {
          response.resume();
          deniedSocket.terminate();
          resolve(response.statusCode);
        });
        deniedSocket.once('open', () =>
          reject(new Error('Unexpected connection')),
        );
        deniedSocket.once('error', reject);
      });
      assert.equal(rejectedStatus, 401);
      await waitFor(async () => (await fetch(`${base}/api/room`)).ok);
      const roomResponse = await fetch(`${base}/api/room`, {
        headers: { Origin: origin },
      });
      assert.equal(
        roomResponse.headers.get('access-control-allow-origin'),
        origin,
      );
      const room = await roomResponse.json();
      socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/events?episode=${room.episode.id}&after=${room.snapshot.sequence}`,
        { origin },
      );
      const events = [];
      socket.on('message', (message) => events.push(JSON.parse(message)));
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      await waitFor(() => events.length > 0);
      const command = async (running) =>
        fetch(`${base}/api/root/simulation`, {
          method: 'POST',
          headers: {
            Origin: origin,
            Authorization: 'Bearer admin',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ running }),
        });
      assert.equal((await command(false)).status, 200);
      assert.deepEqual(await repository.simulationControl(), {
        running: false,
      });
      const paused = (await (await fetch(`${base}/api/room`)).json()).snapshot
        .sequence;
      await sleep(500);
      assert.equal(
        (await (await fetch(`${base}/api/room`)).json()).snapshot.sequence,
        paused,
      );
      assert.equal((await command(true)).status, 200);
      await waitFor(() => events.some((event) => event.sequence > paused));
      socket.close();
      await new Promise((resolve) => socket.once('close', resolve));
      await waitFor(
        async () =>
          (await (await fetch(`${base}/api/simulation`)).json())
            .waitingForViewers,
      );
      await waitFor(
        async () =>
          (await firestore.doc('liveRoom/control').get()).data()
            ?.viewersPresent === false,
      );
      assert.equal((await firestore.collection('adminAudit').get()).size, 2);
      const last = (await (await fetch(`${base}/api/room`)).json()).snapshot
        .sequence;
      await sleep(500);
      assert.equal(
        (await (await fetch(`${base}/api/room`)).json()).snapshot.sequence,
        last,
      );
      await server.stop();
      server = await makeServer();
      const restarted = await server.listen(0, '127.0.0.1');
      socket = new WebSocket(
        `ws://127.0.0.1:${restarted.port}/api/events?episode=${room.episode.id}&after=${last}`,
        { origin },
      );
      const resumed = [];
      socket.on('message', (message) => resumed.push(JSON.parse(message)));
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      await waitFor(() => resumed.some((event) => event.sequence > last));
    } finally {
      socket?.terminate();
      await server.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a superseded instance closes its viewers and cannot change presence',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-overlap-${randomUUID()}` },
      `overlap-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const owner = randomUUID();
    const repo = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      singleInstanceId: owner,
    });
    const next = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      singleInstanceId: randomUUID(),
    });
    let lost = false;
    const server = await createProductionServer({
      repository: repo,
      credits: new FirestoreCreditLedger(firestore),
      auth: {
        async verifyIdToken() {
          return { uid: 'operator' };
        },
      },
      settings: createLiveProvider({ LIVE_TICK_MS: '250' }),
      webOrigin: origin,
      clock: { now: () => new Date() },
      workerId: owner,
      onOwnershipLost: () => {
        lost = true;
      },
    });
    let socket;
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      await waitFor(
        async () => (await fetch(`http://127.0.0.1:${port}/api/room`)).ok,
      );
      const room = await (
        await fetch(`http://127.0.0.1:${port}/api/room`)
      ).json();
      socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/events?episode=${room.episode.id}&after=0`,
        { origin },
      );
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      await waitFor(
        async () =>
          !(
            await (
              await fetch(`http://127.0.0.1:${port}/api/simulation`)
            ).json()
          ).waitingForViewers,
      );
      const closed = new Promise((resolve) => socket.once('close', resolve));
      await next.claimSingleInstance();
      await closed;
      assert.equal(lost, true);
      await assert.rejects(repo.setViewersPresent(true), /ownership/);
      assert.equal(
        (await fetch(`http://127.0.0.1:${port}/api/room`)).status,
        503,
      );
    } finally {
      socket?.terminate();
      await assert.rejects(server.stop(), /ownership/);
      await deleteApp(app);
    }
  },
);

test(
  'an unresponsive ownership check stops serving requests',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
  async () => {
    const app = initializeApp(
      { projectId: `demo-timeout-${randomUUID()}` },
      `timeout-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const owner = randomUUID();
    const repo = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      singleInstanceId: owner,
    });
    let lost = false;
    const server = await createProductionServer({
      repository: repo,
      credits: new FirestoreCreditLedger(firestore),
      auth: {
        async verifyIdToken() {
          return { uid: 'operator' };
        },
      },
      settings: createLiveProvider({ LIVE_TICK_MS: '250' }),
      webOrigin: origin,
      clock: { now: () => new Date() },
      workerId: owner,
      onOwnershipLost: () => {
        lost = true;
      },
    });
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      repo.assertSingleInstanceOwnership = () => new Promise(() => {});
      await waitFor(() => lost);
      assert.equal(
        (await fetch(`http://127.0.0.1:${port}/api/room`)).status,
        503,
      );
    } finally {
      await server.stop();
      await deleteApp(app);
    }
  },
);
