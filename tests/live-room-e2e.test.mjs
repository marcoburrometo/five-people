import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const api = new URL(process.env.LIVE_ROOM_E2E_URL || 'http://127.0.0.1:3001');
const receive = (episodeId, after, count) =>
  new Promise((resolve, reject) => {
    const url = new URL('/api/events', api);
    url.protocol = api.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('episode', episodeId);
    url.searchParams.set('after', String(after));
    const socket = new WebSocket(url);
    const events = [];
    socket.onerror = () => reject(new Error('WebSocket failed'));
    socket.onclose = () => {
      if (events.length < count) reject(new Error('WebSocket closed early'));
    };
    socket.onmessage = ({ data }) => {
      events.push(JSON.parse(data));
      if (events.length === count) {
        socket.close();
        resolve(events);
      }
    };
  });

test(
  'two viewers receive the same ordered events and reconnect from a cursor',
  {
    skip: !process.env.LIVE_ROOM_E2E,
    timeout: 15_000,
  },
  async () => {
    const response = await fetch(new URL('/api/room', api));
    assert.equal(response.status, 200);
    const { snapshot } = await response.json();
    const [first, second] = await Promise.all([
      receive(snapshot.episodeId, 0, 2),
      receive(snapshot.episodeId, 0, 2),
    ]);
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.map((event) => event.sequence),
      [1, 2],
    );
    const resumed = await receive(snapshot.episodeId, 1, 1);
    assert.deepEqual(resumed, [first[1]]);
  },
);

test(
  'a late viewer receives the complete history through the snapshot cursor',
  { skip: !process.env.LIVE_ROOM_E2E, timeout: 15_000 },
  async () => {
    const { snapshot } = await (await fetch(new URL('/api/room', api))).json();
    assert.ok(snapshot.sequence > 0);
    const events = await receive(snapshot.episodeId, 0, snapshot.sequence);
    assert.deepEqual(
      events.map((event) => event.sequence),
      Array.from({ length: snapshot.sequence }, (_, index) => index + 1),
    );
    assert.equal(JSON.stringify(events).includes('"private"'), false);
  },
);

test(
  'replay returns a public beginning and its recorded contiguous history',
  { skip: !process.env.LIVE_ROOM_E2E, timeout: 15_000 },
  async () => {
    const response = await fetch(new URL('/api/replay', api));
    assert.equal(response.status, 200);
    const replay = await response.json();
    assert.equal(replay.snapshot.sequence, 0);
    assert.equal(replay.snapshot.episodeId, replay.episode.id);
    const events = replay.throughSequence
      ? await receive(replay.episode.id, 0, replay.throughSequence)
      : [];
    assert.deepEqual(
      events.map((event) => event.sequence),
      Array.from({ length: replay.throughSequence }, (_, index) => index + 1),
    );
    assert.doesNotMatch(
      JSON.stringify({ replay, events }),
      /"privateAgents"|"memories"|"secret"|"prompt"/,
    );
  },
);

test(
  'fake live worker staggers five characters across a 20-second cycle',
  { skip: !process.env.LIVE_SCHEDULER_E2E, timeout: 35_000 },
  async () => {
    const { snapshot } = await (await fetch(new URL('/api/room', api))).json();
    const events = await receive(snapshot.episodeId, snapshot.sequence, 6);
    assert.ok(events.every((event) => event.type === 'action.applied'));
    const agents = events.map((event) => event.payload.agentId);
    assert.equal(new Set(agents.slice(0, 5)).size, 5);
    assert.equal(agents[5], agents[0]);
    const elapsed =
      Date.parse(events[5].occurredAt) - Date.parse(events[0].occurredAt);
    assert.ok(
      elapsed >= 18_000 && elapsed <= 22_000,
      `cycle took ${elapsed}ms`,
    );
  },
);

test(
  'a verified root can submit JSON while a spectator cannot',
  { skip: !process.env.LIVE_ROOT_E2E, timeout: 60_000 },
  async () => {
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    assert.match(host ?? '', /^127\.0\.0\.1:\d+$/);
    assert.match(projectId ?? '', /^demo-[a-z0-9-]+$/);
    assert.equal(api.protocol, 'http:');
    assert.equal(api.hostname, '127.0.0.1');
    const { initializeFirebaseAdminAuth } = await import(
      '../packages/database/src/index.ts'
    );
    const auth = initializeFirebaseAdminAuth(projectId);
    const account = {
      email: `root-e2e-${randomUUID()}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const authenticate = async (method) => {
      const response = await fetch(
        `http://${host}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=demo-api-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(account),
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const registered = await authenticate('signUp');
    const body = {
      idempotencyKey: randomUUID(),
      text: 'The office phone rings.',
    };
    const submit = (token) =>
      fetch(new URL('/api/root/interventions', api), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    try {
      assert.equal((await submit(registered.idToken)).status, 403);
      await auth.setCustomUserClaims(registered.localId, { root: true });
      const root = await authenticate('signInWithPassword');
      const first = await submit(root.idToken);
      assert.equal(first.status, 200);
      assert.equal((await first.json()).duplicate, false);
      const retry = await submit(root.idToken);
      assert.equal(retry.status, 200);
      assert.equal((await retry.json()).duplicate, true);
      const { episode } = await (await fetch(new URL('/api/room', api))).json();
      const eventUrl = new URL('/api/events', api);
      eventUrl.protocol = 'ws:';
      eventUrl.searchParams.set('episode', episode.id);
      eventUrl.searchParams.set('after', '0');
      const published = await new Promise((resolve, reject) => {
        const eventSocket = new WebSocket(eventUrl);
        const timer = setTimeout(() => {
          eventSocket.close();
          reject(new Error('Suggestion was not published'));
        }, 45_000);
        eventSocket.onerror = () => {
          clearTimeout(timer);
          reject(new Error('WebSocket failed'));
        };
        eventSocket.onmessage = ({ data }) => {
          const event = JSON.parse(data);
          if (
            event.type === 'root.intervention' &&
            event.payload.text === body.text
          ) {
            clearTimeout(timer);
            eventSocket.close();
            resolve(event);
          }
        };
      });
      assert.doesNotMatch(
        JSON.stringify(published),
        /idempotencyKey|userId|private|memories/,
      );
      const secondBody = {
        idempotencyKey: randomUUID(),
        text: 'A fictional package arrives.',
      };
      const secondSuggestion = await fetch(
        new URL('/api/root/interventions', api),
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${root.idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(secondBody),
        },
      );
      assert.equal(secondSuggestion.status, 200);
      const publicQueue = await fetch(new URL('/api/suggestions/queue', api));
      assert.equal(publicQueue.status, 200);
      assert.equal(publicQueue.headers.get('cache-control'), 'no-store');
      const queue = await publicQueue.json();
      assert.ok(queue.entries.some((entry) => entry.text === secondBody.text));
      assert.doesNotMatch(JSON.stringify(queue), /idempotencyKey|userId/);

      const previous = await (await fetch(new URL('/api/room', api))).json();
      const streamUrl = new URL('/api/events', api);
      streamUrl.protocol = 'ws:';
      streamUrl.searchParams.set('episode', previous.episode.id);
      streamUrl.searchParams.set('after', String(previous.snapshot.sequence));
      const socket = new WebSocket(streamUrl);
      const closed = new Promise((resolve) => {
        socket.onclose = resolve;
      });
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      const restartBody = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: previous.episode.id,
        text: process.env.LIVE_DIRECTOR_E2E
          ? 'A fictional fire starts.'
          : 'A new fictional starting suggestion.',
      };
      const restart = (token) =>
        fetch(new URL('/api/root/restart', api), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(restartBody),
        });
      assert.equal((await restart(registered.idToken)).status, 403);
      const restarted = await restart(root.idToken);
      assert.equal(restarted.status, 200);
      const result = await restarted.json();
      assert.equal(result.duplicate, false);
      assert.equal((await closed).code, 4001);
      const current = await (await fetch(new URL('/api/room', api))).json();
      assert.equal(current.episode.id, result.episodeId);
      assert.notEqual(current.episode.id, previous.episode.id);
      const afterRestart = await (
        await fetch(new URL('/api/suggestions/queue', api))
      ).json();
      assert.ok(
        afterRestart.entries.some((entry) => entry.text === secondBody.text),
      );
      assert.doesNotMatch(
        JSON.stringify(current),
        /fictional fire starts|new fictional starting suggestion/i,
      );
      const publicEvents = await receive(current.episode.id, 0, 1);
      assert.doesNotMatch(
        JSON.stringify(publicEvents),
        /fictional fire starts|new fictional starting suggestion/i,
      );
      if (process.env.LIVE_DIRECTOR_E2E) {
        const viewerUrl = new URL('/api/events', api);
        viewerUrl.protocol = 'ws:';
        viewerUrl.searchParams.set('episode', current.episode.id);
        viewerUrl.searchParams.set('after', String(current.snapshot.sequence));
        const viewer = new WebSocket(viewerUrl);
        try {
          await new Promise((resolve, reject) => {
            viewer.onopen = resolve;
            viewer.onerror = reject;
          });
          let firstScene;
          for (let attempt = 0; attempt < 60; attempt += 1) {
            firstScene = await (await fetch(new URL('/api/room', api))).json();
            if (firstScene.snapshot.environment?.fire) break;
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
          assert.ok(firstScene.snapshot.environment?.fire);
          assert.equal(firstScene.snapshot.environment.smoke, true);
          const secondScene = await (
            await fetch(new URL('/api/room', api))
          ).json();
          assert.deepEqual(
            secondScene.snapshot.environment,
            firstScene.snapshot.environment,
          );
          const sceneEvents = await receive(
            current.episode.id,
            0,
            firstScene.snapshot.sequence,
          );
          assert.ok(
            sceneEvents.some((event) => event.type === 'world.context_changed'),
          );
          assert.doesNotMatch(
            JSON.stringify(sceneEvents),
            /fictional fire starts/i,
          );
        } finally {
          viewer.close();
        }
      }
      const repeated = await restart(root.idToken);
      assert.equal(repeated.status, 200);
      assert.equal((await repeated.json()).duplicate, true);
    } finally {
      await auth.deleteUser(registered.localId);
    }
  },
);
