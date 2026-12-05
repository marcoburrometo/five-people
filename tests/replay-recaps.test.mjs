import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRecapDigest,
  createTemplateRecapProvider,
  EpisodeNotFinishedError,
  EpisodeRecaps,
} from '../apps/api/src/recaps.ts';
import { createReplayCatalogApi } from '../apps/api/src/replay-catalog-api.ts';
import { ReplayNotFoundError } from '../apps/api/src/room.ts';
import {
  describeReplay,
  replayHref,
  requestedEpisode,
} from '../apps/web/src/replay-catalog.ts';

const episode = {
  id: 'episode-2035-05-01',
  scenarioId: 'the-open-office',
  scenario: 'The Office',
  startsAt: '2035-05-01T00:00:00.000Z',
  endsAt: '2035-05-02T00:00:00.000Z',
};
const names = new Map([
  ['ada', 'Ada'],
  ['ben', 'Ben'],
]);

function speak(sequence, agentId, text) {
  return {
    version: 1,
    episodeId: episode.id,
    eventId: `event-${sequence}`,
    sequence,
    occurredAt: '2035-05-01T01:00:00.000Z',
    type: 'action.applied',
    payload: { agentId, action: { type: 'SPEAK', text } },
  };
}

function fakeRoom(events, finished = true) {
  return {
    async isFinishedEpisode() {
      return finished;
    },
    async replay() {
      return {
        episode,
        snapshot: {
          agents: [...names].map(([id, name]) => ({ id, name })),
        },
        throughSequence: events.length,
      };
    },
    async events(_id, after, limit = 1000) {
      return events.filter((event) => event.sequence > after).slice(0, limit);
    },
  };
}

function fakeStore() {
  const saved = new Map();
  const liveSaved = new Map();
  return {
    saved,
    liveSaved,
    async loadEpisodeRecap(id) {
      return saved.get(id);
    },
    async saveEpisodeRecap(recap) {
      if (!saved.has(recap.episodeId)) saved.set(recap.episodeId, recap);
      return saved.get(recap.episodeId);
    },
    async loadLiveEpisodeRecap(id, boundary) {
      return liveSaved.get(`${id}:${boundary}`);
    },
    async saveLiveEpisodeRecap(recap) {
      const key = `${recap.episodeId}:${recap.throughSequence}`;
      if (!liveSaved.has(key)) liveSaved.set(key, recap);
      return liveSaved.get(key);
    },
  };
}

const clock = { now: () => new Date('2035-05-03T00:00:00.000Z') };

test('recap digest names speakers, samples dialogue and drops credentials', () => {
  const events = Array.from({ length: 100 }, (_, index) =>
    speak(index + 1, index % 2 ? 'ben' : 'ada', `Line ${index}`),
  );
  events.push(speak(101, 'ada', 'my password: hunter2hunter2'));
  const digest = buildRecapDigest(events, names);
  assert.equal(digest.dialogue.length, 60);
  assert.equal(digest.counts.dialogue, 100);
  assert.equal(digest.dialogue[0].speaker, 'Ada');
  assert.ok(!digest.dialogue.some((line) => line.text.includes('hunter2')));
});

test('recaps are generated once, stored and served from storage', async () => {
  const store = fakeStore();
  let calls = 0;
  const base = createTemplateRecapProvider();
  const recaps = new EpisodeRecaps(
    fakeRoom([speak(1, 'ada', 'Hello'), speak(2, 'ben', 'Hi')]),
    store,
    async (input) => {
      calls += 1;
      return base(input);
    },
    clock,
  );
  const [first, second] = await Promise.all([
    recaps.recap(episode.id),
    recaps.recap(episode.id),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.throughSequence, 2);
  assert.equal(first.generatedAt, '2035-05-03T00:00:00.000Z');
  assert.equal(await recaps.recap(episode.id), first);
  assert.equal(calls, 1);
});

test('live recaps are generated at 50-event boundaries and cached', async () => {
  const events = Array.from({ length: 100 }, (_, index) =>
    speak(index + 1, index % 2 ? 'ben' : 'ada', `Line ${index + 1}`),
  );
  const store = fakeStore();
  let calls = 0;
  const base = createTemplateRecapProvider();
  const recaps = new EpisodeRecaps(
    fakeRoom(events, false),
    store,
    async (input) => {
      calls += 1;
      return base(input);
    },
    clock,
  );
  const [first, second] = await Promise.all([
    recaps.liveRecap(episode.id, 50),
    recaps.liveRecap(episode.id, 50),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.throughSequence, 50);
  assert.equal(calls, 1);
  assert.equal(await recaps.liveRecap(episode.id, 50), first);
  assert.equal(calls, 1);
  assert.equal(await recaps.liveRecap(episode.id, 51), undefined);
});

test('recaps are refused for unfinished episodes and rejected when unsafe', async () => {
  const draft = { summary: 'ok', highlights: ['ok'] };
  await assert.rejects(
    new EpisodeRecaps(
      fakeRoom([], false),
      fakeStore(),
      async () => draft,
      clock,
    ).recap(episode.id),
    EpisodeNotFinishedError,
  );
  const store = fakeStore();
  const unsafe = new EpisodeRecaps(
    fakeRoom([speak(1, 'ada', 'Hello')]),
    store,
    async () => ({ ...draft, summary: 'token: abcdefghijklmnop' }),
    clock,
  );
  assert.equal(await unsafe.recap(episode.id), undefined);
  assert.equal(store.saved.size, 0);
});

test('replay catalog API serves the catalog, replays, event pages and recaps', async () => {
  const calls = [];
  const api = createReplayCatalogApi({
    room: {
      async replayCatalog() {
        return { replays: [{ episode, eventCount: 2, current: false }] };
      },
      async replay(id) {
        calls.push(id);
        throw new ReplayNotFoundError();
      },
      async publicPremise(id) {
        return { episodeId: id, text: 'A quiet start.' };
      },
      async events(id, after, limit) {
        calls.push([id, after, limit]);
        return [speak(1, 'ada', 'Hello')];
      },
    },
    recaps: {
      async recap(id) {
        if (id === 'live') throw new EpisodeNotFinishedError();
        return undefined;
      },
      async liveRecap(id, through) {
        if (id === 'live') return undefined;
        assert.equal(through, 50);
        return undefined;
      },
    },
  });
  const call = async (url, method = 'GET') => {
    const result = { headers: {} };
    await api(
      { method, url },
      {
        setHeader: (name, value) => {
          result.headers[name] = value;
        },
        status(code) {
          result.status = code;
          return this;
        },
        json(body) {
          result.body = body;
        },
      },
    );
    return result;
  };
  const catalog = await call('/');
  assert.equal(catalog.headers['Cache-Control'], 'no-store');
  assert.equal(catalog.body.replays[0].episode.id, episode.id);
  assert.equal((await call('/', 'POST')).status, 405);
  assert.equal((await call('/missing')).status, 404);
  assert.equal((await call('/episode-1/premise')).body.text, 'A quiet start.');
  assert.equal((await call('/live/recap')).status, 404);
  assert.equal((await call('/episode-1/recap')).status, 503);
  assert.equal((await call('/episode-1/recap?through=50')).status, 503);
  assert.equal((await call('/episode-1/other')).status, 404);
  assert.equal((await call('/episode-1/events?after=x')).status, 400);
  const page = await call('/episode-1/events?after=3');
  assert.equal(page.body.events.length, 1);
  assert.deepEqual(calls.at(-1), ['episode-1', 3, 1000]);
});

test('replay catalog links are safe and describe finished episodes', () => {
  assert.equal(
    replayHref('episode-2035-05-01-r-abc'),
    '/replay/?episode=episode-2035-05-01-r-abc',
  );
  assert.equal(replayHref('a b&c'), '/replay/?episode=a%20b%26c');
  assert.equal(requestedEpisode('?episode=abc'), 'abc');
  assert.equal(requestedEpisode(''), undefined);
  assert.equal(requestedEpisode(`?episode=${'x'.repeat(129)}`), undefined);
  assert.equal(
    describeReplay({ episode, eventCount: 1, current: false }),
    '2035-05-01 · 1 event',
  );
});
