import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { LiveRoom } from '../apps/api/src/room.ts';
import { createRootApi } from '../apps/api/src/root-api.ts';
import {
  createStripeSuggestionProvider,
  stripeSuggestionSettings,
} from '../apps/api/src/stripe-suggestions.ts';
import { createSuggestionApi } from '../apps/api/src/suggestion-api.ts';
import { createSuggestionModerator } from '../apps/api/src/suggestion-moderation.ts';
import { DailyBudget } from '../packages/agent-engine/src/index.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import {
  FirestoreSimulationRepository,
  FirestoreSuggestionPayments,
  suggestionPurchaseId,
} from '../packages/database/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import { replayWorldEvents } from '../packages/world-engine/src/index.ts';

const require = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const Stripe = require('stripe');
const sdk = new Stripe('sk_test_mock');
const local = {
  projectId: 'demo-suggestion-tests',
  authHost: '127.0.0.1:9199',
  firestoreHost: '127.0.0.1:8180',
  bindHost: '127.0.0.1',
  nodeEnv: 'test',
};
const configuration = {
  STRIPE_TEST_ENABLED: 'true',
  STRIPE_TEST_SECRET_KEY: 'sk_test_mock',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_mock',
  STRIPE_TEST_SUGGESTION_AMOUNT: '123',
  STRIPE_TEST_SUGGESTION_CURRENCY: 'eur',
  STRIPE_TEST_WEB_ORIGIN: 'http://127.0.0.1:5173',
  GEMINI_API_KEY: 'mock-model-key',
  SUGGESTION_MODERATION_MODEL: 'mock-model',
};
const settings = stripeSuggestionSettings(configuration);
const now = Date.parse('2035-05-01T12:00:00Z');

// Serial atomic transactions exercise the real purchase store without a service.
class MemoryFirestore {
  values = new Map();
  tail = Promise.resolve();
  collection(path) {
    return { doc: (id) => this.ref(`${path}/${id}`) };
  }
  ref(path) {
    return {
      path,
      get: async () => this.snapshot(path),
      collection: (name) => this.collection(`${path}/${name}`),
    };
  }
  snapshot(path) {
    const value = structuredClone(this.values.get(path));
    return { exists: value !== undefined, data: () => value };
  }
  runTransaction(action) {
    const result = this.tail.then(async () => {
      const writes = [];
      let writing = false;
      const transaction = {
        get: async (ref) => {
          assert.equal(writing, false, 'Firestore reads must precede writes');
          return this.snapshot(ref.path);
        },
        create: (ref, value) => {
          assert.equal(
            this.values.has(ref.path),
            false,
            'create must be unique',
          );
          writing = true;
          writes.push([ref.path, structuredClone(value)]);
        },
        set: (ref, value) => {
          writing = true;
          writes.push([ref.path, structuredClone(value)]);
        },
        update: (ref, value) => {
          assert.equal(this.values.has(ref.path), true);
          writing = true;
          writes.push([ref.path, { ...this.values.get(ref.path), ...value }]);
        },
      };
      const result = await action(transaction);
      for (const [path, value] of writes) this.values.set(path, value);
      return result;
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}

function fixture(options = {}) {
  const firestore = new MemoryFirestore();
  const store = new FirestoreSuggestionPayments(firestore);
  const sessions = new Map();
  const calls = [];
  const provider = createStripeSuggestionProvider(settings, {
    webhooks: sdk.webhooks,
    checkout: {
      sessions: {
        async create(params, request) {
          calls.push({ params, request });
          if (options.stripeError)
            throw new Error('mock sensitive provider error');
          if (!sessions.has(request.idempotencyKey)) {
            sessions.set(request.idempotencyKey, {
              id: `cs_test_${sessions.size + 1}`,
              url: 'https://checkout.stripe.com/c/pay/mock',
              livemode: false,
            });
          }
          return sessions.get(request.idempotencyKey);
        },
      },
    },
  });
  let moderationCalls = 0;
  let time = now;
  const auth = {
    async verifyIdToken(token, revoked) {
      assert.equal(revoked, true);
      if (token === 'invalid') throw new Error('bad auth');
      return { uid: token, root: token === 'root' };
    },
  };
  const handler = createSuggestionApi(
    auth,
    store,
    provider,
    async (text) => {
      moderationCalls += 1;
      if (options.moderationError) throw new Error('mock private text');
      return options.moderate ? options.moderate(text) : true;
    },
    { ...settings, amount: 123, currency: 'eur' },
    local,
    { now: () => new Date(time) },
  );
  const command = {
    idempotencyKey: randomUUID(),
    text: 'A cheeky office romance begins.',
  };
  return {
    firestore,
    store,
    provider,
    handler,
    command,
    calls,
    sessions,
    moderationCalls: () => moderationCalls,
    advance: (delta) => {
      time += delta;
    },
  };
}

async function dispatch(handler, request) {
  let code = 200;
  let body;
  let passed = false;
  const headers = {};
  await handler(
    request,
    {
      status(value) {
        code = value;
        return this;
      },
      json(value) {
        body = value;
      },
      setHeader(name, value) {
        headers[name] = value;
      },
    },
    () => {
      passed = true;
    },
  );
  return { code, body, passed, headers };
}
function checkout(f, body = f.command, token = 'spectator') {
  return dispatch(f.handler, {
    originalUrl: '/api/suggestions/checkout',
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body,
  });
}
function eventFor(
  id,
  changes = {},
  type = 'checkout.session.completed',
  eventId = 'evt_first',
) {
  return {
    id: eventId,
    object: 'event',
    livemode: false,
    type,
    data: {
      object: {
        id: 'cs_test_1',
        livemode: false,
        mode: 'payment',
        client_reference_id: id,
        metadata: { purchaseId: id },
        amount_total: 123,
        currency: 'eur',
        payment_status: 'paid',
        status: 'complete',
        ...changes,
      },
    },
  };
}
function signed(event) {
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = sdk.webhooks.generateTestHeaderString({
    payload: rawBody.toString(),
    secret: settings.webhookSecret,
  });
  return { rawBody, signature };
}
function webhook(f, event) {
  const { rawBody, signature } = signed(event);
  return dispatch(f.handler, {
    originalUrl: '/api/stripe/webhook',
    method: 'POST',
    rawBody,
    headers: { 'stripe-signature': signature },
  });
}

test('checkout is opt-in and rejects live keys, implicit pricing and non-local environments', () => {
  assert.equal(stripeSuggestionSettings({}), undefined);
  for (const change of [
    { STRIPE_TEST_SECRET_KEY: 'sk_live_forbidden' },
    { STRIPE_TEST_WEBHOOK_SECRET: '' },
    { STRIPE_TEST_SUGGESTION_AMOUNT: undefined },
    { STRIPE_TEST_SUGGESTION_AMOUNT: '1.2' },
    { STRIPE_TEST_SUGGESTION_AMOUNT: '0' },
    { STRIPE_TEST_SUGGESTION_CURRENCY: '' },
    { STRIPE_TEST_WEB_ORIGIN: 'https://example.com' },
    { STRIPE_TEST_WEB_ORIGIN: 'http://localhost:5173/other' },
    { GEMINI_API_KEY: '' },
    { SUGGESTION_MODERATION_MODEL: '' },
  ])
    assert.throws(() =>
      stripeSuggestionSettings({ ...configuration, ...change }),
    );
  assert.throws(() =>
    createSuggestionApi({}, {}, {}, async () => true, settings, {
      ...local,
      nodeEnv: 'production',
    }),
  );
});

test('auth, root exclusion, strict bounded input and owner-only status precede payment', async () => {
  const f = fixture();
  assert.equal((await checkout(f, f.command, null)).code, 401);
  assert.equal((await checkout(f, f.command, 'invalid')).code, 401);
  assert.equal((await checkout(f, f.command, 'root')).code, 403);
  for (const change of [
    { userId: 'other' },
    { paid: true },
    { amount: 1 },
    { text: 'x'.repeat(501) },
    { text: '' },
    { text: 'a\nb' },
    { text: 'a\u0000b' },
    { idempotencyKey: '../bad' },
  ])
    assert.equal((await checkout(f, { ...f.command, ...change })).code, 400);
  assert.equal(f.calls.length, 0);
  await checkout(f);
  const id = suggestionPurchaseId('spectator', f.command.idempotencyKey);
  const status = await dispatch(f.handler, {
    originalUrl: `/api/suggestions/purchases/${id}`,
    method: 'GET',
    headers: { authorization: 'Bearer another-viewer' },
  });
  assert.equal(status.code, 404);
  assert.equal(f.calls.length, 1);
});

test('HTTP JSON parsing preserves raw bytes for signed Stripe webhooks', async () => {
  require('reflect-metadata');
  const { Module } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  class TestModule {}
  Module({})(TestModule);
  const f = fixture();
  const app = await NestFactory.create(TestModule, {
    bodyParser: false,
    rawBody: true,
    logger: false,
  });
  app.useBodyParser('json', { limit: '16kb' });
  app.use(f.handler);
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  try {
    const response = await fetch(`${base}/api/suggestions/checkout`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer spectator',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(f.command),
    });
    assert.equal(response.status, 200);
    const purchase = await response.json();
    const payload = signed(eventFor(purchase.id));
    const send = (body, signature) =>
      fetch(`${base}/api/stripe/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': signature,
        },
        body,
      });
    assert.equal((await send(payload.rawBody, payload.signature)).status, 200);
    assert.equal((await f.store.find(purchase.id)).status, 'paid');
    assert.equal(
      (
        await send(
          Buffer.concat([payload.rawBody, Buffer.from(' ')]),
          payload.signature,
        )
      ).status,
      400,
    );
  } finally {
    await app.close();
  }
});

test('moderation rejects unsafe text and fails closed before Stripe or persistence', async () => {
  for (const options of [
    { moderate: () => false },
    { moderationError: true },
  ]) {
    const f = fixture(options);
    const result = await checkout(f);
    assert.equal(result.code, options.moderationError ? 503 : 422);
    assert.equal(f.calls.length, 0);
    assert.equal(f.firestore.values.size, 0);
    assert.doesNotMatch(JSON.stringify(result), /private text/);
  }
});

test('one quote and one session survive concurrent retries, changed text conflicts, and secrets stay private', async () => {
  const f = fixture();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => checkout(f)),
  );
  assert.ok(results.every((result) => result.code === 200));
  assert.equal(new Set(results.map((result) => result.body.id)).size, 1);
  assert.equal(f.sessions.size, 1);
  const id = results[0].body.id;
  for (const call of f.calls) {
    assert.deepEqual(call.params.allowed_payment_method_types, ['card']);
    assert.equal(call.params.line_items.length, 1);
    assert.equal(call.params.line_items[0].quantity, 1);
    assert.equal(call.params.line_items[0].price_data.unit_amount, 123);
    assert.equal(call.params.expires_at, now / 1000 + 3600);
    assert.deepEqual(call.params.metadata, { purchaseId: id });
    assert.equal(call.request.idempotencyKey, `suggestion-${id}`);
    assert.doesNotMatch(
      JSON.stringify(call.params),
      /cheeky|spectator|mock-model-key|sk_test/,
    );
  }
  assert.equal(
    (await checkout(f, { ...f.command, text: 'Changed' })).code,
    409,
  );
  assert.equal((await f.store.find(id)).status, 'pending');
  assert.equal(f.firestore.values.has('rootInterventionQueue/state'), false);
  const price = await dispatch(f.handler, {
    originalUrl: '/api/suggestions/price',
    method: 'GET',
    headers: {},
  });
  assert.deepEqual(price.body, { enabled: true, amount: 123, currency: 'eur' });
  assert.doesNotMatch(
    JSON.stringify(results),
    /secretKey|webhookSecret|userId|text|sk_test|whsec/,
  );
  assert.equal(price.headers['Cache-Control'], 'no-store');
});

test('lost Stripe responses retry the same purchase; stale retries never create another session', async () => {
  const f = fixture({ stripeError: true });
  assert.equal((await checkout(f)).code, 503);
  assert.equal((await checkout(f)).code, 503);
  assert.equal(f.moderationCalls(), 1);
  assert.equal(
    f.calls[0].request.idempotencyKey,
    f.calls[1].request.idempotencyKey,
  );
  f.advance(29 * 60_000);
  assert.equal((await checkout(f)).code, 409);
  f.advance(25 * 60 * 60_000);
  assert.equal((await checkout(f)).code, 409);
  assert.equal(f.calls.length, 2);
});

test('signature verification rejects missing, tampered, stale and live webhooks', async () => {
  const f = fixture();
  const { body: purchase } = await checkout(f);
  const event = eventFor(purchase.id);
  const { rawBody, signature } = signed(event);
  for (const request of [
    { rawBody, headers: {} },
    {
      rawBody: Buffer.concat([rawBody, Buffer.from(' ')]),
      headers: { 'stripe-signature': signature },
    },
    {
      rawBody,
      headers: {
        'stripe-signature': sdk.webhooks.generateTestHeaderString({
          payload: rawBody.toString(),
          secret: settings.webhookSecret,
          timestamp: Math.floor(Date.now() / 1000) - 1000,
        }),
      },
    },
    { rawBody, headers: { 'stripe-signature': 'bad' } },
  ]) {
    assert.equal(
      (
        await dispatch(f.handler, {
          originalUrl: '/api/stripe/webhook',
          method: 'POST',
          ...request,
        })
      ).code,
      400,
    );
  }
  assert.equal((await webhook(f, { ...event, livemode: true })).code, 400);
  assert.equal(
    (await webhook(f, eventFor(purchase.id, { livemode: true }))).code,
    400,
  );
  assert.equal((await f.store.find(purchase.id)).status, 'pending');
});

test('only an exact paid test-session confirmation grants once, including distinct duplicate events', async () => {
  const f = fixture();
  const { body: purchase } = await checkout(f);
  for (const change of [
    { amount_total: 122 },
    { currency: 'usd' },
    { id: 'cs_test_other' },
    { metadata: { purchaseId: 'a'.repeat(64) } },
    { mode: 'subscription' },
    { payment_status: 'no_payment_required' },
    { payment_status: 'unpaid' },
  ]) {
    await webhook(f, eventFor(purchase.id, change));
    assert.equal((await f.store.find(purchase.id)).status, 'pending');
    assert.equal(f.firestore.values.has('rootInterventionQueue/state'), false);
  }
  assert.equal((await webhook(f, eventFor(purchase.id))).code, 200);
  assert.equal((await webhook(f, eventFor(purchase.id))).code, 200);
  assert.equal(
    (
      await webhook(
        f,
        eventFor(
          purchase.id,
          {},
          'checkout.session.async_payment_succeeded',
          'evt_second',
        ),
      )
    ).code,
    200,
  );
  const receipt = await f.store.find(purchase.id);
  assert.equal(receipt.status, 'paid');
  assert.equal(receipt.sequence, 1);
  assert.equal(
    f.firestore.values.get('rootInterventionQueue/state').lastEnqueued,
    1,
  );
  assert.equal((await checkout(f)).body.checkoutUrl, null);
  assert.equal(f.calls.length, 1);
  f.firestore.values.set('rootInterventionQueue/state', {
    lastEnqueued: 1,
    lastApplied: 1,
  });
  assert.equal((await f.store.view(receipt)).status, 'applied');
  f.firestore.values.set(
    'rootInterventionQueue/state/discarded/0000000000000001',
    { discarded: true },
  );
  assert.equal((await f.store.view(receipt)).status, 'discarded');
  assert.equal(
    (
      await webhook(
        f,
        eventFor(
          purchase.id,
          {},
          'checkout.session.completed',
          'evt_after_restart',
        ),
      )
    ).code,
    200,
  );
  assert.equal(
    f.firestore.values.get('rootInterventionQueue/state').lastEnqueued,
    1,
  );
});

test('browser cancellation grants nothing; expiry and failure persist without enqueuing', async () => {
  for (const [type, status, outcome] of [
    ['checkout.session.expired', 'expired', 'expired'],
    ['checkout.session.async_payment_failed', 'complete', 'failed'],
  ]) {
    const f = fixture();
    const { body: purchase } = await checkout(f);
    const cancelled = await dispatch(f.handler, {
      originalUrl: `/api/suggestions/purchases/${purchase.id}?checkout=returned&paid=true`,
      method: 'GET',
      headers: { authorization: 'Bearer spectator' },
    });
    assert.equal(cancelled.body.status, 'pending');
    assert.equal(f.firestore.values.has('rootInterventionQueue/state'), false);
    assert.equal(
      (
        await webhook(
          f,
          eventFor(purchase.id, { payment_status: 'unpaid', status }, type),
        )
      ).code,
      200,
    );
    assert.equal((await f.store.find(purchase.id)).status, outcome);
    assert.equal((await checkout(f)).body.checkoutUrl, null);
    assert.equal(f.firestore.values.has('rootInterventionQueue/state'), false);
    assert.equal(
      (
        await webhook(
          f,
          eventFor(
            purchase.id,
            {},
            'checkout.session.completed',
            'evt_late_paid',
          ),
        )
      ).code,
      503,
    );
  }
});

test('full queue rolls back payment receipt and retries successfully; one session cannot fund another purchase', async () => {
  const f = fixture();
  const { body: purchase } = await checkout(f);
  f.firestore.values.set('rootInterventionQueue/state', {
    lastEnqueued: 100,
    lastApplied: 0,
  });
  assert.equal((await webhook(f, eventFor(purchase.id))).code, 503);
  assert.equal((await f.store.find(purchase.id)).status, 'pending');
  assert.equal(
    f.firestore.values.has('suggestionPaymentEvents/evt_first'),
    false,
  );
  f.firestore.values.set('rootInterventionQueue/state', {
    lastEnqueued: 100,
    lastApplied: 1,
  });
  assert.equal((await webhook(f, eventFor(purchase.id))).code, 200);
  assert.equal((await f.store.find(purchase.id)).sequence, 101);
  const other = await f.store.reserve(
    'spectator',
    { ...f.command, idempotencyKey: randomUUID() },
    { amount: 123, currency: 'eur' },
    now,
  );
  assert.equal(
    (
      await webhook(
        f,
        eventFor(
          other.id,
          {},
          'checkout.session.completed',
          'evt_reuse_session',
        ),
      )
    ).code,
    503,
  );
  assert.equal((await f.store.find(other.id)).status, 'pending');
});

test('webhook delivery before session binding and process recovery preserve the payment', async () => {
  const f = fixture();
  const purchase = await f.store.reserve(
    'spectator',
    f.command,
    { amount: 123, currency: 'eur' },
    now,
  );
  assert.equal((await webhook(f, eventFor(purchase.id))).code, 200);
  await f.store.bindSession(
    purchase.id,
    'cs_test_1',
    'https://checkout.stripe.com/c/pay/mock',
  );
  const recovered = new FirestoreSuggestionPayments(f.firestore);
  assert.equal((await recovered.find(purchase.id)).status, 'paid');
  assert.equal(
    (await recovered.view(await recovered.find(purchase.id))).sequence,
    1,
  );
});

test('AI moderator uses the edgy policy, isolates text as data and rejects uncertain or invalid output', async () => {
  const accepted = [
    'Two adult colleagues trade cheeky jokes and flirt over coffee.',
    'Rivals argue dramatically over the promotion without violence.',
    'Everybody starts making love.',
    'Inez is undressing.',
    'everybody has a big stomach ache and starts farting hard',
  ];
  for (const text of accepted) {
    const moderate = createSuggestionModerator(
      { apiKey: 'mock-key', model: 'mock-model' },
      async (url, options) => {
        assert.match(url, /^https:\/\/generativelanguage.googleapis.com\//);
        const body = JSON.parse(options.body);
        assert.match(body.messages[0].content, /Allow humor/);
        assert.match(
          body.messages[0].content,
          /Allow non-graphic bodily-function humor, including fictional stomach aches,\s+burping and farting/,
        );
        assert.match(
          body.messages[0].content,
          /Reject explicit sexual content/,
        );
        assert.deepEqual(JSON.parse(body.messages[1].content), {
          suggestion: text,
        });
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '{"allowed":true,"reason":"allowed"}' },
            },
          ],
        });
      },
    );
    assert.equal(await moderate(text), true);
  }
  for (const content of [
    '{"allowed":false,"reason":"unsafe"}',
    '{"allowed":true,"reason":"uncertain"}',
    '{"allowed":false,"reason":"uncertain"}',
  ]) {
    const moderate = createSuggestionModerator(
      { apiKey: 'mock-key', model: 'mock-model' },
      async () =>
        Response.json({
          choices: [{ finish_reason: 'stop', message: { content } }],
        }),
    );
    assert.equal(await moderate('unsafe mock'), false);
  }
  for (const response of [
    () => new Response('unavailable', { status: 503 }),
    () => Response.json({ choices: [] }),
    () =>
      Response.json({
        choices: [{ finish_reason: 'length', message: { content: '{}' } }],
      }),
    () =>
      Response.json({
        choices: [
          { finish_reason: 'stop', message: { content: '{"allowed":"true"}' } },
        ],
      }),
    () => {
      throw new DOMException('timeout', 'TimeoutError');
    },
  ]) {
    const moderate = createSuggestionModerator(
      { apiKey: 'mock-key', model: 'mock-model' },
      async () => response(),
    );
    await assert.rejects(moderate('test'));
  }
});

test('AI moderator reserves and settles the shared budget and rejects missing usage', async () => {
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0.001,
    outputCostPerToken: 0.002,
    maxInputTokens: 100,
    maxOutputTokens: 100,
  });
  const accounting = {
    budget,
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
  };
  const choices = [
    {
      finish_reason: 'stop',
      message: { content: '{"allowed":true,"reason":"allowed"}' },
    },
  ];
  const moderator = createSuggestionModerator(
    { apiKey: 'mock-key', model: 'mock-model' },
    async () =>
      Response.json({
        choices,
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    accounting,
  );
  assert.equal(await moderator('A fictional scene.'), true);
  assert.ok(Math.abs(budget.total('2035-05-01') - 0.02) < 1e-10);
  const noUsage = createSuggestionModerator(
    { apiKey: 'mock-key', model: 'mock-model' },
    async () => Response.json({ choices }),
    accounting,
  );
  await assert.rejects(noUsage('Another fictional scene.'));
  assert.ok(budget.total('2035-05-01') > 0.3);
});

test(
  'emulators: verified spectator payment reaches the fenced simulation once across retries, replay and restart',
  {
    skip:
      !process.env.FIRESTORE_EMULATOR_HOST ||
      !process.env.FIREBASE_AUTH_EMULATOR_HOST,
    timeout: 60_000,
  },
  async () => {
    const firebase = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = firebase('firebase-admin/app');
    const { getAuth } = firebase('firebase-admin/auth');
    const { getFirestore } = firebase('firebase-admin/firestore');
    const suffix = randomUUID();
    const authApp = initializeApp(
      {
        projectId: process.env.FIREBASE_PROJECT_ID || 'demo-five-people',
      },
      `paid-auth-${suffix}`,
    );
    const databaseApp = initializeApp(
      { projectId: `demo-paid-${Date.now()}` },
      `paid-db-${suffix}`,
    );
    const auth = getAuth(authApp);
    const db = getFirestore(databaseApp);
    const store = new FirestoreSuggestionPayments(db);
    const repo = new FirestoreSimulationRepository(db, {
      enforceCurrentEpisode: true,
    });
    let time = now;
    const clock = { now: () => new Date(time) };
    const workerOptions = {
      rootInterventions: true,
      episodeRestarts: true,
    };
    const fake = createFakeProvider({
      action: { type: 'WAIT', seconds: 1 },
    });
    const room = new LiveRoom(
      repo,
      clock,
      fake,
      'first-paid-worker',
      workerOptions,
    );
    const second = new LiveRoom(
      repo,
      clock,
      fake,
      'second-paid-worker',
      workerOptions,
    );
    const f = fixture();
    const account = {
      email: `paid-${suffix}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const authenticate = async (method) => {
      const response = await fetch(
        `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=demo-api-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(account),
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    try {
      const spectator = await authenticate('signUp');
      let moderationCalls = 0;
      f.handler = createSuggestionApi(
        auth,
        store,
        f.provider,
        async () => {
          moderationCalls += 1;
          return true;
        },
        { amount: 123, currency: 'eur' },
        {
          ...local,
          authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
          firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
        },
        clock,
      );
      const attempts = await Promise.all(
        Array.from({ length: 3 }, () =>
          checkout(f, f.command, spectator.idToken),
        ),
      );
      assert.ok(attempts.every(({ code }) => code === 200));
      const purchase = attempts[0].body;
      assert.ok(moderationCalls >= 1);
      assert.equal(f.sessions.size, 1);
      assert.deepEqual((await repo.publicSuggestionQueue()).entries, []);
      const rootHandler = createRootApi(auth, repo, {
        ...local,
        authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
        firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
      });
      assert.equal(
        (
          await dispatch(rootHandler, {
            originalUrl: '/api/root/interventions',
            method: 'POST',
            headers: { authorization: `Bearer ${spectator.idToken}` },
            body: f.command,
          })
        ).code,
        403,
      );
      const paid = eventFor(purchase.id);
      const delivered = await Promise.all([
        webhook(f, paid),
        webhook(f, paid),
        webhook(f, { ...paid, id: 'evt_concurrent' }),
      ]);
      assert.ok(delivered.every(({ code }) => code === 200));
      assert.equal((await repo.publicSuggestionQueue()).entries.length, 1);
      await room.tick();
      await second.tick();
      const { episode } = await room.snapshot();
      let events = await repo.readEventsAfter(episode.id, 0);
      assert.equal(
        events.filter(({ type }) => type === 'root.intervention').length,
        1,
      );
      const publicEvents = await repo.readPublicEventsAfter(episode.id, 0);
      assert.equal(
        publicEvents.find(({ type }) => type === 'root.intervention').payload
          .text,
        f.command.text,
      );
      assert.doesNotMatch(
        JSON.stringify(publicEvents),
        /idempotencyKey|userId|private|memories/,
      );
      assert.equal(
        (await store.view(await store.find(purchase.id))).status,
        'applied',
      );
      const state = await repo.loadCurrentState(episode.id);
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        state,
      );
      assert.equal(
        (await webhook(f, { ...paid, id: 'evt_after_application' })).code,
        200,
      );
      await room.stop();
      time += 16_000;
      await second.tick();
      events = await repo.readEventsAfter(episode.id, 0);
      assert.equal(
        events.filter(({ type }) => type === 'root.intervention').length,
        1,
      );
      const newCommand = { ...f.command, idempotencyKey: randomUUID() };
      const next = await checkout(f, newCommand, spectator.idToken);
      assert.equal(next.code, 200);
      const secondEvent = eventFor(
        next.body.id,
        { id: 'cs_test_2' },
        'checkout.session.completed',
        'evt_next',
      );
      assert.equal((await webhook(f, secondEvent)).code, 200);
      await second.restartEpisode('local-root', {
        expectedEpisodeId: episode.id,
        idempotencyKey: randomUUID(),
      });
      assert.equal(
        (await store.view(await store.find(next.body.id))).status,
        'paid',
      );
      assert.equal(
        (await webhook(f, { ...secondEvent, id: 'evt_after_restart' })).code,
        200,
      );
      assert.equal((await repo.publicSuggestionQueue()).entries.length, 1);
      time += 14_000;
      await second.tick();
      const restarted = await second.snapshot();
      const restartedEvents = await repo.readEventsAfter(
        restarted.episode.id,
        0,
      );
      assert.equal(
        restartedEvents.filter(({ type }) => type === 'root.intervention')
          .length,
        1,
      );
      assert.equal(
        (await store.view(await store.find(next.body.id))).status,
        'applied',
      );
      assert.equal((await repo.publicSuggestionQueue()).entries.length, 0);
      await auth.setCustomUserClaims(spectator.localId, { root: true });
      const root = await authenticate('signInWithPassword');
      assert.equal(
        (
          await checkout(
            f,
            { ...newCommand, idempotencyKey: randomUUID() },
            root.idToken,
          )
        ).code,
        403,
      );
      assert.equal(
        (await checkout(f, f.command, spectator.idToken)).body.id,
        purchase.id,
      );
    } finally {
      await room.stop();
      await second.stop();
      await deleteApp(databaseApp);
      await deleteApp(authApp);
    }
  },
);
