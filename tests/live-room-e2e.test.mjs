import assert from 'node:assert/strict';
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
