import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

test(
  'audience and root controls pause and resume the live worker independently',
  { skip: !process.env.LIVE_CONTROL_E2E, timeout: 35000 },
  async () => {
    const api = new URL(process.env.LIVE_ROOM_E2E_URL);
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    assert.match(host ?? '', /^127\.0\.0\.1:\d+$/);
    assert.match(projectId ?? '', /^demo-[a-z0-9-]+$/);
    assert.equal(api.hostname, '127.0.0.1');
    const { initializeFirebaseAdminAuth } = await import(
      '../packages/database/src/index.ts'
    );
    const auth = initializeFirebaseAdminAuth(projectId);
    const account = {
      email: `control-${randomUUID()}@example.invalid`,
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
    const command = (token, running) =>
      fetch(new URL('/api/root/simulation', api), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ running }),
      });
    const room = async () => (await fetch(new URL('/api/room', api))).json();
    const status = async () =>
      (await fetch(new URL('/api/simulation', api))).json();
    const waitFor = async (check) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.fail('Timed out waiting for live room state');
    };
    const sockets = new Set();
    const connect = async (episodeId) => {
      const url = new URL('/api/events', api);
      url.protocol = 'ws:';
      url.searchParams.set('episode', episodeId);
      url.searchParams.set('after', '0');
      const socket = new WebSocket(url);
      sockets.add(socket);
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      return socket;
    };
    const close = async (socket) => {
      const closed = new Promise((resolve) => {
        socket.onclose = resolve;
      });
      socket.close();
      await closed;
      sockets.delete(socket);
    };
    try {
      const initial = await room();
      assert.deepEqual(await status(), {
        running: true,
        waitingForViewers: true,
      });
      const invalid = await connect('not-the-current-episode');
      await new Promise((resolve) => {
        invalid.onclose = resolve;
      });
      sockets.delete(invalid);
      assert.equal((await status()).waitingForViewers, true);
      const first = await connect(initial.episode.id);
      const second = await connect(initial.episode.id);
      await waitFor(async () => !(await status()).waitingForViewers);
      await close(first);
      assert.equal((await status()).waitingForViewers, false);
      assert.equal((await command(registered.idToken, false)).status, 403);
      await auth.setCustomUserClaims(registered.localId, { root: true });
      const root = await authenticate('signInWithPassword');
      assert.equal((await command(root.idToken, false)).status, 200);
      assert.deepEqual(
        await (await fetch(new URL('/api/simulation', api))).json(),
        { running: false, waitingForViewers: false },
      );
      const paused = await room();
      await new Promise((resolve) => setTimeout(resolve, 4500));
      const stillPaused = await room();
      assert.equal(stillPaused.episode.id, paused.episode.id);
      assert.equal(stillPaused.snapshot.sequence, paused.snapshot.sequence);
      await close(second);
      await waitFor(async () => (await status()).waitingForViewers);
      const reconnected = await connect(initial.episode.id);
      await waitFor(async () => !(await status()).waitingForViewers);
      assert.equal((await status()).running, false);
      assert.equal((await command(root.idToken, true)).status, 200);
      let resumed;
      await waitFor(async () => {
        resumed = await room();
        return resumed.snapshot.sequence > paused.snapshot.sequence;
      });
      assert.equal(resumed.episode.id, paused.episode.id);
      assert.ok(resumed.snapshot.sequence > paused.snapshot.sequence);
      await close(reconnected);
      await waitFor(async () => (await status()).waitingForViewers);
      const noViewers = await room();
      await new Promise((resolve) => setTimeout(resolve, 4500));
      assert.equal(
        (await room()).snapshot.sequence,
        noViewers.snapshot.sequence,
      );
      const returned = await connect(initial.episode.id);
      await waitFor(async () => !(await status()).waitingForViewers);
      await waitFor(
        async () =>
          (await room()).snapshot.sequence > noViewers.snapshot.sequence,
      );
      await close(returned);
    } finally {
      for (const socket of sockets) socket.close();
      await auth.deleteUser(registered.localId);
    }
  },
);
