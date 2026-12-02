import assert from 'node:assert/strict';
import test from 'node:test';

const firstApi = new URL(
  process.env.LIVE_SPLIT_FIRST_URL || 'http://127.0.0.1:3001',
);
const secondApi = new URL(
  process.env.LIVE_SPLIT_SECOND_URL || 'http://127.0.0.1:3002',
);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail('Timed out waiting for shared room state');
}

async function get(api, path) {
  const response = await fetch(new URL(path, api));
  assert.equal(response.status, 200);
  return response.json();
}

async function connect(api, episode, cursor) {
  const url = new URL('/api/events', api);
  url.protocol = api.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('episode', episode);
  url.searchParams.set('after', String(cursor));
  const socket = new WebSocket(url);
  const events = [];
  socket.addEventListener('message', ({ data }) =>
    events.push(JSON.parse(data)),
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return { socket, events };
}

async function close(socket) {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = new Promise((resolve) =>
    socket.addEventListener('close', resolve, { once: true }),
  );
  socket.close();
  await closed;
}

test(
  'a separate worker follows viewers across gateways and pauses when all leave',
  { skip: !process.env.LIVE_SPLIT_E2E, timeout: 90000 },
  async () => {
    const initial = await get(firstApi, '/api/room');
    const first = await connect(
      firstApi,
      initial.episode.id,
      initial.snapshot.sequence,
    );
    let second;
    let resumed;
    try {
      await waitFor(
        async () => !(await get(firstApi, '/api/simulation')).waitingForViewers,
      );
      await waitFor(() => first.events.length > 0);
      const current = await get(secondApi, '/api/room');
      second = await connect(
        secondApi,
        current.episode.id,
        current.snapshot.sequence,
      );
      await waitFor(() => second.events.length > 0);
      await close(first.socket);
      const afterFirst = (await get(secondApi, '/api/room')).snapshot.sequence;
      await waitFor(() =>
        second.events.some((event) => event.sequence > afterFirst),
      );
      await close(second.socket);
      await waitFor(
        async () => (await get(firstApi, '/api/simulation')).waitingForViewers,
      );
      await sleep(1000);
      const paused = (await get(firstApi, '/api/room')).snapshot.sequence;
      await sleep(1000);
      assert.equal(
        (await get(firstApi, '/api/room')).snapshot.sequence,
        paused,
      );
      resumed = await connect(secondApi, initial.episode.id, paused);
      await waitFor(() =>
        resumed.events.some((event) => event.sequence > paused),
      );
      for (const [stream, cursor] of [
        [first.events, initial.snapshot.sequence],
        [second.events, current.snapshot.sequence],
        [resumed.events, paused],
      ]) {
        let last = cursor;
        for (const event of stream) {
          assert.ok(event.sequence > last);
          last = event.sequence;
        }
      }
    } finally {
      await close(first.socket);
      if (second) await close(second.socket);
      if (resumed) await close(resumed.socket);
    }
  },
);
