import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  createLiveStripeWalletProvider,
  liveWalletSettings,
} from '../apps/api/src/live-stripe-wallet.ts';
import { createProductionServer } from '../apps/api/src/production-server.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import { toPublicSnapshot } from '../packages/contracts/src/index.ts';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
  INITIAL_SPECTATOR_CREDITS,
} from '../packages/database/src/index.ts';
import { reversedCredits } from '../packages/database/src/payment-adjustment.ts';
import { applyRootIntervention } from '../packages/world-engine/src/index.ts';

const require = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const Stripe = require('stripe');
const sdk = new Stripe('sk_test_mock');
const dbRequire = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
);
const { initializeApp, deleteApp } = dbRequire('firebase-admin/app');
const { getFirestore } = dbRequire('firebase-admin/firestore');
const integration = 'five-people-wallet-live';
// All credentials, offers and tax codes in this file are inert test fixtures.
const env = {
  NODE_ENV: 'production',
  STRIPE_LIVE_ENABLED: 'true',
  STRIPE_TEST_ENABLED: 'false',
  STRIPE_LIVE_SECRET_KEY: 'rk_live_fixture',
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_fixture',
  STRIPE_LIVE_TOPUP_PACKS: '[{"id":"one","credits":1,"amount":100}]',
  STRIPE_LIVE_TOPUP_CURRENCY: 'eur',
  SUGGESTION_CREDIT_COST: '1',
  STRIPE_LIVE_COMMERCIAL_READY: 'true',
  STRIPE_LIVE_TAX_CODE: 'txcd_12345678',
  STRIPE_LIVE_TOPUPS_ENABLED: 'true',
  STRIPE_LIVE_SUGGESTIONS_ENABLED: 'true',
  LIVE_WEB_ORIGIN: 'https://example.test',
  LIVE_TERMS_URL: 'https://example.test/terms/',
  LIVE_PRIVACY_URL: 'https://example.test/privacy/',
  LIVE_SUPPORT_URL: 'https://example.test/support/',
};
const settings = liveWalletSettings(env);
const clock = { now: () => new Date('2035-05-01T12:00:00Z') };
const id = 'a'.repeat(64);
const session = (topUpId = id) => ({
  id: `cs_live_${topUpId}`,
  livemode: true,
  mode: 'payment',
  client_reference_id: topUpId,
  metadata: { topUpId, integration },
  amount_total: 100,
  currency: 'eur',
  payment_status: 'paid',
  status: 'complete',
  payment_intent: 'pi_fixture',
});
const event = (object, type = 'checkout.session.completed') => ({
  id: `evt_${randomUUID().replaceAll('-', '')}`,
  livemode: true,
  type,
  data: { object },
});
function signed(payload) {
  const body = Buffer.from(JSON.stringify(payload));
  return {
    body,
    signature: sdk.webhooks.generateTestHeaderString({
      payload: body.toString(),
      secret: settings.webhookSecret,
    }),
  };
}
async function* list(values) {
  yield* values;
}

test('live wallet configuration fails closed and never enables in an emulator', () => {
  assert.equal(liveWalletSettings({}), undefined);
  assert.equal(liveWalletSettings({ STRIPE_LIVE_ENABLED: 'false' }), undefined);
  assert.equal(settings.config.mode, 'live');
  for (const bad of [
    { NODE_ENV: 'development' },
    { STRIPE_LIVE_ENABLED: 'yes' },
    { STRIPE_TEST_ENABLED: 'true' },
    { FIRESTORE_EMULATOR_HOST: 'localhost:8080' },
    { FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' },
    { STRIPE_LIVE_COMMERCIAL_READY: 'false' },
    { STRIPE_LIVE_SECRET_KEY: 'sk_live_fixture' },
    { STRIPE_LIVE_TOPUP_PACKS: '[]' },
    { STRIPE_LIVE_TOPUPS_ENABLED: undefined },
    { STRIPE_LIVE_SUGGESTIONS_ENABLED: 'yes' },
    { STRIPE_LIVE_TAX_CODE: '' },
    { LIVE_TERMS_URL: 'http://example.test/terms/' },
    { LIVE_WEB_ORIGIN: 'https://example.test/path' },
  ])
    assert.throws(() => liveWalletSettings({ ...env, ...bad }));
});

test('cumulative credit reversals use exact rounding and cap overlapping principal losses', () => {
  assert.equal(reversedCredits(1, 100, { refunded: 50, lost: 0 }), 1);
  assert.equal(reversedCredits(3, 300, { refunded: 100, lost: 0 }), 1);
  assert.equal(reversedCredits(3, 300, { refunded: 101, lost: 0 }), 2);
  assert.equal(reversedCredits(3, 300, { refunded: 100, lost: 300 }), 3);
  assert.equal(reversedCredits(3, 300, { refunded: 0, lost: 0 }), 0);
  assert.equal(
    reversedCredits(1_000_000_000, 99_999_999, { refunded: 1, lost: 0 }),
    11,
  );
  assert.throws(() => reversedCredits(1, 0, { refunded: 1, lost: 0 }));
  assert.throws(() => reversedCredits(1, 100, { refunded: -1, lost: 0 }));
});

test('live Checkout retries use identical parameters and verified events remain mode isolated', async () => {
  const calls = [];
  const provider = createLiveStripeWalletProvider(
    settings,
    {},
    {
      webhooks: sdk.webhooks,
      checkout: {
        sessions: {
          async create(params, options) {
            calls.push({ params, options });
            return {
              id: 'cs_live_fixture',
              livemode: true,
              url: 'https://checkout.stripe.com/c/pay/fixture',
            };
          },
        },
      },
    },
    clock,
  );
  const topUp = {
    id,
    credits: 1,
    amount: 100,
    currency: 'eur',
    createdAt: clock.now().getTime(),
  };
  await provider.create(topUp);
  await provider.create(topUp);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(
    calls[0].params.line_items[0].price_data.tax_behavior,
    'inclusive',
  );
  assert.equal(calls[0].params.automatic_tax.enabled, true);
  assert.equal('payment_method_types' in calls[0].params, false);
  assert.match(
    calls[0].params.integration_identifier,
    /^five-people-[a-z]{8}$/,
  );
  assert.equal(
    calls[0].params.payment_intent_data.metadata.integration,
    integration,
  );
  const good = signed(event(session()));
  assert.equal(provider.verify(good.body, good.signature).mode, 'live');
  const unpaid = signed(event({ ...session(), payment_status: 'unpaid' }));
  assert.equal(provider.verify(unpaid.body, unpaid.signature), undefined);
  const unrelated = signed(event({ ...session(), metadata: {} }));
  assert.equal(provider.verify(unrelated.body, unrelated.signature), undefined);
  const wrongMode = signed({ ...event(session()), livemode: false });
  assert.throws(() => provider.verify(wrongMode.body, wrongMode.signature));
  assert.throws(() => provider.verify(Buffer.from('{}'), good.signature));
});

test('financial reconciliation ignores unrelated payments, uses current cumulative state and releases its lease', async () => {
  const calls = [];
  let owned = true;
  let boundIntent = 'pi_fixture';
  const intent = {
    id: 'pi_fixture',
    livemode: true,
    status: 'succeeded',
    latest_charge: 'ch_fixture',
    get metadata() {
      return owned ? { topUpId: id, integration } : {};
    },
  };
  const provider = createLiveStripeWalletProvider(
    settings,
    {
      async findTopUp() {
        return { amount: 100, currency: 'eur', sessionId: session().id };
      },
      async claimReconciliation(...args) {
        calls.push(['claim', ...args]);
      },
      async releaseReconciliation(...args) {
        calls.push(['release', ...args]);
      },
      async reconcile(...args) {
        calls.push(['reconcile', ...args]);
      },
    },
    {
      checkout: {
        sessions: {
          async retrieve() {
            return { ...session(), payment_intent: boundIntent };
          },
        },
      },
      charges: {
        async retrieve() {
          return {
            id: 'ch_fixture',
            livemode: true,
            payment_intent: 'pi_fixture',
            amount: 100,
            currency: 'eur',
          };
        },
      },
      paymentIntents: {
        async retrieve() {
          return intent;
        },
      },
      refunds: {
        list() {
          return list([
            { amount: 30, currency: 'eur', status: 'succeeded' },
            { amount: 40, currency: 'eur', status: 'pending' },
            { amount: 10, currency: 'eur', status: 'failed' },
          ]);
        },
      },
      disputes: {
        list() {
          return list([
            { amount: 10, currency: 'eur', status: 'lost' },
            { amount: 50, currency: 'eur', status: 'needs_response' },
            { amount: 20, currency: 'eur', status: 'won' },
          ]);
        },
      },
    },
    clock,
  );
  await provider.reconcile({
    kind: 'financial',
    eventId: 'evt_fixture',
    chargeId: 'ch_fixture',
  });
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ['claim', 'reconcile', 'release'],
  );
  assert.deepEqual(calls[1][3], { refunded: 30, lost: 10 });
  assert.equal(calls[0][2], calls[2][2]);
  owned = false;
  await provider.reconcile({
    kind: 'financial',
    eventId: 'evt_other',
    chargeId: 'ch_fixture',
  });
  assert.equal(calls.length, 3);
  owned = true;
  boundIntent = 'pi_different_purchase';
  await assert.rejects(
    provider.reconcile({
      kind: 'financial',
      eventId: 'evt_wrong_purchase',
      chargeId: 'ch_fixture',
    }),
    /bound Checkout/,
  );
  assert.equal(calls.length, 3);
});

test('recovery finds unbound paid sessions without a browser or webhook delivery', async () => {
  const confirmations = [];
  let cursor;
  const provider = createLiveStripeWalletProvider(
    settings,
    {
      async reconciliationBatch() {
        return [{ id, sessionId: null, createdAt: clock.now().getTime() }];
      },
      async advanceReconciliation(value) {
        cursor = value;
      },
      async confirmTopUp(value) {
        confirmations.push(value);
      },
      async findTopUp() {
        return { amount: 100, currency: 'eur', sessionId: session().id };
      },
      async claimReconciliation() {},
      async releaseReconciliation() {},
      async reconcile() {},
    },
    {
      checkout: {
        sessions: {
          list() {
            return list([session()]);
          },
          async retrieve() {
            return session();
          },
        },
      },
      paymentIntents: {
        async retrieve() {
          return {
            id: 'pi_fixture',
            livemode: true,
            status: 'succeeded',
            latest_charge: 'ch_fixture',
            metadata: { integration, topUpId: id },
          };
        },
      },
      charges: {
        async retrieve() {
          return {
            id: 'ch_fixture',
            livemode: true,
            payment_intent: 'pi_fixture',
            amount: 100,
            currency: 'eur',
          };
        },
      },
      refunds: {
        list() {
          return list([]);
        },
      },
      disputes: {
        list() {
          return list([]);
        },
      },
    },
    clock,
  );
  await provider.recover();
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0].eventId, /^reconciliation_/);
  assert.equal(confirmations[0].outcome, 'paid');
  assert.equal(cursor, id);
});

const emulator = {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 120_000,
};

test('live initial grants are limited to the approved spectator offer', () => {
  assert.doesNotThrow(
    () =>
      new FirestoreCreditLedger(
        {},
        {
          mode: 'live',
          initialGrant: INITIAL_SPECTATOR_CREDITS,
          initialGrantEligible: async () => true,
        },
      ),
  );
  assert.throws(
    () => new FirestoreCreditLedger({}, { mode: 'live', initialGrant: 3 }),
    /Invalid initial grant/,
  );
  assert.throws(
    () => new FirestoreCreditLedger({}, { initialGrant: 2 }),
    /eligibility check is required/,
  );
});

function fixture() {
  const projectId = `demo-live-wallet-${randomUUID()}`;
  const app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  const ledger = new FirestoreCreditLedger(db, { mode: 'live' });
  const wallet = new FirestoreWallet(db, ledger);
  const repo = new FirestoreSimulationRepository(db, {
    enforceCurrentEpisode: true,
  });
  const now = clock.now();
  async function fund(credits = 1, user = 'viewer') {
    const topUp = await wallet.reserveTopUp(
      user,
      { idempotencyKey: randomUUID(), packId: 'one' },
      { id: 'one', credits, amount: credits * 100 },
      'eur',
      now.getTime(),
    );
    const payment = {
      mode: 'live',
      topUpId: topUp.id,
      sessionId: `cs_live_${topUp.id}`,
      amount: topUp.amount,
      currency: 'eur',
      outcome: 'paid',
      eventId: `evt_${topUp.id}`,
    };
    await wallet.confirmTopUp(payment, now);
    return { topUp, payment };
  }
  async function adjust(topUp, refunded, lost = 0, owner = randomUUID()) {
    await wallet.claimReconciliation(topUp.id, owner, now.getTime());
    try {
      await wallet.reconcile(topUp.id, owner, { refunded, lost }, now);
    } finally {
      await wallet.releaseReconciliation(topUp.id, owner);
    }
  }
  const suggest = () =>
    wallet.submitSuggestion(
      'viewer',
      {
        idempotencyKey: randomUUID(),
        text: 'A fictional surprise.',
      },
      1,
      now.getTime(),
    );
  return { app, db, ledger, wallet, repo, fund, adjust, suggest, now };
}

test(
  'episode restart releases unintroduced suggestions but keeps captured credits for applied suggestions',
  emulator,
  async () => {
    const f = fixture();
    const room = new LiveRoom(
      f.repo,
      clock,
      createFakeProvider(),
      'restart-wallet',
      {
        rootInterventions: true,
        episodeRestarts: true,
      },
    );
    try {
      await f.fund(2);
      const applied = await f.suggest();
      const pending = await f.suggest();
      await room.tick();
      const old = await room.currentEpisode();
      const request = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      };
      await room.restartEpisode('root', request);
      await f.wallet.settlePending(100, f.now);
      assert.equal(
        (await f.wallet.findSuggestion(applied.id)).outcome,
        'applied',
      );
      assert.equal(
        (await f.wallet.findSuggestion(pending.id)).outcome,
        'released',
      );
      const balance = await f.wallet.balance('viewer');
      assert.equal(balance.availableCredits, 1);
      assert.equal(balance.reservedCredits, 0);
      assert.equal(
        (await f.repo.publicSuggestionQueue()).followThrough[0].status,
        'discarded',
      );
      assert.deepEqual((await f.repo.publicSuggestionQueue()).entries, []);
      assert.equal(
        (await room.restartEpisode('root', request)).duplicate,
        true,
      );
      await f.wallet.settlePending(100, f.now);
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 1);
    } finally {
      await room.stop();
      await deleteApp(f.app);
    }
  },
);

test(
  'new live credit accounts receive two credits once and can spend them on suggestions',
  emulator,
  async () => {
    const f = fixture();
    try {
      await f.ledger.getOrCreateAccount('existing', f.now);
      const ledger = new FirestoreCreditLedger(f.db, {
        mode: 'live',
        initialGrant: INITIAL_SPECTATOR_CREDITS,
        initialGrantEligible: async () => true,
      });
      const wallet = new FirestoreWallet(f.db, ledger);
      const balances = await Promise.all(
        Array.from({ length: 5 }, () =>
          ledger.getOrCreateAccount('new-viewer', f.now),
        ),
      );
      assert.deepEqual(
        balances.map((balance) => balance.availableCredits),
        [2, 2, 2, 2, 2],
      );
      assert.equal((await ledger.history('new-viewer')).length, 1);
      assert.equal((await ledger.history('new-viewer'))[0].kind, 'grant');
      assert.equal(
        (await ledger.getOrCreateAccount('existing', f.now)).availableCredits,
        0,
      );
      const testLedger = new FirestoreCreditLedger(f.db);
      assert.equal(
        (await testLedger.getOrCreateAccount('new-viewer', f.now))
          .availableCredits,
        0,
      );

      const suggest = () =>
        wallet.submitSuggestion(
          'new-viewer',
          { idempotencyKey: randomUUID(), text: 'A fictional surprise.' },
          1,
          f.now.getTime(),
        );
      await suggest();
      await suggest();
      await assert.rejects(suggest(), /Insufficient/);
      const balance = await wallet.balance('new-viewer');
      assert.equal(balance.availableCredits, 0);
      assert.equal(balance.reservedCredits, 2);
      assert.equal((await ledger.history('new-viewer')).length, 3);
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'ineligible accounts can buy credits and lookup failures do not create accounts',
  emulator,
  async () => {
    const f = fixture();
    try {
      const ledger = new FirestoreCreditLedger(f.db, {
        mode: 'live',
        initialGrant: INITIAL_SPECTATOR_CREDITS,
        initialGrantEligible: async () => false,
      });
      const wallet = new FirestoreWallet(f.db, ledger);
      assert.equal((await wallet.balance('alias')).availableCredits, 0);
      const topUp = await wallet.reserveTopUp(
        'alias',
        { idempotencyKey: randomUUID(), packId: 'one' },
        { id: 'one', credits: 1, amount: 100 },
        'eur',
        f.now.getTime(),
      );
      await wallet.confirmTopUp(
        {
          mode: 'live',
          topUpId: topUp.id,
          sessionId: `cs_live_${topUp.id}`,
          amount: 100,
          currency: 'eur',
          outcome: 'paid',
          eventId: `evt_${topUp.id}`,
        },
        f.now,
      );
      assert.equal((await wallet.balance('alias')).availableCredits, 1);
      assert.deepEqual(
        (await ledger.history('alias')).map((entry) => entry.kind),
        ['topup'],
      );

      const unavailableLedger = new FirestoreCreditLedger(f.db, {
        mode: 'live',
        initialGrant: INITIAL_SPECTATOR_CREDITS,
        initialGrantEligible: async () => {
          throw new Error('Firebase unavailable');
        },
      });
      assert.equal(
        (await unavailableLedger.getOrCreateAccount('alias')).availableCredits,
        1,
      );
      await assert.rejects(
        unavailableLedger.getOrCreateAccount('lookup-failed'),
        /Firebase unavailable/,
      );
      assert.equal(
        (await unavailableLedger.accountRef('lookup-failed').get()).exists,
        false,
      );
      const recoveredLedger = new FirestoreCreditLedger(f.db, {
        mode: 'live',
        initialGrant: INITIAL_SPECTATOR_CREDITS,
        initialGrantEligible: async () => true,
      });
      assert.equal(
        (await recoveredLedger.getOrCreateAccount('lookup-failed'))
          .availableCredits,
        2,
      );
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'live refunds cancel newest holds atomically, remain idempotent and do not restore cancelled suggestions',
  emulator,
  async () => {
    const f = fixture();
    try {
      const { topUp } = await f.fund(3);
      const queued = [];
      for (let i = 0; i < 3; i++) queued.push(await f.suggest());
      await f.adjust(topUp, 101);
      await f.adjust(topUp, 101);
      const current = await f.wallet.balance('viewer');
      assert.equal(current.availableCredits, 0);
      assert.equal(current.reservedCredits, 1);
      assert.equal(current.creditDeficit, 0);
      assert.deepEqual(
        (await f.repo.publicSuggestionQueue()).entries.map(
          (entry) => entry.sequence,
        ),
        [1],
      );
      assert.equal(
        (await f.wallet.findSuggestion(queued[2].id)).outcome,
        'released',
      );
      await f.adjust(topUp, 0);
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 2);
      assert.equal(
        (await f.wallet.findSuggestion(queued[2].id)).outcome,
        'released',
      );
      assert.equal(
        (await f.repo.nextRootIntervention(f.now.getTime())).sequence,
        1,
      );
      const queue = f.db.collection('rootInterventionQueue').doc('state');
      await queue.update({ lastApplied: 1 });
      assert.equal(
        await f.repo.nextRootIntervention(f.now.getTime()),
        undefined,
      );
      assert.equal((await queue.get()).data().lastApplied, 3);
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'a full 100-entry queue can be reversed within one bounded Firestore transaction',
  emulator,
  async () => {
    const f = fixture();
    try {
      const { topUp } = await f.fund(100);
      for (let i = 0; i < 100; i++) await f.suggest();
      await f.adjust(topUp, 10000);
      assert.equal((await f.wallet.balance('viewer')).reservedCredits, 0);
      assert.equal((await f.repo.publicSuggestionQueue()).entries.length, 0);
      assert.equal(
        await f.repo.nextRootIntervention(f.now.getTime()),
        undefined,
      );
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'spent credits become a deficit, voluntary payments clear it, and live balances never import test credit',
  emulator,
  async () => {
    const f = fixture();
    try {
      const testLedger = new FirestoreCreditLedger(f.db, {
        initialGrant: 20,
        initialGrantEligible: async () => true,
      });
      assert.equal(
        (await testLedger.getOrCreateAccount('viewer')).availableCredits,
        20,
      );
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 0);
      const { topUp, payment } = await f.fund(2);
      const suggestion = await f.suggest();
      await f.db
        .collection('rootInterventionQueue')
        .doc('state')
        .update({ lastApplied: suggestion.sequence });
      await f.wallet.settlePending(100, f.now);
      await f.adjust(topUp, 200);
      assert.equal((await f.wallet.balance('viewer')).creditDeficit, 1);
      await assert.rejects(f.suggest(), /Insufficient/);
      await f.wallet.confirmTopUp(
        { ...payment, eventId: 'evt_late_failure', outcome: 'failed' },
        f.now,
      );
      await f.wallet.confirmTopUp(
        { ...payment, eventId: 'evt_duplicate_success' },
        f.now,
      );
      assert.equal((await f.wallet.findTopUp(topUp.id)).status, 'paid');
      assert.equal((await f.wallet.balance('viewer')).creditDeficit, 1);
      await f.fund(2);
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 1);
      assert.equal((await f.wallet.balance('viewer')).creditDeficit, 0);
      await assert.rejects(
        f.ledger.hold('viewer', {
          idempotencyKey: randomUUID(),
          reservationId: 'bypass',
          amount: 1,
        }),
      );
      await assert.rejects(
        f.wallet.confirmTopUp({ ...payment, mode: 'test' }, f.now),
      );
      assert.equal(
        (await testLedger.getOrCreateAccount('viewer')).availableCredits,
        20,
      );
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'expired payment success and reconciliation fencing survive reordered processing',
  emulator,
  async () => {
    const f = fixture();
    try {
      const { topUp, payment } = await f.fund();
      await f.wallet.claimReconciliation(topUp.id, 'stale', f.now.getTime());
      await assert.rejects(
        f.wallet.claimReconciliation(topUp.id, 'racer', f.now.getTime()),
        /already running/,
      );
      const later = new Date(f.now.getTime() + 61_000);
      await f.wallet.claimReconciliation(
        topUp.id,
        'new-owner',
        later.getTime(),
      );
      await assert.rejects(
        f.wallet.reconcile(
          topUp.id,
          'stale',
          { refunded: 100, lost: 0 },
          later,
        ),
        /ownership lost/,
      );
      await f.wallet.releaseReconciliation(topUp.id, 'stale');
      await f.wallet.reconcile(
        topUp.id,
        'new-owner',
        { refunded: 100, lost: 100 },
        later,
      );
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 0);
      const pending = await f.wallet.reserveTopUp(
        'other',
        { idempotencyKey: randomUUID(), packId: 'one' },
        { id: 'one', credits: 1, amount: 100 },
        'eur',
        f.now.getTime(),
      );
      const success = {
        ...payment,
        topUpId: pending.id,
        sessionId: `cs_live_${pending.id}`,
        eventId: 'evt_expire',
        outcome: 'expired',
      };
      await f.wallet.expireUnboundTopUp(pending.id, f.now.getTime());
      assert.equal((await f.wallet.findTopUp(pending.id)).status, 'pending');
      await f.wallet.expireUnboundTopUp(
        pending.id,
        f.now.getTime() + 3_600_000,
      );
      assert.equal((await f.wallet.findTopUp(pending.id)).status, 'expired');
      await f.wallet.confirmTopUp(
        { ...success, eventId: 'evt_delayed_success', outcome: 'paid' },
        new Date(f.now.getTime() + 3_601_000),
      );
      assert.equal((await f.wallet.balance('other')).availableCredits, 1);
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'payment reversal and a preloaded worker intervention cannot both cancel and introduce a suggestion',
  emulator,
  async () => {
    for (const reversalFirst of [true, false]) {
      const f = fixture();
      const room = new LiveRoom(
        f.repo,
        clock,
        createFakeProvider({ action: { type: 'WAIT', seconds: 1 } }),
        'financial-race',
        { rootInterventions: true },
      );
      try {
        await room.tick();
        const { topUp } = await f.fund();
        const suggestion = await f.suggest();
        const queued = await f.repo.nextRootIntervention(f.now.getTime());
        const { episode } = await room.snapshot();
        const world = await f.repo.loadCurrentState(episode.id);
        const intervention = {
          version: 1,
          episodeId: episode.id,
          eventId: `root-${queued.sequence}`,
          sequence: world.sequence + 1,
          occurredAt: f.now.toISOString(),
          type: 'root.intervention',
          payload: { text: queued.text },
        };
        const state = applyRootIntervention(world, intervention);
        const commit = () =>
          f.repo.commitEvent(
            intervention,
            state,
            toPublicSnapshot(state),
            room.lease.fencingToken,
            {},
            f.now.getTime(),
            queued,
          );
        if (reversalFirst) {
          await f.adjust(topUp, 100);
          await assert.rejects(commit(), /cancelled/);
          assert.equal(
            (await f.wallet.findSuggestion(suggestion.id)).outcome,
            'released',
          );
        } else {
          assert.equal(await commit(), true);
          await f.adjust(topUp, 100);
          await f.wallet.settlePending(100, f.now);
          assert.equal(
            (await f.wallet.findSuggestion(suggestion.id)).outcome,
            'applied',
          );
        }
        const current = await f.wallet.balance('viewer');
        assert.equal(current.availableCredits, 0);
        assert.equal(current.reservedCredits, 0);
        assert.equal(current.creditDeficit, reversalFirst ? 0 : 1);
      } finally {
        await room.stop();
        await deleteApp(f.app);
      }
    }
  },
);

test(
  'releases clear an existing deficit before adding spendable credit',
  emulator,
  async () => {
    const f = fixture();
    try {
      const { topUp } = await f.fund();
      const suggestion = await f.suggest();
      const queue = f.db.collection('rootInterventionQueue').doc('state');
      await queue
        .collection('discarded')
        .doc(String(suggestion.sequence).padStart(16, '0'))
        .set({ reason: 'undeliverable' });
      await queue.update({ lastApplied: suggestion.sequence });
      await f.adjust(topUp, 100);
      assert.equal((await f.wallet.balance('viewer')).creditDeficit, 1);
      await f.wallet.settlePending(100, f.now);
      const current = await f.wallet.balance('viewer');
      assert.equal(current.creditDeficit, 0);
      assert.equal(current.availableCredits, 0);
      assert.equal(current.reservedCredits, 0);
    } finally {
      await deleteApp(f.app);
    }
  },
);

test(
  'production HTTP verifies the original signed body and prevents generic live-credit mutations',
  emulator,
  async () => {
    const f = fixture();
    const workerId = randomUUID();
    const repo = new FirestoreSimulationRepository(f.db, {
      enforceCurrentEpisode: true,
      requireViewers: true,
      singleInstanceId: workerId,
    });
    const provider = createLiveStripeWalletProvider(
      settings,
      f.wallet,
      { webhooks: sdk.webhooks },
      clock,
    );
    const server = await createProductionServer({
      repository: repo,
      credits: f.ledger,
      auth: {
        async verifyIdToken(token) {
          return { uid: token };
        },
      },
      settings: createLiveProvider({ LIVE_TICK_MS: '300000' }),
      moderate: async () => true,
      webOrigin: settings.webOrigin,
      clock,
      workerId,
      onOwnershipLost() {
        assert.fail('Unexpected ownership loss');
      },
      wallet: {
        store: f.wallet,
        provider,
        config: settings.config,
        projectId: 'five-people-fixture',
      },
    });
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      const base = `http://127.0.0.1:${port}`;
      const topUp = await f.wallet.reserveTopUp(
        'viewer',
        { idempotencyKey: randomUUID(), packId: 'one' },
        settings.config.packs[0],
        'eur',
        f.now.getTime(),
      );
      const payload = signed(
        event({
          ...session(topUp.id),
          metadata: {
            ...session(topUp.id).metadata,
            extra: 'x'.repeat(20_000),
          },
        }),
      );
      const post = () =>
        fetch(`${base}/api/stripe/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Stripe-Signature': payload.signature,
          },
          body: payload.body,
        });
      assert.equal((await post()).status, 200);
      assert.equal((await post()).status, 200);
      assert.equal((await f.wallet.balance('viewer')).availableCredits, 1);
      const bypass = await fetch(`${base}/api/credits/holds`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer viewer',
        },
        body: JSON.stringify({
          idempotencyKey: randomUUID(),
          reservationId: 'bypass',
          amount: 1,
        }),
      });
      assert.equal(bypass.status, 403);
      const limits = await Promise.all(
        Array.from({ length: 11 }, () =>
          f.wallet.allowRequest('viewer', 'topup', f.now.getTime()),
        ),
      );
      assert.equal(limits.filter(Boolean).length, 10);
    } finally {
      await server.stop();
      await deleteApp(f.app);
    }
  },
);
