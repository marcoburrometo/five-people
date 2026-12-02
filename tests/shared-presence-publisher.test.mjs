import assert from 'node:assert/strict';
import test from 'node:test';
import { SharedPresencePublisher } from '../apps/api/src/shared-presence.ts';

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('presence updates are serialized when the audience leaves during a heartbeat', async () => {
  let release;
  const first = new Promise((resolve) => {
    release = resolve;
  });
  const socket = { terminate() {} };
  const viewers = new Set([socket]);
  const writes = [];
  const publisher = new SharedPresencePublisher(
    viewers,
    async (present) => {
      writes.push(present);
      if (writes.length === 1) await first;
    },
    60_000,
  );
  try {
    publisher.request();
    viewers.clear();
    publisher.request();
    release();
    await flush();
    assert.deepEqual(writes, [true, false]);
  } finally {
    await publisher.stop();
  }
});

test('a failed heartbeat terminates connected viewers', async () => {
  let terminated = false;
  const socket = {
    terminate() {
      terminated = true;
    },
  };
  const publisher = new SharedPresencePublisher(
    new Set([socket]),
    async (present) => {
      if (present) throw new Error('test failure');
    },
    60_000,
  );
  try {
    publisher.request();
    await flush();
    assert.equal(terminated, true);
  } finally {
    await publisher.stop();
  }
});
