import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createProductionServer } from '../apps/api/src/production-server.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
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
