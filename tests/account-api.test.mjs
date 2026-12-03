import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountApi } from '../apps/api/src/account-api.ts';
import { createInitialGrantEligibility } from '../apps/api/src/registration-grant.ts';
import {
  FirestoreCreditLedger,
  FirestoreWallet,
  INITIAL_SPECTATOR_CREDITS,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '../packages/database/src/index.ts';

test('initial grant eligibility uses the authoritative Firebase email', async () => {
  let email;
  const check = createInitialGrantEligibility({
    async getUser(uid) {
      assert.equal(uid, 'verified-user');
      return { email };
    },
  });
  for (const [value, eligible] of [
    ['person@example.test', true],
    ['person+6@gmail.com', false],
    ['person+tag@example.test', false],
    [undefined, false],
    ['invalid-address', false],
    ['@example.test', false],
  ]) {
    email = value;
    assert.equal(await check('verified-user'), eligible);
  }
  const unavailable = createInitialGrantEligibility({
    async getUser() {
      throw new Error('Firebase unavailable');
    },
  });
  await assert.rejects(unavailable('verified-user'), /Firebase unavailable/);
});

function makeHandler() {
  const calls = [];
  const balance = {
    availableCredits: 1000,
    reservedCredits: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const auth = {
    async verifyIdToken(token) {
      if (token !== 'valid-token') throw new Error('invalid token');
      return { uid: 'user-from-token' };
    },
  };
  const ledger = {
    async getOrCreateAccount(userId) {
      calls.push(['account', userId]);
      return balance;
    },
    async hold(userId, command) {
      calls.push(['hold', userId, command]);
      return { balance, duplicate: false };
    },
    async release(userId, reservationId, command) {
      calls.push(['release', userId, reservationId, command]);
      return { balance, duplicate: false };
    },
    async capture(userId, reservationId, command) {
      calls.push(['capture', userId, reservationId, command]);
      return { balance, duplicate: false };
    },
  };
  return { handler: createAccountApi(auth, ledger), calls };
}

async function dispatch(handler, request) {
  let status = 200;
  let body;
  let passedThrough = false;
  await handler(
    request,
    {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
      },
    },
    () => {
      passedThrough = true;
    },
  );
  return { status, body, passedThrough };
}

test('account routes require a verified bearer token', async () => {
  const { handler, calls } = makeHandler();
  const missing = await dispatch(handler, {
    method: 'GET',
    originalUrl: '/api/account',
    headers: {},
  });
  const invalid = await dispatch(handler, {
    method: 'GET',
    originalUrl: '/api/account',
    headers: { authorization: 'Bearer invalid-token' },
  });
  assert.equal(missing.status, 401);
  assert.equal(invalid.status, 401);
  assert.equal(calls.length, 0);
});

test('root controls are exposed only for verified root claims when enabled', async () => {
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'user', root: token === 'root' };
    },
  };
  const ledger = { getOrCreateAccount: async () => ({}) };
  const request = (token) => ({
    method: 'GET',
    originalUrl: '/api/account',
    headers: { authorization: `Bearer ${token}` },
  });
  const enabled = createAccountApi(auth, ledger, true);
  assert.equal((await dispatch(enabled, request('root'))).body.isRoot, true);
  assert.equal((await dispatch(enabled, request('viewer'))).body.isRoot, false);
  assert.equal((await dispatch(enabled, request('invalid'))).status, 401);
  assert.equal(
    (await dispatch(createAccountApi(auth, ledger, false), request('root')))
      .body.isRoot,
    false,
  );
});

test('production account reports administrator capability separately from root', async () => {
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      return { uid: 'user', root: true, admin: token === 'admin' };
    },
  };
  const ledger = { getOrCreateAccount: async () => ({}) };
  const handler = createAccountApi(auth, ledger, false, true);
  const dispatchToken = (token) =>
    dispatch(handler, {
      method: 'GET',
      originalUrl: '/api/account',
      headers: { authorization: `Bearer ${token}` },
    });
  assert.deepEqual((await dispatchToken('admin')).body, {
    balance: {},
    isRoot: false,
    isAdmin: true,
  });
  assert.equal((await dispatchToken('root')).body.isAdmin, false);
});

test('account and credit commands use the verified uid, not request data', async () => {
  const { handler, calls } = makeHandler();
  const account = await dispatch(handler, {
    method: 'GET',
    originalUrl: '/api/account',
    headers: { authorization: 'Bearer valid-token' },
  });
  assert.equal(account.status, 200);
  assert.equal(account.body.balance.availableCredits, 1000);

  const hold = await dispatch(handler, {
    method: 'POST',
    originalUrl: '/api/credits/holds',
    headers: { authorization: 'Bearer valid-token' },
    body: {
      idempotencyKey: 'hold-1',
      reservationId: 'reservation-1',
      amount: 50,
      userId: 'attacker',
    },
  });
  assert.equal(hold.status, 400);
  assert.deepEqual(calls, [['account', 'user-from-token']]);

  const validHold = await dispatch(handler, {
    method: 'POST',
    originalUrl: '/api/credits/holds',
    headers: { authorization: 'Bearer valid-token' },
    body: {
      idempotencyKey: 'hold-1',
      reservationId: 'reservation-1',
      amount: 50,
    },
  });
  assert.equal(validHold.status, 200);
  assert.deepEqual(calls[1], ['account', 'user-from-token']);
  assert.deepEqual(calls[2], [
    'hold',
    'user-from-token',
    {
      idempotencyKey: 'hold-1',
      reservationId: 'reservation-1',
      amount: 50,
    },
  ]);
});

test('unrelated API paths continue through the middleware chain', async () => {
  const { handler } = makeHandler();
  const result = await dispatch(handler, {
    method: 'GET',
    originalUrl: '/api/room',
    headers: {},
  });
  assert.equal(result.passedThrough, true);
});

test('release and capture routes dispatch reservation IDs from their paths', async () => {
  const { handler, calls } = makeHandler();
  for (const action of ['release', 'capture']) {
    const result = await dispatch(handler, {
      method: 'POST',
      originalUrl: `/api/credits/holds/reservation-2/${action}`,
      headers: { authorization: 'Bearer valid-token' },
      body: { idempotencyKey: `${action}-1` },
    });
    assert.equal(result.status, 200);
  }
  assert.deepEqual(calls, [
    ['account', 'user-from-token'],
    [
      'release',
      'user-from-token',
      'reservation-2',
      { idempotencyKey: 'release-1' },
    ],
    ['account', 'user-from-token'],
    [
      'capture',
      'user-from-token',
      'reservation-2',
      { idempotencyKey: 'capture-1' },
    ],
  ]);
});

test(
  'registration grants only eligible Firebase spectators once through account and wallet reads',
  {
    skip:
      !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      !process.env.FIRESTORE_EMULATOR_HOST,
  },
  async () => {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const authUrl = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;
    const auth = initializeFirebaseAdminAuth(projectId);
    const ledger = new FirestoreCreditLedger(
      initializeFirebaseAdmin(projectId),
      {
        mode: 'live',
        initialGrant: INITIAL_SPECTATOR_CREDITS,
        initialGrantEligible: createInitialGrantEligibility(auth),
      },
    );
    const handler = createAccountApi(auth, ledger);
    const wallet = new FirestoreWallet(
      initializeFirebaseAdmin(projectId),
      ledger,
    );
    for (const [suffix, expected] of [
      ['', 2],
      ['+6', 0],
    ]) {
      const signUp = await fetch(
        `${authUrl}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `grant-${crypto.randomUUID()}${suffix}@example.test`,
            password: 'valid-test-password',
            returnSecureToken: true,
          }),
        },
      );
      assert.equal(signUp.ok, true);
      const identity = await signUp.json();
      const readAccount = () =>
        dispatch(handler, {
          method: 'GET',
          originalUrl: '/api/account',
          headers: { authorization: `Bearer ${identity.idToken}` },
        });
      const [walletBalance, ...reads] = await Promise.all([
        wallet.balance(identity.localId),
        readAccount(),
        readAccount(),
        readAccount(),
      ]);
      assert.equal(walletBalance.availableCredits, expected);
      assert.deepEqual(
        reads.map((result) => result.body.balance.availableCredits),
        [expected, expected, expected],
      );
      assert.equal(
        (await readAccount()).body.balance.availableCredits,
        expected,
      );
      assert.equal(
        (await ledger.history(identity.localId)).length,
        expected ? 1 : 0,
      );
    }
  },
);

test(
  'account API accepts real Firebase Auth emulator ID tokens',
  { skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST },
  async () => {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const authUrl = authHost.startsWith('http')
      ? authHost
      : `http://${authHost}`;
    const signUp = await fetch(
      `${authUrl}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `api-${Date.now()}@example.test`,
          password: 'valid-test-password',
          returnSecureToken: true,
        }),
      },
    );
    assert.equal(signUp.ok, true);
    const tokenResponse = await signUp.json();
    const calls = [];
    const handler = createAccountApi(initializeFirebaseAdminAuth(projectId), {
      async getOrCreateAccount(userId) {
        calls.push(userId);
        return {
          availableCredits: 1000,
          reservedCredits: 0,
          updatedAt: '2026-01-01T00:00:00.000Z',
        };
      },
      async hold() {
        throw new Error('not used');
      },
      async release() {
        throw new Error('not used');
      },
      async capture() {
        throw new Error('not used');
      },
    });
    const result = await dispatch(handler, {
      method: 'GET',
      originalUrl: '/api/account',
      headers: { authorization: `Bearer ${tokenResponse.idToken}` },
    });
    assert.equal(result.status, 200);
    assert.equal(calls[0], tokenResponse.localId);
  },
);
