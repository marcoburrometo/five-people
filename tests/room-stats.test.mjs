import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  createRoomStatsApi,
  trackRoomViewer,
} from '../apps/api/src/room-stats.ts';
import {
  createStoryElapsedView,
  formatStoryElapsed,
} from '../apps/web/src/stats.ts';

test('story elapsed displays days and clamps future start times', () => {
  const start = '2035-05-01T00:00:00.000Z';
  assert.equal(
    formatStoryElapsed(start, Date.parse(start) + 61_000),
    '00:01:01',
  );
  assert.equal(
    formatStoryElapsed(start, Date.parse(start) + 90_061_000),
    '1d 01:01:01',
  );
  assert.equal(formatStoryElapsed(start, Date.parse(start) - 1), '00:00:00');
});

test('story elapsed tracks episode changes and clears unavailable episodes', () => {
  let now = Date.parse('2035-05-01T04:30:00.000Z');
  const element = { textContent: '' };
  const view = createStoryElapsedView(element, () => now);
  view.setStart('2035-05-01T00:00:00.000Z');
  assert.equal(element.textContent, '04:30:00');
  now += 1000;
  view.render();
  assert.equal(element.textContent, '04:30:01');
  view.setStart('2035-05-01T04:29:00.000Z');
  assert.equal(element.textContent, '00:01:01');
  view.clear();
  assert.equal(element.textContent, 'Unavailable');
});

test('statistics endpoint returns only validated aggregates and fails explicitly', async () => {
  let fails = false;
  const handler = createRoomStatsApi({
    workerStartedAt: '2035-05-01T00:00:00.000Z',
    viewerCount: () => 2,
    contributorCount: async () => {
      if (fails) throw new Error('test database unavailable');
      return 3;
    },
  });
  const dispatch = async (method) => {
    let status = 200;
    let body;
    const headers = {};
    await handler(
      { method },
      {
        status(code) {
          status = code;
          return this;
        },
        json(value) {
          body = value;
        },
        setHeader(name, value) {
          headers[name] = value;
        },
      },
    );
    return { status, body, headers };
  };
  const result = await dispatch('GET');
  assert.deepEqual(result, {
    status: 200,
    body: {
      workerStartedAt: '2035-05-01T00:00:00.000Z',
      viewers: 2,
      contributors: 3,
    },
    headers: { 'Cache-Control': 'no-store' },
  });
  assert.equal((await dispatch('POST')).status, 405);
  fails = true;
  assert.equal((await dispatch('GET')).status, 503);
});

test(
  'viewer heartbeat keeps responsive connections and removes abandoned ones',
  { timeout: 1000 },
  async () => {
    const viewers = new Set();
    class Socket extends EventEmitter {
      readyState = 1;
      pings = 0;
      ping() {
        this.pings += 1;
        if (this.pings === 1) this.emit('pong');
      }
      terminate() {
        this.emit('close');
      }
    }
    const socket = new Socket();
    trackRoomViewer(socket, viewers, 10);
    assert.equal(viewers.size, 1);
    await new Promise((resolve) => socket.once('close', resolve));
    assert.equal(socket.pings, 2);
    assert.equal(viewers.size, 0);
  },
);

test('only the first and last viewer change audience presence', () => {
  const viewers = new Set();
  const changes = [];
  class Socket extends EventEmitter {
    readyState = 1;
    ping() {}
  }
  const first = new Socket();
  const second = new Socket();
  trackRoomViewer(first, viewers, 60_000, (present) => changes.push(present));
  trackRoomViewer(second, viewers, 60_000, (present) => changes.push(present));
  first.emit('close');
  assert.deepEqual(changes, [true]);
  second.emit('close');
  second.emit('close');
  assert.deepEqual(changes, [true, false]);
});

test(
  'contributors include unique historical submissions and text restarts only',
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
      { projectId: `demo-stats-${Date.now()}` },
      `stats-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore);
    try {
      assert.equal(await repository.countSuggestionContributors(), 0);
      const request = {
        idempotencyKey: randomUUID(),
        text: 'A puppy arrives.',
      };
      await repository.enqueueRootIntervention('first', request);
      await repository.enqueueRootIntervention('first', request);
      await repository.enqueueRootIntervention('first', {
        idempotencyKey: randomUUID(),
        text: 'A visitor arrives.',
      });
      await repository.enqueueRootIntervention('second', {
        idempotencyKey: randomUUID(),
        text: 'A box appears.',
      });
      const restarts = firestore
        .collection('liveRoom')
        .doc('current')
        .collection('restarts');
      await restarts.doc(randomUUID()).set({ userId: 'second', text: 'Rain.' });
      await restarts.doc(randomUUID()).set({ userId: 'third', text: 'Snow.' });
      await restarts.doc(randomUUID()).set({ userId: 'fourth' });
      assert.equal(await repository.countSuggestionContributors(), 3);
    } finally {
      await deleteApp(app);
    }
  },
);

test(
  'viewer statistics follow valid WebSocket connections and disconnects',
  { skip: !process.env.LIVE_STATS_E2E, timeout: 15_000 },
  async () => {
    const api = new URL(process.env.LIVE_ROOM_E2E_URL);
    const room = await (await fetch(new URL('/api/room', api))).json();
    const stats = async () => {
      const response = await fetch(new URL('/api/stats', api));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const waitForCount = async (count) => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await stats();
        if (value.viewers === count) return value;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`viewer count did not reach ${count}`);
    };
    const baseline = (await stats()).viewers;
    const url = new URL('/api/events', api);
    url.protocol = 'ws:';
    url.searchParams.set('episode', room.episode.id);
    url.searchParams.set('after', String(room.snapshot.sequence));
    const socket = new WebSocket(url);
    try {
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      await waitForCount(baseline + 1);
    } finally {
      const closed = new Promise((resolve) => {
        socket.onclose = resolve;
      });
      socket.close();
      await closed;
    }
    await waitForCount(baseline);
  },
);
