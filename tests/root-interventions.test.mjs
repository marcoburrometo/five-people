import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  assertLocalRootEnvironment,
  createRootApi,
  localEmulatorHost,
} from '../apps/api/src/root-api.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import { buildAgentContext } from '../packages/agent-engine/src/index.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import {
  RootDiagnosticsSchema,
  toPublicSnapshot,
} from '../packages/contracts/src/index.ts';
import { InterventionQueueError } from '../packages/database/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import { replayWorldEvents } from '../packages/world-engine/src/index.ts';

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
            /phone|visitor|mock-gemini-key/,
          );
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'listen',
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
      milliseconds += 1000;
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
      const publicData = JSON.stringify({
        snapshot: (await room.snapshot()).snapshot,
        events: await room.events(episode.id, 0),
        logs,
      });
      assert.equal(publicData.includes(phone.text), false);
      assert.equal(publicData.includes(visitor.text), false);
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
          'provider-usage',
          'action-committed',
          'queued',
          'intervention-committed',
          'provider-started',
          'provider-usage',
          'decision-finished',
          'provider-usage',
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
  'queued suggestions are ordered, idempotent, fenced, private and replayable across restart',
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
      await first.tick();
      await second.tick();
      const { episode } = await first.snapshot();
      assert.equal((await repository.nextRootIntervention()).sequence, 2);
      await first.stop();
      milliseconds += 16_000;
      await second.tick();
      assert.equal(await repository.nextRootIntervention(), undefined);
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        ['root.intervention', 'root.intervention'],
      );
      const initial = createOfficeWorld(episode.id, episode.startsAt);
      const replayed = replayWorldEvents(initial, events);
      assert.deepEqual(replayed, await repository.loadCurrentState(episode.id));
      assert.equal(replayed.agents[0].private.memories.length, 2);
      assert.ok(
        replayed.agents[0].private.memories[0].content.includes(request.text),
      );
      assert.equal(
        buildAgentContext(replayed, replayed.agents[0].id, {
          includeRootInterventions: false,
        }).self.private.memories.length,
        0,
      );
      assert.doesNotMatch(
        JSON.stringify(toPublicSnapshot(replayed)),
        /new colleague|phone rings/,
      );
      assert.doesNotMatch(
        JSON.stringify(await second.events(episode.id, 0)),
        /new colleague|phone rings/,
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
        type: 'REACT',
        reaction: 'surprised',
      });
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);
