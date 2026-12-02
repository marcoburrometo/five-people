import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  createStripeWalletProvider,
  stripeWalletSettings,
} from '../apps/api/src/stripe-wallet.ts';
import { createWalletApi } from '../apps/api/src/wallet-api.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
  walletTopUpId,
} from '../packages/database/src/index.ts';

const require = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const Stripe = require('stripe');
const sdk = new Stripe('sk_test_mock');
const firebase = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const configuration = {
  STRIPE_TEST_ENABLED: 'true',
  STRIPE_TEST_SECRET_KEY: 'sk_test_mock',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_mock',
  STRIPE_TEST_TOPUP_CURRENCY: 'eur',
  // Test-only fixtures; real packs and prices are a product decision.
  STRIPE_TEST_TOPUP_PACKS: JSON.stringify([
    { id: 'small', credits: 5, amount: 111 },
    { id: 'large', credits: 20, amount: 222 },
  ]),
  SUGGESTION_CREDIT_COST: '3',
  STRIPE_TEST_WEB_ORIGIN: 'http://127.0.0.1:5173',
  GEMINI_API_KEY: 'mock-model-key',
  SUGGESTION_MODERATION_MODEL: 'mock-model',
};
const settings = stripeWalletSettings(configuration);
const local = {
  projectId: 'demo-wallet',
  authHost: '127.0.0.1:9199',
  firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
  bindHost: '127.0.0.1',
  nodeEnv: 'test',
};
const emulator = {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 60_000,
};

test('wallet settings require explicit test-only configuration', () => {
  assert.equal(settings.suggestionCost, 3);
  assert.equal(settings.packs.length, 2);
  assert.equal(stripeWalletSettings({}), undefined);
  for (const bad of [
    { SUGGESTION_CREDIT_COST: undefined },
    { STRIPE_TEST_SECRET_KEY: 'sk_live_x' },
    { STRIPE_TEST_TOPUP_PACKS: '[]' },
    {
      STRIPE_TEST_TOPUP_PACKS: JSON.stringify([
        { id: 'a', credits: 1, amount: 1 },
        { id: 'a', credits: 2, amount: 2 },
      ]),
    },
  ])
    assert.throws(() => stripeWalletSettings({ ...configuration, ...bad }));
});

function build(options = {}) {
  const projectId = `demo-wallet-${randomUUID()}`;
  const { initializeApp } = firebase('firebase-admin/app');
  const { getFirestore } = firebase('firebase-admin/firestore');
  const app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  const ledger = new FirestoreCreditLedger(db);
  const wallet = new FirestoreWallet(db, ledger);
  const repo = new FirestoreSimulationRepository(db, {
    enforceCurrentEpisode: true,
  });
  const sessions = new Map();
  const provider = createStripeWalletProvider(settings, {
    webhooks: sdk.webhooks,
    checkout: {
      sessions: {
        async create(_params, request) {
          if (options.stripeError) throw new Error('mock provider error');
          if (!sessions.has(request.idempotencyKey))
            sessions.set(request.idempotencyKey, {
              id: `cs_test_${sessions.size + 1}`,
              url: 'https://checkout.stripe.com/c/pay/mock',
              livemode: false,
            });
          return sessions.get(request.idempotencyKey);
        },
      },
    },
  });
  let moderations = 0;
  let time = Date.parse('2035-05-01T12:00:00Z');
  const clock = { now: () => new Date(time) };
  const handler = createWalletApi(
    {
      async verifyIdToken(token) {
        return { uid: token, root: token === 'root' };
      },
    },
    wallet,
    ledger,
    provider,
    async (text) => {
      moderations += 1;
      if (options.moderationError) throw new Error('mock');
      return !text.includes('forbidden');
    },
    {
      currency: settings.currency,
      packs: settings.packs,
      suggestionCost: settings.suggestionCost,
    },
    local,
    clock,
  );
  return {
    app,
    db,
    ledger,
    wallet,
    repo,
    handler,
    clock,
    sessions,
    moderations: () => moderations,
    advance: (ms) => {
      time += ms;
    },
  };
}

async function dispatch(handler, request) {
  let code = 200;
  let body;
  await handler(
    { method: 'GET', headers: {}, ...request },
    {
      status(value) {
        code = value;
        return this;
      },
      json(value) {
        body = value;
      },
      setHeader() {},
    },
    () => {},
  );
  return { code, body };
}
const call = (f, path, token, body, method = body ? 'POST' : 'GET') =>
  dispatch(f.handler, {
    originalUrl: path,
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body,
  });
function eventFor(topUpId, changes = {}, type, eventId) {
  return {
    id: eventId ?? `evt_${randomUUID().replaceAll('-', '')}`,
    object: 'event',
    livemode: false,
    type: type ?? 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        livemode: false,
        mode: 'payment',
        client_reference_id: topUpId,
        metadata: { topUpId },
        amount_total: 111,
        currency: 'eur',
        payment_status: 'paid',
        status: 'complete',
        ...changes,
      },
    },
  };
}
function webhook(f, event, secret = settings.webhookSecret) {
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = sdk.webhooks.generateTestHeaderString({
    payload: rawBody.toString(),
    secret,
  });
  return dispatch(f.handler, {
    originalUrl: '/api/stripe/webhook',
    method: 'POST',
    rawBody,
    headers: { 'stripe-signature': signature },
  });
}
async function startTopUp(f, user, packId = 'small') {
  const response = await call(f, '/api/wallet/topups', user, {
    idempotencyKey: randomUUID(),
    packId,
  });
  assert.equal(response.code, 200);
  return response.body;
}
const balance = async (f, user) =>
  (await call(f, '/api/wallet', user)).body.balance;
async function fund(f, user) {
  const topUp = await startTopUp(f, user);
  assert.equal(
    (await webhook(f, eventFor(topUp.id, { id: `cs_test_${f.sessions.size}` })))
      .code,
    200,
  );
  return topUp;
}

test(
  'wallet starts empty, top-ups need a signed paid event and credit once',
  emulator,
  async () => {
    const f = build();
    try {
      assert.equal((await call(f, '/api/wallet', '')).code, 401);
      const empty = await balance(f, 'u1');
      assert.equal(empty.availableCredits, 0);
      assert.equal(empty.reservedCredits, 0);
      const topUp = await startTopUp(f, 'u1');
      assert.equal(topUp.status, 'pending');
      const unsigned = eventFor(topUp.id);
      assert.equal(
        (await webhook(f, unsigned, 'whsec_other')).code,
        400,
        'wrong secret',
      );
      assert.equal(
        (await webhook(f, { ...unsigned, livemode: true })).code,
        400,
      );
      for (const changes of [
        { payment_status: 'unpaid' },
        { amount_total: 1 },
        { currency: 'usd' },
      ])
        await webhook(f, eventFor(topUp.id, changes));
      assert.equal((await balance(f, 'u1')).availableCredits, 0);
      const paid = eventFor(topUp.id);
      const results = await Promise.all([
        webhook(f, paid),
        webhook(f, paid),
        webhook(f, eventFor(topUp.id)),
      ]);
      assert.ok(results.every(({ code }) => code === 200));
      assert.equal((await balance(f, 'u1')).availableCredits, 5);
      const view = await call(f, `/api/wallet/topups/${topUp.id}`, 'u1');
      assert.equal(view.body.status, 'paid');
      assert.equal(
        (await call(f, `/api/wallet/topups/${topUp.id}`, 'u2')).code,
        404,
      );
      const history = (await call(f, '/api/wallet', 'u1')).body.transactions;
      assert.equal(history.length, 1);
      assert.equal(history[0].kind, 'topup');
    } finally {
      await f.app.delete?.();
    }
  },
);

test(
  'expired or failed checkouts grant nothing and stripe failures are safe',
  emulator,
  async () => {
    const f = build();
    const failing = build({ stripeError: true });
    try {
      const topUp = await startTopUp(f, 'u1');
      assert.equal(
        (
          await webhook(
            f,
            eventFor(
              topUp.id,
              { status: 'expired', payment_status: 'unpaid' },
              'checkout.session.expired',
            ),
          )
        ).code,
        200,
      );
      assert.equal((await balance(f, 'u1')).availableCredits, 0);
      assert.equal((await webhook(f, eventFor(topUp.id))).code, 503);
      assert.equal((await balance(f, 'u1')).availableCredits, 0);
      const response = await call(failing, '/api/wallet/topups', 'u1', {
        idempotencyKey: randomUUID(),
        packId: 'small',
      });
      assert.equal(response.code, 503);
      assert.doesNotMatch(JSON.stringify(response.body), /mock/);
      assert.equal(
        (
          await call(f, '/api/wallet/topups', 'u1', {
            idempotencyKey: randomUUID(),
            packId: 'unknown',
          })
        ).code,
        400,
      );
    } finally {
      await f.app.delete?.();
      await failing.app.delete?.();
    }
  },
);

test(
  'root users are kept separate from spectator credits',
  emulator,
  async () => {
    const f = build();
    try {
      for (const [path, body] of [
        ['/api/wallet'],
        [
          '/api/wallet/topups',
          { idempotencyKey: randomUUID(), packId: 'small' },
        ],
        [
          '/api/wallet/suggestions',
          { idempotencyKey: randomUUID(), text: 'Hello' },
        ],
      ])
        assert.equal((await call(f, path, 'root', body)).code, 403);
    } finally {
      await f.app.delete?.();
    }
  },
);

test(
  'suggestions need credits, pass moderation, and hold exactly once',
  emulator,
  async () => {
    const f = build();
    try {
      const command = {
        idempotencyKey: randomUUID(),
        text: 'A birthday cake.',
      };
      assert.equal(
        (await call(f, '/api/wallet/suggestions', 'u1', command)).code,
        402,
      );
      assert.equal(f.moderations(), 0, 'no moderation spend without credits');
      await fund(f, 'u1');
      const rejected = await call(f, '/api/wallet/suggestions', 'u1', {
        idempotencyKey: randomUUID(),
        text: 'forbidden',
      });
      assert.equal(rejected.code, 422);
      assert.equal((await balance(f, 'u1')).availableCredits, 5);
      const outage = build({ moderationError: true });
      outage.wallet = f.wallet;
      outage.app.delete?.();
      const attempts = await Promise.all(
        Array.from({ length: 4 }, () =>
          call(f, '/api/wallet/suggestions', 'u1', command),
        ),
      );
      assert.ok(attempts.every(({ code }) => code === 200));
      assert.equal(new Set(attempts.map(({ body }) => body.id)).size, 1);
      assert.equal(attempts[0].body.status, 'queued');
      const after = await balance(f, 'u1');
      assert.equal(after.availableCredits, 2);
      assert.equal(after.reservedCredits, 3);
      assert.equal(
        (
          await call(f, '/api/wallet/suggestions', 'u1', {
            ...command,
            text: 'Different text',
          })
        ).code,
        409,
      );
      const race = await Promise.all(
        Array.from({ length: 3 }, () =>
          call(f, '/api/wallet/suggestions', 'u1', {
            idempotencyKey: randomUUID(),
            text: 'Another one.',
          }),
        ),
      );
      assert.equal(race.filter(({ code }) => code === 200).length, 0);
      assert.ok(race.every(({ code }) => code === 402));
      assert.ok((await balance(f, 'u1')).availableCredits >= 0);
      assert.equal((await f.repo.publicSuggestionQueue()).entries.length, 1);
    } finally {
      await f.app.delete?.();
    }
  },
);

test(
  'moderation outage fails closed without holding credits',
  emulator,
  async () => {
    const f = build({ moderationError: true });
    try {
      await fund(f, 'u1');
      const response = await call(f, '/api/wallet/suggestions', 'u1', {
        idempotencyKey: randomUUID(),
        text: 'Fine text.',
      });
      assert.equal(response.code, 503);
      const current = await balance(f, 'u1');
      assert.equal(current.availableCredits, 5);
      assert.equal(current.reservedCredits, 0);
    } finally {
      await f.app.delete?.();
    }
  },
);

test(
  'applied suggestions capture credits; discarded ones are released',
  emulator,
  async () => {
    const f = build();
    const fake = createFakeProvider({ action: { type: 'WAIT', seconds: 1 } });
    const room = new LiveRoom(f.repo, f.clock, fake, 'wallet-worker', {
      rootInterventions: true,
      episodeRestarts: true,
    });
    try {
      await fund(f, 'u1');
      const first = await call(f, '/api/wallet/suggestions', 'u1', {
        idempotencyKey: randomUUID(),
        text: 'A surprise party.',
      });
      assert.equal(first.code, 200);
      await room.tick();
      f.advance(20_000);
      await room.tick();
      const settled = await call(
        f,
        `/api/wallet/suggestions/${first.body.id}`,
        'u1',
      );
      assert.equal(settled.body.status, 'applied');
      let current = await balance(f, 'u1');
      assert.equal(current.availableCredits, 2);
      assert.equal(current.reservedCredits, 0);
      await fund(f, 'u1');
      const second = await call(f, '/api/wallet/suggestions', 'u1', {
        idempotencyKey: randomUUID(),
        text: 'A power cut.',
      });
      assert.equal(second.code, 200);
      // Nothing in the simulation discards entries today; the wallet still
      // releases a hold if the queue ever marks one undeliverable.
      await f.db
        .collection('rootInterventionQueue')
        .doc('state')
        .collection('discarded')
        .doc(String(second.body.sequence).padStart(16, '0'))
        .set({ sequence: second.body.sequence });
      const released = await f.wallet.settlePending(10, f.clock.now());
      assert.ok(released >= 1);
      const view = await call(
        f,
        `/api/wallet/suggestions/${second.body.id}`,
        'u1',
      );
      assert.equal(view.body.status, 'released');
      current = await balance(f, 'u1');
      assert.equal(current.availableCredits, 7);
      assert.equal(current.reservedCredits, 0);
      const kinds = (await call(f, '/api/wallet', 'u1')).body.transactions.map(
        ({ kind }) => kind,
      );
      for (const kind of [
        'topup',
        'suggestion-hold',
        'suggestion-capture',
        'suggestion-release',
      ])
        assert.ok(kinds.includes(kind), kind);
    } finally {
      await room.stop();
      await f.app.delete?.();
    }
  },
);

test('top-up ids are scoped to the user', () => {
  const key = randomUUID();
  assert.notEqual(walletTopUpId('a', key), walletTopUpId('b', key));
});
