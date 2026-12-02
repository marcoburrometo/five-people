import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

test(
  'root can pause and resume the live API without resetting the episode',
  { skip: !process.env.LIVE_CONTROL_E2E, timeout: 20000 },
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
    try {
      assert.equal((await command(registered.idToken, false)).status, 403);
      await auth.setCustomUserClaims(registered.localId, { root: true });
      const root = await authenticate('signInWithPassword');
      assert.equal((await command(root.idToken, false)).status, 200);
      assert.deepEqual(
        await (await fetch(new URL('/api/simulation', api))).json(),
        { running: false },
      );
      const paused = await room();
      await new Promise((resolve) => setTimeout(resolve, 4500));
      const stillPaused = await room();
      assert.equal(stillPaused.episode.id, paused.episode.id);
      assert.equal(stillPaused.snapshot.sequence, paused.snapshot.sequence);
      assert.equal((await command(root.idToken, true)).status, 200);
      let resumed;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        resumed = await room();
        if (resumed.snapshot.sequence > paused.snapshot.sequence) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(resumed.episode.id, paused.episode.id);
      assert.ok(resumed.snapshot.sequence > paused.snapshot.sequence);
    } finally {
      await auth.deleteUser(registered.localId);
    }
  },
);
