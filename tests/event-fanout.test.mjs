import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { EventFanout } from '../apps/api/src/event-fanout.ts';

class Socket extends EventEmitter {
  readyState = 1;
  messages = [];
  closed;

  send(value) {
    this.messages.push(JSON.parse(value).sequence);
  }

  close(code, reason) {
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close');
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('one paginated event reader serves clients at different cursors', async () => {
  const reads = [];
  const fanout = new EventFanout(
    {
      async currentEpisode() {
        return { id: 'episode' };
      },
      async events(_episode, after, limit) {
        reads.push(after);
        return [1, 2, 3]
          .filter((sequence) => sequence > after)
          .slice(0, limit)
          .map((sequence) => ({ sequence }));
      },
    },
    60_000,
    2,
  );
  const first = new Socket();
  const second = new Socket();
  try {
    fanout.add(first, 'episode', 0);
    fanout.add(second, 'episode', 1);
    await flush();
    assert.deepEqual(first.messages, [1, 2, 3]);
    assert.deepEqual(second.messages, [2, 3]);
    assert.deepEqual(reads, [0, 2]);
  } finally {
    fanout.stop();
  }
});

test('a late subscriber catches up without receiving out-of-order events', async () => {
  let release;
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const reader = {
    async currentEpisode() {
      return { id: 'episode' };
    },
    async events(_episode, after) {
      if (!release) {
        started();
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return [1, 2, 3]
        .filter((sequence) => sequence > after)
        .map((sequence) => ({ sequence }));
    },
  };
  const fanout = new EventFanout(reader, 60_000);
  const first = new Socket();
  const late = new Socket();
  try {
    fanout.add(first, 'episode', 1);
    await waiting;
    fanout.add(late, 'episode', 0);
    release();
    await flush();
    assert.deepEqual(first.messages, [2, 3]);
    assert.deepEqual(late.messages, []);
    await fanout.poll();
    assert.deepEqual(late.messages, [1, 2, 3]);
    assert.deepEqual(first.messages, [2, 3]);
  } finally {
    fanout.stop();
  }
});

test('clients are closed when the episode changes', async () => {
  const socket = new Socket();
  const fanout = new EventFanout(
    {
      async currentEpisode() {
        return { id: 'next-episode' };
      },
      async events() {
        throw new Error('Unexpected read');
      },
    },
    60_000,
  );
  try {
    fanout.add(socket, 'episode', 0);
    await flush();
    assert.equal(socket.closed.code, 4001);
  } finally {
    fanout.stop();
  }
});

test('a gap closes the stream instead of delivering noncontiguous events', async () => {
  const socket = new Socket();
  const fanout = new EventFanout(
    {
      async currentEpisode() {
        return { id: 'episode' };
      },
      async events() {
        return [{ sequence: 2 }];
      },
    },
    60_000,
  );
  try {
    fanout.add(socket, 'episode', 0);
    await flush();
    assert.deepEqual(socket.messages, []);
    assert.equal(socket.closed.code, 1011);
  } finally {
    fanout.stop();
  }
});
