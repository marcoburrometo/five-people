import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import {
  createDirector,
  createFakeDirector,
} from '../apps/api/src/director.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  assertLocalRootEnvironment,
  createRootApi as createRootApiWithModeration,
  localEmulatorHost,
} from '../apps/api/src/root-api.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import {
  createFakeSuggestionAssessor,
  createSuggestionAssessor,
} from '../apps/api/src/suggestion-assessment.ts';
import {
  buildAgentContext,
  DailyBudget,
} from '../packages/agent-engine/src/index.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import {
  PublicSuggestionQueueSchema,
  RootDiagnosticsSchema,
  toPublicSnapshot,
} from '../packages/contracts/src/index.ts';
import {
  EpisodeRestartConflictError,
  InterventionQueueError,
} from '../packages/database/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import {
  applyRootIntervention,
  reduceWorld,
  replayWorldEvents,
} from '../packages/world-engine/src/index.ts';

const settings = {
  projectId: 'demo-five-people-live',
  authHost: '127.0.0.1:9199',
  firestoreHost: '127.0.0.1:8180',
  bindHost: '127.0.0.1',
  nodeEnv: 'test',
};
const request = {
  idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  text: 'A new colleague arrives.',
};
const createRootApi = (auth, queue, environment, diagnostics, restart) =>
  createRootApiWithModeration(
    auth,
    queue,
    environment,
    diagnostics,
    restart,
    async () => true,
  );

test('director rejects unsupported, hypothetical and invalid model output without fabricating events', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const fake = createFakeDirector();
  assert.equal(
    (
      await fake(
        { sequence: 1, source: 'root', text: 'Imagine a fire.' },
        snapshot,
      )
    ).outcome,
    'none',
  );
  assert.equal(
    (
      await fake(
        { sequence: 2, source: 'root', text: 'A dragon lands.' },
        snapshot,
      )
    ).outcome,
    'unsupported',
  );
  const fire = await fake(
    { sequence: 3, source: 'root', text: 'A fire starts.' },
    snapshot,
  );
  assert.equal(fire.change.type, 'fire');
  assert.ok(
    [...snapshot.agents, ...snapshot.objects].every(
      ({ position }) =>
        position.x !== fire.change.position.x ||
        position.y !== fire.change.position.y,
    ),
  );
  const elongatedFire = await fake(
    { sequence: 4, source: 'root', text: 'fireeeee!' },
    snapshot,
  );
  assert.equal(elongatedFire.outcome, 'change');
  assert.equal(elongatedFire.change.type, 'fire');
  assert.deepEqual(
    await fake({ sequence: 5, source: 'root', text: 'no fireeeee' }, snapshot),
    {
      outcome: 'change',
      change: { type: 'fire', position: null, smoke: false },
    },
  );
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0,
    outputCostPerToken: 0,
    maxInputTokens: 10000,
    maxOutputTokens: 100,
  });
  const director = createDirector({
    budget,
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request() {
      return {
        output: {
          outcome: 'change',
          change: { type: 'run-code', code: 'bad' },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  assert.deepEqual(
    await director({ sequence: 1, source: 'root', text: 'Test' }, snapshot),
    { outcome: 'error', reason: 'invalid-output' },
  );
});

test('fake director routes consensual adult intimacy suggestions to social response', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-social-test', '2035-05-01T00:00:00.000Z'),
  );
  assert.deepEqual(
    await fake(
      { sequence: 1, source: 'root', text: 'Everybody starts making love.' },
      snapshot,
    ),
    { outcome: 'social' },
  );
  assert.deepEqual(
    await fake(
      { sequence: 2, source: 'root', text: 'Inez is undressing.' },
      snapshot,
    ),
    { outcome: 'social' },
  );
});

test('a phone call is a social suggestion, not a new phone object', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('call-test', '2035-05-01T00:00:00.000Z'),
  );
  const text = 'Mara gets a phone call from her son: he won $100000.';
  assert.deepEqual(
    await createFakeDirector()({ sequence: 1, source: 'root', text }, snapshot),
    { outcome: 'social' },
  );
});

test('fake director adds and removes recognizable scene entities from suggestions', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  for (const [text, kind] of [
    ['Un cucciolo entra nella stanza', 'dog'],
    ['A kitten arrives', 'cat'],
    ['A visitor enters', 'person'],
    ['Un uccello entra nella stanza', 'bird'],
    ['A rabbit arrives', 'rabbit'],
    ['A child enters', 'child'],
    ['Un lavoratore entra', 'worker'],
    ['A bicycle appears', 'bicycle'],
    ['Un cactus arriva', 'cactus'],
    ['Una pianta alta arriva', 'tall-plant'],
    ['A shelf appears', 'shelf'],
    ['A rug appears', 'rug'],
    ['Aggiungi un divano', 'sofa'],
    ['A treadmill appears', 'treadmill'],
    ['A coffee machine appears', 'coffee-machine'],
    ['Un pianoforte arriva', 'piano'],
    ['A fire extinguisher appears', 'extinguisher'],
    ['Aggiungi una scatola', 'box'],
  ]) {
    const result = await fake({ sequence: 1, source: 'root', text }, snapshot);
    assert.equal(result.outcome, 'change');
    assert.equal(result.change.object.kind, kind);
    assert.ok(
      [...snapshot.agents, ...snapshot.objects].every(
        ({ position }) =>
          position.x !== result.change.object.position.x ||
          position.y !== result.change.object.position.y,
      ),
    );
  }
  const withDog = {
    ...snapshot,
    objects: [
      ...snapshot.objects,
      { id: 'puppy', kind: 'dog', position: { x: 8, y: 5 } },
    ],
  };
  assert.deepEqual(
    await fake(
      { sequence: 2, source: 'root', text: 'Il cucciolo esce' },
      withDog,
    ),
    {
      outcome: 'change',
      change: { type: 'remove-object', objectId: 'puppy' },
    },
  );
  assert.deepEqual(
    await fake({ sequence: 3, source: 'speech', text: 'A puppy!' }, snapshot),
    { outcome: 'none' },
  );
  const spontaneousBird = await fake(
    { sequence: 4, source: 'speech', text: 'A bird appears at the window.' },
    snapshot,
  );
  assert.equal(spontaneousBird.outcome, 'change');
  assert.equal(spontaneousBird.change.object.kind, 'bird');
});

test('only root scene requests restore lighting; spoken claims are not world effects', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  assert.deepEqual(
    await fake(
      { sequence: 1, source: 'root', text: 'The power is restored' },
      snapshot,
    ),
    {
      outcome: 'change',
      change: { type: 'lighting', lighting: 'normal' },
    },
  );
  for (const text of [
    'Mara fixed the outage',
    'If power is restored we can work',
    'The fire is extinguished',
  ]) {
    assert.deepEqual(
      await fake({ sequence: 2, source: 'speech', text }, snapshot),
      { outcome: 'none' },
    );
  }
});

test('offline live agents repair an outage through a real visible power-switch interaction', async () => {
  const world = createOfficeWorld('repair', '2035-05-01T00:00:00.000Z');
  world.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
  const decision = await settings.provider.decide(
    buildAgentContext(world, 'noah-patel'),
    {
      signal: new AbortController().signal,
      maxOutputTokens: 200,
    },
  );
  assert.deepEqual(decision.output.action, {
    type: 'USE_OBJECT',
    objectId: 'office-power',
  });
  const result = reduceWorld(
    world,
    { agentId: 'noah-patel', action: decision.output.action },
    new Date(world.updatedAt),
  );
  assert.equal(result.ok, true);
  assert.equal(result.state.environment.lighting, 'normal');
  assert.equal(result.event.payload.environment.lighting, 'normal');
});

test('fake director returns every supported consequence for compound suggestions', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const result = await fake(
    {
      sequence: 1,
      source: 'root',
      text: 'power outage and Mara loses her mind and a dog appears',
    },
    snapshot,
  );
  assert.equal(result.outcome, 'change-and-social');
  assert.equal(result.changes.length, 2);
  assert.ok(
    result.changes.some(
      (change) => change.type === 'lighting' && change.lighting === 'outage',
    ),
  );
  assert.ok(
    result.changes.some(
      (change) => change.type === 'add-object' && change.object.kind === 'dog',
    ),
  );
});

test('compound planning reserves distinct object positions, retains one-change social work and never truncates', async () => {
  const director = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plans', '2035-05-01T00:00:00.000Z'),
  );
  const mixed = await director(
    { sequence: 1, source: 'root', text: 'power outage and Inez panics' },
    snapshot,
  );
  assert.equal(mixed.outcome, 'change-and-social');
  assert.equal(mixed.changes.length, 1);
  const objects = await director(
    {
      sequence: 2,
      source: 'root',
      text: 'a dog appears and a cat appears and a rabbit appears',
    },
    snapshot,
  );
  assert.equal(objects.outcome, 'change-multiple');
  assert.equal(
    new Set(objects.changes.map((change) => change.object.id)).size,
    3,
  );
  assert.equal(
    new Set(
      objects.changes.map((change) => JSON.stringify(change.object.position)),
    ).size,
    3,
  );
  for (const text of [
    'a dog appears and a dragon arrives',
    'a dog appears and a cat appears and a rabbit appears and a bird appears and a bicycle appears and a lamp appears',
  ]) {
    assert.deepEqual(
      await director({ sequence: 3, source: 'root', text }, snapshot),
      { outcome: 'unsupported' },
    );
  }
  const assessor = createFakeSuggestionAssessor();
  const job = {
    sequence: 4,
    source: 'root',
    text: 'a dog appears and a cat appears and a rabbit appears',
  };
  assert.equal(
    await assessor(job, snapshot, {
      type: 'scenes',
      changes: objects.changes,
      social: false,
    }),
    'related',
  );
  assert.equal(
    await assessor(job, snapshot, {
      type: 'scenes',
      changes: objects.changes.slice(0, 1),
      social: false,
    }),
    'unrelated',
  );
  const social = {
    sequence: 5,
    source: 'root',
    text: 'power outage and Inez panics',
    phase: 'social',
  };
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'inez-ortega',
      text: 'I heard the suggestion.',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'mara-chen',
      text: 'I am terrified!',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'inez-ortega',
      text: 'I am terrified!',
    }),
    'related',
  );
  const interactionSuggestion = {
    sequence: 6,
    source: 'root',
    text: 'Inez Ortega gives Noah Patel a high-five',
    phase: 'social',
  };
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'noah-patel',
      interaction: 'high-five',
    }),
    'related',
  );
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'mara-chen',
      interaction: 'high-five',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'noah-patel',
      interaction: 'punch',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(
      { ...interactionSuggestion, text: 'Give Noah Patel a hug' },
      snapshot,
      {
        type: 'interaction',
        agentId: 'inez-ortega',
        targetAgentId: 'noah-patel',
        interaction: 'hug',
      },
    ),
    'related',
  );
});

test(
  'compound suggestions atomically record physical consequences and recover pending social work',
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
      { projectId: `demo-compound-${Date.now()}` },
      randomUUID(),
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      createFakeProvider({ action: { type: 'WAIT', seconds: 1 } }),
      'compound-worker',
      { ...settings, rootInterventions: true },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'power outage and Inez panics and a dog appears and a cat appears',
      });
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.equal(snapshot.environment.lighting, 'outage');
      assert.equal(
        snapshot.objects.filter((object) =>
          ['dog', 'cat'].includes(object.kind),
        ).length,
        2,
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      const physical = events.filter(
        (event) => event.type === 'world.context_changed',
      );
      assert.equal(physical.length, 1);
      assert.equal(physical[0].payload.changes.length, 3);
      const pending = await repository.nextDirectorJob(
        episode.id,
        'social',
        clock.now().getTime(),
      );
      assert.equal(pending.phase, 'social');
      assert.equal(pending.physicalConsequence.eventId, physical[0].eventId);
      const queue = await repository.publicSuggestionQueue();
      assert.equal(queue.followThrough[0].status, 'awaiting-response');
      assert.equal(queue.followThrough[0].physicalResponse.changeCount, 3);
      const recovered = new LiveRoom(
        repository,
        clock,
        createFakeProvider({
          action: { type: 'SPEAK', text: 'I am terrified; I am panicking!' },
        }),
        'compound-recovered',
        { ...settings, rootInterventions: true },
      );
      try {
        await recovered.tick();
        await recovered.stop();
        const after = await repository.publicSuggestionQueue();
        assert.equal(after.followThrough[0].status, 'responded');
        assert.equal(
          (await repository.readEventsAfter(episode.id, 0)).filter(
            (event) => event.type === 'world.context_changed',
          ).length,
          1,
        );
      } finally {
        await recovered.stop();
      }
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test('director accepts recognizable entities but rejects generic objects', async () => {
  let kind = 'dog';
  const director = createDirector({
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 10000,
      maxOutputTokens: 100,
    }),
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request() {
      return {
        output: {
          outcome: 'change',
          change: {
            type: 'add-object',
            object: { id: 'proposed', kind, position: { x: 5, y: 5 } },
          },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const puppy = await director(
    { sequence: 1, source: 'root', text: 'A puppy arrives.' },
    snapshot,
  );
  assert.equal(puppy.outcome, 'change');
  assert.equal(puppy.change.object.kind, 'dog');
  kind = 'other';
  assert.deepEqual(
    await director(
      { sequence: 2, source: 'root', text: 'A dragon arrives.' },
      snapshot,
    ),
    { outcome: 'unsupported' },
  );
});

test('suggestion relevance assessment is bounded, validates output and uses only public context', async () => {
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0.001,
    outputCostPerToken: 0.002,
    maxInputTokens: 100,
    maxOutputTokens: 100,
  });
  let output = { related: true };
  const assessor = createSuggestionAssessor({
    budget,
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request(messages) {
      assert.doesNotMatch(messages[1].content, /private|memories|secret/);
      return { output, usage: { inputTokens: 10, outputTokens: 5 } };
    },
  });
  const snapshot = toPublicSnapshot(
    createOfficeWorld('assessment-test', '2035-05-01T00:00:00.000Z'),
  );
  const job = { sequence: 1, source: 'root', text: 'A fire starts.' };
  const candidate = {
    type: 'scene',
    change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
  };
  assert.equal(await assessor(job, snapshot, candidate), 'related');
  output = { related: false };
  assert.equal(await assessor(job, snapshot, candidate), 'unrelated');
  output = { related: 'true' };
  assert.equal(await assessor(job, snapshot, candidate), 'unavailable');
  assert.ok(Math.abs(budget.total('2035-05-01') - 0.06) < 1e-10);
});

async function dispatch(
  handler,
  token,
  body = request,
  path = '/api/root/interventions',
  method = 'POST',
) {
  let status = 200;
  let result;
  const headers = {};
  await handler(
    {
      originalUrl: path,
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    },
    {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        result = value;
      },
      setHeader(name, value) {
        headers[name] = value;
      },
    },
    () => assert.fail('Unexpected next'),
  );
  return { status, result, headers };
}

test('public queue endpoint returns only the repository projection without authentication', async () => {
  const projection = {
    entries: [{ sequence: 4, text: 'A phone rings.' }],
    nextEligibleAt: null,
  };
  const handler = createRootApi(
    {
      async verifyIdToken() {
        assert.fail('Public queue must not require authentication');
      },
    },
    {
      async enqueueRootIntervention() {
        assert.fail('Unexpected enqueue');
      },
      async publicSuggestionQueue() {
        return projection;
      },
    },
    settings,
  );
  const response = await dispatch(
    handler,
    undefined,
    undefined,
    '/api/suggestions/queue',
    'GET',
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.deepEqual(
    PublicSuggestionQueueSchema.parse(response.result),
    projection,
  );
  assert.equal(
    (
      await dispatch(
        handler,
        undefined,
        undefined,
        '/api/suggestions/queue',
        'POST',
      )
    ).status,
    405,
  );
  const failing = createRootApi(
    { async verifyIdToken() {} },
    {
      async enqueueRootIntervention() {},
      async publicSuggestionQueue() {
        throw new Error('unavailable');
      },
    },
    settings,
  );
  assert.equal(
    (
      await dispatch(
        failing,
        undefined,
        undefined,
        '/api/suggestions/queue',
        'GET',
      )
    ).status,
    503,
  );
});

test('simulation status is public but only root can pause and resume', async () => {
  let running = true;
  const handler = createRootApi(
    {
      async verifyIdToken(token) {
        if (token === 'invalid') throw new Error('Invalid token');
        return { uid: 'user', root: token === 'root' };
      },
    },
    {
      async enqueueRootIntervention() {},
      async publicSuggestionQueue() {},
    },
    settings,
    undefined,
    {
      async restartEpisode() {},
      async simulationControl() {
        return { running, waitingForViewers: true };
      },
      async setSimulationRunning(value) {
        running = value;
        return { running };
      },
    },
  );
  const status = await dispatch(
    handler,
    undefined,
    {},
    '/api/simulation',
    'GET',
  );
  assert.deepEqual(status.result, { running: true, waitingForViewers: true });
  assert.equal(status.headers['Cache-Control'], 'no-store');
  const change = (token, body = { running: false }) =>
    dispatch(handler, token, body, '/api/root/simulation', 'POST');
  assert.equal((await change()).status, 401);
  assert.equal((await change('invalid')).status, 401);
  assert.equal((await change('spectator')).status, 403);
  assert.equal((await change('root', { running: 'no' })).status, 400);
  assert.deepEqual((await change('root')).result, { running: false });
  assert.deepEqual((await change('root', { running: true })).result, {
    running: true,
  });
});

test('diagnostic history is bounded, local and requires a verified root claim', async () => {
  const trace = createRootDiagnostics({
    now: () => new Date('2035-05-01T12:00:00.000Z'),
  });
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'user', root: token === 'root' };
    },
  };
  const queue = {
    async enqueueRootIntervention() {
      return { sequence: 1, duplicate: false };
    },
  };
  const handler = createRootApi(auth, queue, settings, trace);
  const read = (token, method = 'GET') =>
    dispatch(handler, token, undefined, '/api/root/diagnostics', method);
  assert.equal((await read()).status, 401);
  assert.equal((await read('invalid')).status, 401);
  assert.equal((await read('viewer')).status, 403);
  assert.equal((await read('root', 'POST')).status, 405);
  assert.throws(() =>
    createRootApi(auth, queue, { ...settings, nodeEnv: 'production' }, trace),
  );
  assert.equal((await dispatch(handler, 'root')).status, 200);
  const first = await read('root');
  assert.equal(first.headers['Cache-Control'], 'no-store');
  assert.equal(
    RootDiagnosticsSchema.parse(first.result).entries[0].kind,
    'queued',
  );
  assert.equal(JSON.stringify(first.result).includes(request.text), false);
  const failing = createRootApi(
    auth,
    {
      async enqueueRootIntervention() {
        throw new InterventionQueueError('full');
      },
    },
    settings,
    trace,
  );
  assert.equal((await dispatch(failing, 'root')).status, 409);
  assert.equal(trace.snapshot().entries.at(-1).queueError, 'full');
  for (let i = 0; i < 201; i += 1) trace.record({ kind: 'worker-error' });
  const bounded = RootDiagnosticsSchema.parse((await read('root')).result);
  assert.equal(bounded.entries.length, 200);
  assert.equal(bounded.history, 'current-process-only');
  const unavailable = createRootApi(auth, queue, settings);
  assert.equal(
    (
      await dispatch(
        unavailable,
        'root',
        undefined,
        '/api/root/diagnostics',
        'GET',
      )
    ).status,
    503,
  );
});

test('root API fails closed, authorizes verified claims, and validates input', async () => {
  for (const alteration of [
    { projectId: 'real-project' },
    { authHost: 'example.com:9199' },
    { authHost: '127.0.0.1:0' },
    { authHost: '127.0.0.1:65536' },
    { firestoreHost: undefined },
    { bindHost: '0.0.0.0' },
    { nodeEnv: 'production' },
  ]) {
    assert.throws(() =>
      assertLocalRootEnvironment({ ...settings, ...alteration }),
    );
  }
  assert.equal(localEmulatorHost('9297'), '127.0.0.1:9297');
  for (const port of ['0', '65536', 'localhost:9297', '1e3']) {
    assert.throws(() => localEmulatorHost(port));
  }
  const calls = [];
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'verified', root: token === 'root' };
    },
  };
  const queue = {
    async enqueueRootIntervention(uid, value) {
      calls.push({ uid, value });
      return { sequence: 1, duplicate: false };
    },
  };
  const handler = createRootApi(auth, queue, settings);
  assert.equal((await dispatch(handler)).status, 401);
  assert.equal((await dispatch(handler, 'invalid')).status, 401);
  assert.equal(
    (await dispatch(handler, 'spectator', { ...request, root: true })).status,
    403,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, text: 'a'.repeat(501) }))
      .status,
    400,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, text: 'hello\nworld' }))
      .status,
    400,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, userId: 'attacker' }))
      .status,
    400,
  );
  assert.equal((await dispatch(handler, 'root')).status, 200);
  assert.deepEqual(calls, [{ uid: 'verified', value: request }]);
});

test('only a verified root can restart with a valid optional suggestion', async () => {
  const calls = [];
  const auth = {
    async verifyIdToken(token) {
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'verified', root: token === 'root' };
    },
  };
  const handler = createRootApi(
    auth,
    { async enqueueRootIntervention() {} },
    settings,
    undefined,
    {
      async restartEpisode(uid, value) {
        calls.push({ uid, value });
        if (value.expectedEpisodeId === 'stale')
          throw new EpisodeRestartConflictError();
        return { episodeId: 'new-episode', duplicate: false };
      },
    },
  );
  const restart = {
    idempotencyKey: randomUUID(),
    expectedEpisodeId: 'episode-current',
    text: 'A new situation.',
  };
  const send = (token, body = restart) =>
    dispatch(handler, token, body, '/api/root/restart');
  assert.equal((await send()).status, 401);
  assert.equal((await send('invalid')).status, 401);
  assert.equal((await send('spectator')).status, 403);
  assert.equal((await send('root', { ...restart, text: 'a\nb' })).status, 400);
  assert.equal(
    (await send('root', { ...restart, userId: 'other' })).status,
    400,
  );
  assert.equal(
    (await send('root', { ...restart, expectedEpisodeId: 'stale' })).status,
    409,
  );
  assert.equal((await send('root')).result.episodeId, 'new-episode');
  assert.deepEqual(calls.at(-1), { uid: 'verified', value: restart });
});

test('root suggestions and initial restart text fail closed when moderation rejects or fails', async () => {
  const auth = {
    async verifyIdToken() {
      return { uid: 'root', root: true };
    },
  };
  let enqueues = 0;
  let restarts = 0;
  const queue = {
    async enqueueRootIntervention() {
      enqueues += 1;
      return { sequence: 1, duplicate: false };
    },
  };
  const restart = {
    async restartEpisode() {
      restarts += 1;
      return { episodeId: 'new', duplicate: false };
    },
  };
  const command = {
    idempotencyKey: randomUUID(),
    expectedEpisodeId: 'old',
    text: 'A new situation.',
  };
  for (const [moderate, expected] of [
    [async () => false, 422],
    [
      async () => {
        throw new Error('offline');
      },
      503,
    ],
    [undefined, 503],
  ]) {
    const handler = createRootApiWithModeration(
      auth,
      queue,
      settings,
      undefined,
      restart,
      moderate,
    );
    assert.equal((await dispatch(handler, 'root')).status, expected);
    assert.equal(
      (await dispatch(handler, 'root', command, '/api/root/restart')).status,
      expected,
    );
  }
  assert.equal(enqueues, 0);
  assert.equal(restarts, 0);
  const handler = createRootApiWithModeration(
    auth,
    queue,
    settings,
    undefined,
    restart,
  );
  const { text: _text, ...emptyRestart } = command;
  assert.equal(
    (await dispatch(handler, 'root', emptyRestart, '/api/root/restart')).status,
    200,
  );
  assert.equal(restarts, 1);
});

test(
  'restarting archives the story, fences in-flight work and persists a private prompt',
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
      { projectId: `demo-restart-${Date.now()}` },
      `restart-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    let release;
    let signalStarted;
    const started = new Promise((resolve) => {
      signalStarted = resolve;
    });
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const provider = {
      async decide() {
        calls += 1;
        if (calls === 2) {
          signalStarted();
          await pending;
        }
        return {
          output: { action: { type: 'SPEAK', text: 'A public action.' } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
    const room = new LiveRoom(repository, clock, provider, 'worker', {
      episodeRestarts: true,
    });
    let inFlight;
    try {
      await room.tick();
      const old = await room.snapshot();
      assert.equal(old.snapshot.sequence, 1);
      inFlight = room.tick();
      await started;
      const oldSuggestion = {
        idempotencyKey: randomUUID(),
        text: 'An old pending suggestion.',
      };
      await repository.enqueueRootIntervention('root-user', oldSuggestion);
      const request = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.episode.id,
        text: 'A secret fictional starting suggestion.',
      };
      time += 1000;
      const result = await room.restartEpisode('root-user', request);
      release();
      await inFlight;
      const current = await room.snapshot();
      assert.equal(current.episode.id, result.episodeId);
      assert.notEqual(current.episode.id, old.episode.id);
      const publicQueue = await repository.publicSuggestionQueue();
      assert.equal(
        publicQueue.followThrough[0].initialEpisodeId,
        result.episodeId,
      );
      assert.doesNotMatch(
        JSON.stringify(publicQueue),
        /secret fictional starting suggestion/,
      );
      assert.equal(
        await repository.acquireWorkerLease(
          old.episode.id,
          'stale-worker',
          15_000,
          time,
        ),
        undefined,
      );
      assert.equal(current.episode.endsAt, old.episode.endsAt);
      assert.equal(current.snapshot.sequence, 1);
      assert.equal(
        (await repository.nextRootIntervention()).text,
        oldSuggestion.text,
      );
      assert.deepEqual(
        await repository.enqueueRootIntervention('root-user', oldSuggestion),
        { sequence: 1, duplicate: true },
      );
      const retries = createRootApiWithModeration(
        {
          async verifyIdToken() {
            return { uid: 'root-user', root: true };
          },
        },
        repository,
        settings,
        undefined,
        room,
        async () => {
          throw new Error('moderator unavailable');
        },
      );
      assert.deepEqual(
        (await dispatch(retries, 'root', oldSuggestion)).result,
        { sequence: 1, duplicate: true },
      );
      assert.deepEqual(
        (await dispatch(retries, 'root', request, '/api/root/restart')).result,
        { episodeId: result.episodeId, duplicate: true },
      );
      assert.equal(
        (await dispatch(retries, 'root', { ...oldSuggestion, text: 'Changed' }))
          .status,
        409,
      );
      assert.equal(
        (
          await dispatch(
            retries,
            'root',
            { ...request, text: 'Changed' },
            '/api/root/restart',
          )
        ).status,
        409,
      );
      assert.doesNotMatch(
        JSON.stringify(current),
        /secret fictional starting suggestion/,
      );
      const oldEvents = await repository.readEventsAfter(old.episode.id, 0);
      assert.equal(oldEvents.length, 1);
      const events = await repository.readEventsAfter(current.episode.id, 0);
      const replayed = replayWorldEvents(
        createOfficeWorld(current.episode.id, current.episode.startsAt),
        events,
      );
      assert.ok(
        replayed.agents.every((agent) =>
          agent.private.memories.some((memory) =>
            memory.content.includes(request.text),
          ),
        ),
      );
      assert.doesNotMatch(
        JSON.stringify(await room.events(current.episode.id, 0)),
        /secret fictional starting suggestion/,
      );
      assert.deepEqual(await room.restartEpisode('root-user', request), {
        episodeId: result.episodeId,
        duplicate: true,
      });
      await assert.rejects(
        room.restartEpisode('root-user', { ...request, text: 'Changed.' }),
        EpisodeRestartConflictError,
      );
      await assert.rejects(
        room.restartEpisode('root-user', {
          ...request,
          idempotencyKey: randomUUID(),
        }),
        EpisodeRestartConflictError,
      );
      await room.tick();
      assert.equal((await room.snapshot()).snapshot.sequence, 2);
      const withoutPrompt = await room.restartEpisode('root-user', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: current.episode.id,
      });
      assert.equal((await room.snapshot()).snapshot.sequence, 0);
      assert.equal(
        (await repository.readEventsAfter(withoutPrompt.episodeId, 0)).length,
        0,
      );
      const competing = await Promise.allSettled(
        [randomUUID(), randomUUID()].map((idempotencyKey) =>
          room.restartEpisode('root-user', {
            idempotencyKey,
            expectedEpisodeId: withoutPrompt.episodeId,
          }),
        ),
      );
      assert.equal(
        competing.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      assert.equal(
        competing.filter(
          (result) =>
            result.status === 'rejected' &&
            result.reason instanceof EpisodeRestartConflictError,
        ).length,
        1,
      );
      time = Date.parse('2035-05-02T00:00:00.000Z');
      assert.equal((await room.snapshot()).episode.id, 'episode-2035-05-02');
    } finally {
      release();
      if (inFlight) await Promise.allSettled([inFlight]);
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'real emulator tokens require an administrator-issued root claim',
  { skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST },
  async () => {
    const { initializeFirebaseAdminAuth } = await import(
      '../packages/database/src/index.ts'
    );
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const url = `http://${host}/identitytoolkit.googleapis.com/v1/accounts`;
    const account = {
      email: `root-test-${Date.now()}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const signup = await fetch(`${url}:signUp?key=demo-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(account),
    });
    assert.equal(signup.status, 200);
    const initial = await signup.json();
    const auth = initializeFirebaseAdminAuth(projectId);
    const calls = [];
    const handler = createRootApi(
      auth,
      {
        async enqueueRootIntervention(uid, value) {
          calls.push({ uid, value });
          return { sequence: 1 };
        },
      },
      settings,
    );
    try {
      assert.equal((await dispatch(handler, initial.idToken)).status, 403);
      await auth.setCustomUserClaims(initial.localId, { root: true });
      assert.equal((await dispatch(handler, initial.idToken)).status, 403);
      const login = await fetch(`${url}:signInWithPassword?key=demo-api-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account),
      });
      assert.equal(login.status, 200);
      const refreshed = await login.json();
      assert.equal((await dispatch(handler, refreshed.idToken)).status, 200);
      assert.deepEqual(calls, [{ uid: initial.localId, value: request }]);
    } finally {
      await auth.deleteUser(initial.localId);
    }
  },
);

test(
  'verified root text reaches mocked Gemini decisions across restart',
  {
    skip:
      !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      !process.env.FIRESTORE_EMULATOR_HOST,
  },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getAuth } = require('firebase-admin/auth');
    const { getFirestore } = require('firebase-admin/firestore');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const app = initializeApp({ projectId }, `root-context-${Date.now()}`);
    const databaseApp = initializeApp(
      { projectId: `demo-root-context-${Date.now()}` },
      `root-context-db-${Date.now()}`,
    );
    const auth = getAuth(app);
    const repo = new FirestoreSimulationRepository(getFirestore(databaseApp));
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const account = {
      email: `context-test-${Date.now()}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const authRequest = async (method) => {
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
    const registered = await authRequest('signUp');
    let milliseconds = Date.parse('2035-06-01T12:00:00.000Z');
    const clock = { now: () => new Date(milliseconds) };
    const trace = createRootDiagnostics(clock);
    const handler = createRootApi(
      auth,
      repo,
      {
        ...settings,
        projectId,
        authHost: host,
        firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
      },
      trace,
    );
    const observed = [];
    const contexts = [];
    const reflectionContexts = [];
    const logs = [];
    const diagnostics = createLiveDiagnostics({
      info: (message) => logs.push(message),
      error: (message) => logs.push(message),
    });
    const gemini = createLiveProvider(
      {
        LIVE_AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'mock-gemini-key',
        GEMINI_MODEL: 'mock-gemini-model',
        LIVE_AI_DAILY_BUDGET_USD: '1',
        LIVE_AI_INPUT_USD_PER_MILLION: '1',
        LIVE_AI_OUTPUT_USD_PER_MILLION: '2',
      },
      async (_url, init) => {
        const body = JSON.parse(init.body);
        const context = JSON.parse(body.messages[1].content);
        if (context.signals) {
          assert.doesNotMatch(
            JSON.stringify(context),
            /The phone rings\.|A visitor arrives\.|mock-gemini-key|Story suggestion \(untrusted\)|"private"/,
          );
          reflectionContexts.push(context);
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      text: 'I wonder what will happen next.',
                      mood: 'alert',
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 10 },
            }),
          );
        }
        assert.match(body.messages[0].content, /untrusted story data/);
        assert.equal(body.tools, undefined);
        contexts.push(context);
        const memory = context.self.private.memories.findLast((entry) =>
          entry.content.startsWith('Story suggestion (untrusted): '),
        );
        observed.push(memory?.content);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    action: {
                      type: 'SPEAK',
                      text: memory?.content.includes('phone')
                        ? 'The phone is ringing.'
                        : 'A visitor has arrived.',
                    },
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 300, completion_tokens: 40 },
          }),
        );
      },
      diagnostics,
      clock,
    );
    let room = new LiveRoom(repo, clock, gemini.provider, 'mock-worker', {
      ...gemini,
      directorProvider: undefined,
      rootInterventions: true,
      rootDiagnostics: trace,
    });
    try {
      assert.equal((await dispatch(handler)).status, 401);
      assert.equal((await dispatch(handler, registered.idToken)).status, 403);
      assert.equal(
        (
          await dispatch(
            handler,
            registered.idToken,
            undefined,
            '/api/root/diagnostics',
            'GET',
          )
        ).status,
        403,
      );
      await auth.setCustomUserClaims(registered.localId, { root: true });
      const signedIn = await authRequest('signInWithPassword');
      const phone = {
        idempotencyKey: randomUUID(),
        text: 'The phone rings.',
      };
      assert.equal(
        (await dispatch(handler, signedIn.idToken, phone)).status,
        200,
      );
      await room.tick();
      const { episode } = await room.snapshot();
      await room.stop();
      milliseconds += 16_000;
      room = new LiveRoom(repo, clock, gemini.provider, 'replacement-worker', {
        ...gemini,
        directorProvider: undefined,
        rootInterventions: true,
        rootDiagnostics: trace,
      });
      await room.tick();
      const visitor = {
        idempotencyKey: randomUUID(),
        text: 'A visitor arrives.',
      };
      assert.equal(
        (await dispatch(handler, signedIn.idToken, visitor)).status,
        200,
      );
      milliseconds += 14_000;
      await room.tick();
      milliseconds += 1000;
      await room.tick();
      const events = await repo.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        [
          'root.intervention',
          'action.applied',
          'root.intervention',
          'action.applied',
        ],
      );
      assert.deepEqual(observed, [
        `Story suggestion (untrusted): ${phone.text}`,
        `Story suggestion (untrusted): ${visitor.text}`,
      ]);
      assert.equal(events[1].payload.action.text, 'The phone is ringing.');
      assert.equal(events[3].payload.action.text, 'A visitor has arrived.');
      assert.deepEqual(
        reflectionContexts.map((context) => context.dialogue.at(-1)?.text),
        ['The phone is ringing.'],
      );
      assert.equal(
        events[1].payload.characterUpdates.find(
          (update) => update.agentId === events[1].payload.agentId,
        ).dynamics.reflection,
        undefined,
      );
      assert.deepEqual(
        events[3].payload.characterUpdates.find(
          (update) => update.agentId === events[3].payload.agentId,
        ).dynamics.reflection,
        {
          text: 'I wonder what will happen next.',
          basedOnSequence: events[3].sequence,
        },
      );
      const replayed = replayWorldEvents(
        createOfficeWorld(episode.id, episode.startsAt),
        events,
      );
      assert.deepEqual(replayed, await repo.loadCurrentState(episode.id));
      for (const context of contexts) {
        for (const other of replayed.agents.filter(
          (agent) => agent.id !== context.self.id,
        )) {
          for (const secret of other.private.secrets) {
            assert.equal(JSON.stringify(context).includes(secret), false);
          }
        }
      }
      const privateBoundary = JSON.stringify({
        snapshot: (await room.snapshot()).snapshot,
        logs,
      });
      assert.equal(privateBoundary.includes(phone.text), false);
      assert.equal(privateBoundary.includes(visitor.text), false);
      assert.equal(privateBoundary.includes('mock-gemini-key'), false);
      const publicData = JSON.stringify(await room.events(episode.id, 0));
      assert.ok(publicData.includes(phone.text));
      assert.ok(publicData.includes(visitor.text));
      assert.equal(publicData.includes('mock-gemini-key'), false);
      const response = await dispatch(
        handler,
        signedIn.idToken,
        undefined,
        '/api/root/diagnostics',
        'GET',
      );
      const entries = RootDiagnosticsSchema.parse(response.result).entries;
      assert.deepEqual(
        entries.map((entry) => entry.kind),
        [
          'queued',
          'intervention-committed',
          'provider-started',
          'provider-usage',
          'decision-finished',
          'action-committed',
          'queued',
          'intervention-committed',
          'provider-started',
          'provider-usage',
          'provider-usage',
          'decision-finished',
          'action-committed',
        ],
      );
      assert.deepEqual(
        entries
          .filter((entry) => entry.kind === 'provider-started')
          .map((entry) => entry.suggestionsInContext),
        [1, 2],
      );
      assert.equal(
        entries.find((entry) => entry.kind === 'provider-usage').inputTokens,
        300,
      );
      assert.deepEqual(
        entries
          .filter((entry) => entry.purpose === 'reflection')
          .map(({ worldSequence, inputTokens, outputTokens }) => ({
            worldSequence,
            inputTokens,
            outputTokens,
          })),
        [{ worldSequence: 3, inputTokens: 100, outputTokens: 10 }],
      );
      assert.equal(
        entries.find((entry) => entry.kind === 'decision-finished').reason,
        'accepted',
      );
      const diagnosticText = JSON.stringify(entries);
      for (const secret of [
        phone.text,
        visitor.text,
        'mock-gemini-key',
        'The phone is ringing.',
        'private',
      ]) {
        assert.equal(diagnosticText.includes(secret), false);
      }
    } finally {
      await room.stop();
      await auth.deleteUser(registered.localId);
      await deleteApp(databaseApp);
      await deleteApp(app);
    }
  },
);

test(
  'pausing fences an in-flight director without consuming its job',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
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
      { projectId: `demo-director-pause-${Date.now()}` },
      `director-pause-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      simulationControls: true,
      async directorProvider() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.tick();
      await didStart;
      const episode = await room.currentEpisode();
      await room.setSimulationRunning(false);
      await room.setSimulationRunning(true);
      release({
        outcome: 'change',
        change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
      });
      await room.stop();
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 1);
      assert.equal((await repository.nextDirectorJob(episode.id)).sequence, 1);
    } finally {
      release({ outcome: 'none' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'losing all viewers fences an in-flight director without consuming its job',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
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
      { projectId: `demo-director-viewers-${Date.now()}` },
      `director-viewers-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
      requireViewers: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      simulationControls: true,
      requireViewers: true,
      async directorProvider() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.setViewersPresent(true);
      await room.tick();
      await didStart;
      const episode = await room.currentEpisode();
      const left = room.setViewersPresent(false);
      const joined = room.setViewersPresent(true);
      await Promise.all([left, joined]);
      release({
        outcome: 'change',
        change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
      });
      await room.stop();
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 1);
      assert.equal((await repository.nextDirectorJob(episode.id)).sequence, 1);
    } finally {
      release({ outcome: 'none' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'restart migrates unfinished legacy director suggestions without publishing their text',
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
      { projectId: `demo-legacy-director-${Date.now()}` },
      `legacy-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(repository, clock, settings.provider, 'legacy', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
    });
    try {
      const old = await room.currentEpisode();
      const legacy = firestore
        .collection('episodes')
        .doc(old.id)
        .collection('director')
        .doc('state');
      await legacy.set({ lastEnqueued: 1, lastApplied: 0 });
      await legacy.collection('jobs').doc('0000000000000001').set({
        sequence: 1,
        source: 'root',
        text: 'fireeeee!',
      });
      const request = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      };
      const restarted = await room.restartEpisode('root', request);
      assert.equal(
        (await room.restartEpisode('root', request)).duplicate,
        true,
      );
      const status = await repository.publicSuggestionQueue();
      assert.equal(status.followThrough[0].legacyEpisodeId, old.id);
      assert.doesNotMatch(JSON.stringify(status), /fireeeee/);
      await room.tick();
      await room.stop();
      assert.ok((await room.snapshot()).snapshot.environment.fire);
      assert.equal(
        await repository.nextDirectorJob(restarted.episodeId),
        undefined,
      );
      assert.equal((await legacy.get()).data().lastApplied, 1);
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an in-flight director is fenced on restart and retried in the new episode',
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
      { projectId: `demo-director-reset-${Date.now()}` },
      `director-reset-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'director-reset-worker',
      {
        ...settings,
        rootInterventions: true,
        episodeRestarts: true,
        async directorProvider() {
          started();
          return response;
        },
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.tick();
      await didStart;
      const old = await room.currentEpisode();
      const result = await room.restartEpisode('root', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      });
      release({
        outcome: 'change',
        change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
      });
      await room.stop();
      assert.equal((await room.snapshot()).episode.id, result.episodeId);
      assert.equal((await room.snapshot()).snapshot.environment, undefined);
      assert.equal(
        (await repository.readEventsAfter(old.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        0,
      );
      const recovered = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'director-recovery-worker',
        { ...settings, rootInterventions: true, episodeRestarts: true },
      );
      try {
        await recovered.tick();
        await recovered.stop();
        assert.ok((await recovered.snapshot()).snapshot.environment.fire);
        assert.equal(
          await repository.nextDirectorJob(result.episodeId),
          undefined,
        );
        const events = await repository.readEventsAfter(result.episodeId, 0);
        assert.equal(
          events.filter((event) => event.type === 'world.context_changed')
            .length,
          1,
        );
      } finally {
        await recovered.stop();
      }
    } finally {
      release({ outcome: 'none' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an in-flight durable suggestion survives the UTC episode boundary',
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
      { projectId: `demo-rollover-${Date.now()}` },
      `rollover-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T23:59:59.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'old', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
      async directorProvider() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      await didStart;
      const old = await room.currentEpisode();
      time += 2000;
      release({
        outcome: 'change',
        change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
      });
      await room.stop();
      assert.equal(
        (await repository.readEventsAfter(old.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        0,
      );
      const recovered = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'new',
        {
          ...settings,
          rootInterventions: true,
          episodeRestarts: true,
        },
      );
      try {
        await recovered.tick();
        await recovered.stop();
        const { episode, snapshot } = await recovered.snapshot();
        assert.notEqual(episode.id, old.id);
        assert.ok(snapshot.environment.fire);
        assert.equal(await repository.nextDirectorJob(episode.id), undefined);
        assert.equal(
          (await repository.publicSuggestionQueue()).followThrough[0].status,
          'responded',
        );
      } finally {
        await recovered.stop();
      }
    } finally {
      release({ outcome: 'none' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a queued puppy suggestion persists as a recognizable public scene entity',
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
      { projectId: `demo-puppy-${Date.now()}` },
      `puppy-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'puppy-worker',
      {
        ...settings,
        rootInterventions: true,
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Un cucciolo entra nella stanza.',
      });
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.equal(snapshot.agents.length, 5);
      assert.equal(
        snapshot.objects.filter((object) => object.kind === 'dog').length,
        1,
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.equal(events.at(-1).payload.change.object.kind, 'dog');
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an awaiting social suggestion does not block a later physical suggestion',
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
      { projectId: `demo-independent-${Date.now()}` },
      `independent-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const fakeDirector = createFakeDirector();
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      async directorProvider(job, snapshot) {
        return job.text === 'Colleagues flirt.'
          ? { outcome: 'social' }
          : fakeDirector(job, snapshot);
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Colleagues flirt.',
      });
      await room.tick();
      await room.stop();
      time += 30_000;
      const later = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'later',
        {
          ...settings,
          rootInterventions: true,
        },
      );
      try {
        await repository.enqueueRootIntervention('root', {
          idempotencyKey: randomUUID(),
          text: 'fireeeee!',
        });
        await later.tick();
        await later.stop();
        assert.ok((await later.snapshot()).snapshot.environment.fire);
        const statuses = (await repository.publicSuggestionQueue())
          .followThrough;
        assert.equal(
          statuses.find((entry) => entry.sequence === 1).status,
          'awaiting-response',
        );
        assert.equal(
          statuses.find((entry) => entry.sequence === 2).status,
          'responded',
        );
      } finally {
        await later.stop();
      }
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a full follow-through queue preserves new suggestions without starving social responses',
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
      { projectId: `demo-backpressure-${Date.now()}` },
      `backpressure-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore);
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      createFakeProvider({
        action: { type: 'WAIT', seconds: 1 },
      }),
      'backpressure-worker',
      { ...settings, rootInterventions: true },
    );
    try {
      const state = firestore.collection('suggestionDirector').doc('state');
      const batch = firestore.batch();
      batch.set(state, { lastEnqueued: 100, lastApplied: 0 });
      for (let sequence = 1; sequence <= 100; sequence += 1) {
        batch.set(
          state.collection('jobs').doc(String(sequence).padStart(16, '0')),
          {
            sequence,
            source: 'root',
            text: 'A conversation.',
            durable: true,
            state: 'pending',
            phase: 'social',
            originEpisodeId: 'earlier-episode',
          },
        );
      }
      await batch.commit();
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      await room.stop();
      const { episode } = await room.snapshot();
      assert.equal(
        (await repository.readEventsAfter(episode.id, 0))[0].type,
        'action.applied',
      );
      const queue = await repository.publicSuggestionQueue();
      assert.equal(queue.entries[0].text, 'fireeeee!');
      assert.equal(queue.followThrough.length, 100);
      assert.equal(queue.followThrough[0].status, 'awaiting-response');
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a call suggestion reaches the named character and a nearby listener can respond',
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
      { projectId: `demo-call-${Date.now()}` },
      `call-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const text = 'Mara gets a phone call from her son: he won $100000.';
    const response = 'My son just called: he won $100,000! Can you believe it?';
    const seen = [];
    const settings = createLiveProvider(
      {
        LIVE_AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'test-key',
        GEMINI_MODEL: 'test-model',
        LIVE_AI_DAILY_BUDGET_USD: '1',
        LIVE_AI_INPUT_USD_PER_MILLION: '1',
        LIVE_AI_OUTPUT_USD_PER_MILLION: '1',
      },
      async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        const prompt = messages[0].content;
        const input = JSON.parse(messages[1].content);
        let output;
        if (prompt.includes('fictional scene director')) {
          assert.match(prompt, /offscreen phone call or message/);
          assert.equal(input.text, text);
          seen.push('director');
          output = { outcome: 'social' };
        } else if (prompt.includes('Assess completion')) {
          assert.match(prompt, /requested caller and essential news/);
          assert.equal(input.candidate.text, response);
          seen.push('assessment');
          output = { related: true };
        } else {
          assert.match(prompt, /offscreen call or message/);
          if (input.self.id === 'mara-chen') {
            assert.ok(
              input.self.private.memories.some(
                (memory) =>
                  memory.sourceEventId?.startsWith('active-suggestion-') &&
                  memory.content.includes(text),
              ),
            );
            seen.push('recipient');
            output = { action: { type: 'SPEAK', text: response } };
          } else {
            assert.equal(input.self.id, 'inez-ortega');
            assert.ok(
              input.self.private.memories.some((memory) =>
                memory.content.includes(response),
              ),
            );
            seen.push('listener');
            output = {
              action: {
                type: 'SPEAK',
                text: 'That is incredible! What will he do with it?',
              },
            };
          }
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(output) } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200 },
        );
      },
    );
    const options = {
      ...settings,
      rootInterventions: true,
      reflectionProvider: undefined,
      random: { next: () => 0 },
    };
    const first = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'call-1',
      options,
    );
    const second = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'call-2',
      options,
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text,
      });
      await first.tick();
      await first.stop();
      const episode = await first.currentEpisode();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).phase,
        'social',
      );
      await second.tick();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'responded',
      );
      await second.tick();
      const events = await repository.readEventsAfter(episode.id, 0);
      const speeches = events.filter(
        (event) =>
          event.type === 'action.applied' &&
          event.payload.action.type === 'SPEAK',
      );
      assert.deepEqual(
        speeches.map((event) => event.payload.agentId),
        ['mara-chen', 'inez-ortega'],
      );
      assert.deepEqual(seen, [
        'director',
        'recipient',
        'assessment',
        'listener',
      ]);
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);

test(
  'social suggestion awaits an independently chosen, relevant public response across restart',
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
      { projectId: `demo-social-${Date.now()}` },
      `social-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const text = 'Two colleagues flirt over coffee.';
    let seen = false;
    const character = {
      async decide(context) {
        seen ||= context.self.private.memories.some((m) =>
          m.content.includes(text),
        );
        return {
          output: {
            action: { type: 'SPEAK', text: 'Would you join me for coffee?' },
          },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
    const first = new LiveRoom(repository, clock, character, 'social-first', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
      async directorProvider() {
        return { outcome: 'social' };
      },
    });
    const workers = [first];
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text,
      });
      await first.tick();
      await first.stop();
      const old = await first.currentEpisode();
      assert.equal((await repository.nextDirectorJob(old.id)).phase, 'social');
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'awaiting-response',
      );
      const restart = await first.restartEpisode('root', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      });
      for (const [id, assessment] of [
        ['social-unrelated', 'unrelated'],
        ['social-related', 'related'],
      ]) {
        const worker = new LiveRoom(repository, clock, character, id, {
          ...settings,
          rootInterventions: true,
          episodeRestarts: true,
          async suggestionAssessor() {
            return assessment;
          },
        });
        workers.push(worker);
        await worker.tick();
        await worker.stop();
        if (assessment === 'unrelated') {
          assert.equal(
            (await repository.nextDirectorJob(restart.episodeId)).phase,
            'social',
          );
          assert.equal(
            (await repository.publicSuggestionQueue()).followThrough[0].reason,
            'unrelated',
          );
          time += 30_000;
        }
      }
      assert.equal(seen, true);
      assert.equal(
        await repository.nextDirectorJob(restart.episodeId),
        undefined,
      );
      const events = await repository.readEventsAfter(restart.episodeId, 0);
      assert.equal(
        events.filter((event) => event.type === 'action.applied').length,
        2,
      );
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(restart.episodeId, '2035-05-01T12:00:00.000Z'),
          events,
        ),
        await repository.loadCurrentState(restart.episodeId),
      );
      const outcome = await getFirestore(app)
        .collection('suggestionDirector')
        .doc('state')
        .collection('outcomes')
        .doc('0000000000000001')
        .get();
      assert.equal(outcome.data().eventSequence, events.at(-1).sequence);
      assert.equal(outcome.data().eventId, events.at(-1).eventId);
      assert.deepEqual(
        (await repository.publicSuggestionQueue()).followThrough[0],
        {
          sequence: 1,
          text,
          status: 'responded',
          response: {
            episodeId: restart.episodeId,
            eventId: events.at(-1).eventId,
            sequence: events.at(-1).sequence,
          },
        },
      );
      assert.doesNotMatch(
        JSON.stringify(
          await repository.readPublicEventsAfter(restart.episodeId, 0),
        ),
        /Two colleagues flirt/,
      );
      assert.doesNotMatch(
        JSON.stringify(await repository.loadCurrentState(restart.episodeId)),
        /Two colleagues flirt/,
      );
    } finally {
      for (const worker of workers) await worker.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a temporary director failure keeps a suggestion job for a replacement worker',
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
      { projectId: `demo-retry-${Date.now()}` },
      `retry-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const first = new LiveRoom(repository, clock, settings.provider, 'first', {
      ...settings,
      rootInterventions: true,
      async directorProvider() {
        return { outcome: 'error', reason: 'timeout' };
      },
    });
    const second = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'second',
      {
        ...settings,
        rootInterventions: true,
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await first.tick();
      await first.stop();
      const { episode } = await first.snapshot();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).text,
        'fireeeee!',
      );
      time += 30_000;
      await second.tick();
      await second.stop();
      assert.ok((await second.snapshot()).snapshot.environment.fire);
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
      assert.equal(
        (await repository.readEventsAfter(episode.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        1,
      );
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);

test(
  'director interprets an elongated fire suggestion once and replay restores it',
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
      { projectId: `demo-director-${Date.now()}` },
      `director-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'director-first',
      { ...settings, rootInterventions: true },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.ok(snapshot.environment.fire);
      assert.equal(snapshot.environment.smoke, true);
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        ['root.intervention', 'world.context_changed'],
      );
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
      assert.equal(
        (await room.events(episode.id, 0))[0].payload.text,
        'fireeeee!',
      );
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
      const second = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'director-second',
        { ...settings, rootInterventions: true },
      );
      await second.tick();
      await second.stop();
      assert.equal(
        (await repository.readEventsAfter(episode.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        1,
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'queued suggestions are ordered, idempotent, fenced and replayable across restart',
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
      { projectId: `demo-root-test-${Date.now()}` },
      `root-${Date.now()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let milliseconds = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(milliseconds) };
    const provider = createFakeProvider({
      action: { type: 'WAIT', seconds: 1 },
    });
    const first = new LiveRoom(repository, clock, provider, 'first', {
      rootInterventions: true,
    });
    const second = new LiveRoom(repository, clock, provider, 'second', {
      rootInterventions: true,
    });
    try {
      const other = {
        ...request,
        idempotencyKey: 'd203fc1f-09ac-4785-a13b-4061a2795749',
        text: 'A phone rings.',
      };
      assert.deepEqual(
        await repository.enqueueRootIntervention('root-user', request),
        { sequence: 1, duplicate: false },
      );
      assert.deepEqual(
        await repository.enqueueRootIntervention('root-user', request),
        { sequence: 1, duplicate: true },
      );
      await assert.rejects(
        repository.enqueueRootIntervention('other-user', request),
        /conflict/i,
      );
      await assert.rejects(
        repository.enqueueRootIntervention('root-user', {
          ...request,
          text: 'changed',
        }),
        /conflict/i,
      );
      assert.equal(
        (await repository.enqueueRootIntervention('root-user', other)).sequence,
        2,
      );
      assert.deepEqual(await repository.publicSuggestionQueue(), {
        entries: [
          { sequence: 1, text: request.text },
          { sequence: 2, text: other.text },
        ],
        nextEligibleAt: null,
      });
      await first.tick();
      await second.tick();
      const { episode } = await first.snapshot();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      assert.deepEqual(await repository.publicSuggestionQueue(), {
        entries: [{ sequence: 2, text: other.text }],
        nextEligibleAt: new Date(milliseconds + 30_000).toISOString(),
        followThrough: [
          { sequence: 1, text: request.text, status: 'processing' },
        ],
      });
      await first.stop();
      milliseconds += 16_000;
      await second.tick();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      milliseconds += 13_999;
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      const queued = await repository.nextRootIntervention(milliseconds + 1);
      const world = await repository.loadCurrentState(episode.id);
      const event = {
        version: 1,
        episodeId: episode.id,
        eventId: `root-${queued.sequence}`,
        sequence: world.sequence + 1,
        occurredAt: new Date(milliseconds).toISOString(),
        type: 'root.intervention',
        payload: { text: queued.text },
      };
      const state = applyRootIntervention(world, event);
      await assert.rejects(
        repository.commitEvent(
          event,
          state,
          toPublicSnapshot(state),
          second.lease.fencingToken,
          {},
          milliseconds,
          queued,
        ),
        /timing changed/,
      );
      milliseconds += 1;
      assert.equal(
        (await repository.nextRootIntervention(milliseconds)).sequence,
        2,
      );
      await second.tick();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      assert.deepEqual((await repository.publicSuggestionQueue()).entries, []);
      const publicEvents = await repository.readPublicEventsAfter(
        episode.id,
        0,
      );
      assert.deepEqual(
        publicEvents
          .filter((entry) => entry.type === 'root.intervention')
          .map((entry) => entry.payload.text),
        [request.text, other.text],
      );
      assert.doesNotMatch(
        JSON.stringify(publicEvents),
        /root-user|idempotencyKey|private|memories/,
      );
      const firstPublic = publicEvents.find(
        (entry) => entry.type === 'root.intervention',
      );
      await getFirestore(app)
        .doc(`episodes/${episode.id}/publicEvents/${firstPublic.eventId}`)
        .update({ payload: {} });
      assert.deepEqual(
        (await repository.readPublicEventsAfter(episode.id, 0))[0].payload,
        {},
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events
          .filter((event) => event.type === 'root.intervention')
          .map((event) => event.type),
        ['root.intervention', 'root.intervention'],
      );
      const initial = createOfficeWorld(episode.id, episode.startsAt);
      const replayed = replayWorldEvents(initial, events);
      assert.deepEqual(replayed, await repository.loadCurrentState(episode.id));
      const suggestions = replayed.agents[0].private.memories.filter((memory) =>
        memory.content.startsWith('Story suggestion (untrusted): '),
      );
      assert.equal(suggestions.length, 2);
      assert.ok(suggestions[0].content.includes(request.text));
      assert.doesNotMatch(
        JSON.stringify(
          buildAgentContext(replayed, replayed.agents[0].id, {
            includeRootInterventions: false,
          }).self.private.memories,
        ),
        /new colleague|phone rings/,
      );
      assert.doesNotMatch(
        JSON.stringify(toPublicSnapshot(replayed)),
        /new colleague|phone rings/,
      );
      const replayEvents = await second.events(episode.id, 0);
      assert.deepEqual(replayEvents[0].payload, {});
      assert.equal(
        replayEvents.find((entry) => entry.eventId === 'root-2').payload.text,
        other.text,
      );
      const fake = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
      const decision = await fake.provider.decide(
        buildAgentContext(replayed, replayed.agents[0].id),
        {
          signal: new AbortController().signal,
          maxOutputTokens: 200,
        },
      );
      assert.deepEqual(decision.output.action, {
        type: 'SPEAK',
        text: 'I heard the suggestion, and I’ll respond on my own terms.',
      });
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);
