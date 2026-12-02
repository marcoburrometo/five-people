import assert from 'node:assert/strict';
import test from 'node:test';

test(
  'two viewers receive the same ordered events and reconnect from a cursor',
  {
    skip: !process.env.LIVE_ROOM_E2E,
    timeout: 15_000,
  },
  async () => {
    const response = await fetch('http://127.0.0.1:3001/api/room');
    assert.equal(response.status, 200);
    const { snapshot } = await response.json();
    const receive = (after, count) =>
      new Promise((resolve, reject) => {
        const url = new URL('ws://127.0.0.1:3001/api/events');
        url.searchParams.set('episode', snapshot.episodeId);
        url.searchParams.set('after', String(after));
        const socket = new WebSocket(url);
        const events = [];
        socket.onerror = () => reject(new Error('WebSocket failed'));
        socket.onclose = () => {
          if (events.length < count)
            reject(new Error('WebSocket closed early'));
        };
        socket.onmessage = ({ data }) => {
          events.push(JSON.parse(data));
          if (events.length === count) {
            socket.close();
            resolve(events);
          }
        };
      });
    const [first, second] = await Promise.all([receive(0, 2), receive(0, 2)]);
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.map((event) => event.sequence),
      [1, 2],
    );
    const resumed = await receive(1, 1);
    assert.deepEqual(resumed, [first[1]]);
  },
);
