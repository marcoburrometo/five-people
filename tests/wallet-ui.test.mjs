import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(
  new URL('../apps/web/package.json', import.meta.url),
);
const { createServer } = await import(require.resolve('vite'));
const vite = await createServer({
  root: fileURLToPath(new URL('../apps/web/', import.meta.url)),
  envPrefix: 'WALLET_UI_TEST_',
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
const { initializeWalletSuggestions } = await vite.ssrLoadModule(
  '/src/suggestions.ts',
);
test.after(() => vite.close());

class Element {
  children = [];
  listeners = new Map();
  attributes = new Map();
  hidden = false;
  disabled = false;
  value = '';
  text = '';
  constructor(tagName = 'div') {
    this.tagName = tagName;
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    this.text = value;
    this.children = [];
  }
  get childElementCount() {
    return this.children.filter((child) => child instanceof Element).length;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.text = '';
    this.children = children;
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }
  querySelectorAll() {
    return this.children.filter((child) => child.tagName === 'button');
  }
  reset() {}
  click() {
    if (!this.disabled) this.listeners.get('click')?.();
  }
}

function setup(t, overrides = {}) {
  const previous = new Map(
    ['document', 'fetch', 'sessionStorage', 'location', 'window'].map((key) => [
      key,
      globalThis[key],
    ]),
  );
  const elements = new Map();
  const node = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const storage = new Map();
  globalThis.document = {
    querySelector: (selector) => node(selector.slice(1)),
    createElement: (tagName) => new Element(tagName),
    createTextNode: (textContent) => ({ textContent }),
  };
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  const navigations = [];
  globalThis.location = {
    href: 'http://localhost/',
    assign: (url) => navigations.push(url),
  };
  globalThis.window = { dispatchEvent: () => true };
  const config = {
    enabled: true,
    mode: 'live',
    currency: 'eur',
    suggestionCost: 1,
    topUpsEnabled: true,
    suggestionsEnabled: true,
    packs: [1, 2, 5, 10].map((credits) => ({
      id: `pack-${credits}`,
      credits,
      amount: credits * 100,
    })),
    ...overrides.config,
  };
  const balance = {
    availableCredits: 7,
    reservedCredits: 2,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const suggestion = {
    id: 'b'.repeat(64),
    status: 'queued',
    cost: 1,
    sequence: 7,
    balance: { ...balance },
  };
  const changes = [];
  const purchases = [];
  const suggestions = [];
  const suggestionFeedback = [];
  let walletFails = false;
  let completeCheckout;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const topUp = {
    id: 'a'.repeat(64),
    status: 'pending',
    credits: 5,
    amount: 500,
    currency: 'eur',
    checkoutUrl: 'https://checkout.stripe.com/c/pay/fixture',
    ...overrides.topUp,
  };
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/api/wallet/config') return json(config);
    if (path === '/api/wallet')
      return walletFails
        ? json({ error: 'Unavailable' }, 503)
        : json({ balance: { ...balance }, transactions: [] });
    if (path === '/api/wallet/topups') {
      purchases.push(JSON.parse(init.body));
      return new Promise((resolve) => {
        completeCheckout = () => {
          resolve(json(topUp, overrides.checkoutStatus ?? 200));
        };
      });
    }
    if (path === `/api/wallet/topups/${topUp.id}`) return json(topUp);
    if (path === '/api/wallet/suggestions') {
      suggestions.push(JSON.parse(init.body));
      return json(suggestion, overrides.suggestionStatusCode ?? 200);
    }
    if (path === `/api/wallet/suggestions/${suggestion.id}`)
      return json(suggestion, overrides.suggestionPollStatusCode ?? 200);
    throw new Error(`Unexpected wallet UI request: ${path}`);
  };
  const setAccount = initializeWalletSuggestions(
    (value) => changes.push(value),
    (id, status, message) => suggestionFeedback.push({ id, status, message }),
  );
  const user = {
    uid: 'fixture-spectator',
    getIdToken: async () => 'fixture-token',
  };
  t.after(async () => {
    await setAccount();
    for (const [key, value] of previous) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return {
    node,
    config,
    balance,
    changes,
    purchases,
    suggestions,
    suggestionFeedback,
    navigations,
    storage,
    setAccount,
    user,
    failWallet: () => {
      walletFails = true;
    },
    completeCheckout: () => completeCheckout(),
    confirmPayment: () => {
      topUp.status = 'paid';
      balance.availableCredits += 5;
    },
  };
}

test('paid suggestions confirm the public queue before notifying the live view', async (t) => {
  const ui = setup(t);
  await ui.setAccount(ui.user);
  ui.node('paid-suggestion-text').value = 'An unexpected parcel arrives.';
  ui.node('paid-suggestion-form').listeners.get('submit')({
    preventDefault() {},
  });
  await setImmediate();
  await setImmediate();
  await setImmediate();
  assert.equal(ui.suggestions.length, 1);
  assert.equal(ui.suggestions[0].text, 'An unexpected parcel arrives.');
  assert.deepEqual(ui.suggestionFeedback, [
    {
      id: 'b'.repeat(64),
      status: 'queued',
      message:
        'Suggestion #7 is in the public queue. 1 credit is held until it enters the story.',
    },
  ]);
  assert.match(
    ui.node('paid-suggestion-status').textContent,
    /Suggestion #7 is in the public queue/,
  );
});

test('moderation rejection remains a retryable drawer error without live success feedback', async (t) => {
  const ui = setup(t, { suggestionStatusCode: 422 });
  await ui.setAccount(ui.user);
  ui.node('paid-suggestion-text').value = 'An unexpected parcel arrives.';
  ui.node('paid-suggestion-form').listeners.get('submit')({
    preventDefault() {},
  });
  await setImmediate();
  await setImmediate();
  assert.deepEqual(ui.suggestionFeedback, []);
  assert.match(
    ui.node('paid-suggestion-status').textContent,
    /didn't pass moderation/,
  );
  assert.equal(ui.node('paid-suggestion-text').disabled, false);
  assert.equal(ui.node('paid-suggestion-submit').disabled, false);
});

test('pack selection opens Stripe directly without granting credits, then restores the draft and refreshes on paid return', async (t) => {
  const ui = setup(t);
  await ui.setAccount(ui.user);
  assert.equal(ui.node('wallet-shortcut').hidden, false);
  assert.equal(ui.node('wallet-shortcut-count').textContent, '7');
  assert.equal(ui.node('wallet-available').textContent, '7');
  assert.equal(ui.node('wallet-reserved').textContent, '2');
  ui.node('paid-suggestion-text').value = 'An unexpected parcel arrives.';
  const buttons = ui.node('wallet-packs').children;
  assert.equal(buttons.length, 4);
  buttons.forEach((button, index) => {
    assert.ok(
      button.textContent.includes(String(ui.config.packs[index].credits)),
    );
  });
  buttons[2].click();
  assert.ok(buttons.every((button) => button.disabled));
  assert.match(buttons[2].textContent, /Opening Stripe Checkout/);
  buttons[1].click();
  await setImmediate();
  assert.equal(ui.purchases.length, 1);
  assert.equal(ui.purchases[0].packId, ui.config.packs[2].id);
  assert.deepEqual(Object.keys(ui.purchases[0]).sort(), [
    'idempotencyKey',
    'packId',
  ]);
  ui.completeCheckout();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(ui.navigations, [
    'https://checkout.stripe.com/c/pay/fixture',
  ]);
  assert.equal(ui.node('wallet-available').textContent, '7');
  assert.ok(buttons.every((button) => button.disabled));
  ui.confirmPayment();
  await ui.setAccount(ui.user);
  await setImmediate();
  assert.equal(ui.node('wallet-shortcut-count').textContent, '12');
  assert.equal(
    ui.node('paid-suggestion-text').value,
    'An unexpected parcel arrives.',
  );
  assert.equal(ui.changes.at(-1).availableCredits, 12);
  assert.equal(ui.navigations.length, 1);
  assert.match(ui.node('wallet-topup-status').textContent, /Payment verified/);
  const refreshedButtons = ui.node('wallet-packs').children;
  assert.ok(refreshedButtons.every((button) => !button.disabled));
});

test('invalid or missing Checkout URLs and failed creation show an error without navigating', async (t) => {
  for (const overrides of [
    { topUp: { checkoutUrl: 'https://example.com/checkout' } },
    { topUp: { checkoutUrl: 'https://checkout.stripe.com:444/checkout' } },
    { topUp: { checkoutUrl: undefined } },
    { checkoutStatus: 503 },
  ]) {
    await t.test(JSON.stringify(overrides), async (t) => {
      const ui = setup(t, overrides);
      await ui.setAccount(ui.user);
      ui.node('wallet-packs').children[0].click();
      await setImmediate();
      ui.completeCheckout();
      await setImmediate();
      assert.equal(ui.navigations.length, 0);
      assert.match(
        ui.node('wallet-topup-status').textContent,
        /Could not start Checkout/,
      );
      assert.ok(
        ui.node('wallet-packs').children.every((button) => !button.disabled),
      );
      assert.match(
        ui.node('wallet-packs').children[0].textContent,
        /Add 1 credit/,
      );
    });
  }
});

test('an old account Checkout response cannot navigate or overwrite the next account draft', async (t) => {
  const ui = setup(t);
  await ui.setAccount(ui.user);
  ui.node('paid-suggestion-text').value = 'Old account draft.';
  ui.node('wallet-packs').children[0].click();
  await setImmediate();
  await ui.setAccount({ ...ui.user, uid: 'another-spectator' });
  ui.completeCheckout();
  await setImmediate();
  assert.equal(ui.navigations.length, 0);
  assert.equal(ui.node('paid-suggestion-text').value, '');
  assert.equal(ui.storage.size, 0);
});

test('balance failures stay explicit and account changes clear previous credit amounts', async (t) => {
  const ui = setup(t);
  await ui.setAccount(ui.user);
  ui.failWallet();
  await ui.setAccount(ui.user);
  assert.equal(ui.node('wallet-shortcut-count').textContent, '—');
  assert.equal(ui.node('wallet-available').textContent, '—');
  assert.match(
    ui.node('wallet-summary').textContent,
    /Couldn't load your balance/,
  );
  assert.equal(ui.changes.at(-1), undefined);
  assert.equal(ui.node('paid-suggestion-submit').disabled, true);
  await ui.setAccount();
  assert.equal(ui.node('wallet-shortcut').hidden, true);
  assert.equal(ui.node('wallet-packs').children.length, 0);
});

test('paused top-ups cannot be started and admin accounts do not display a purchase shortcut', async (t) => {
  const ui = setup(t, { config: { topUpsEnabled: false } });
  await ui.setAccount(ui.user);
  assert.equal(ui.node('wallet-add').disabled, true);
  assert.match(ui.node('wallet-topups-intro').textContent, /unavailable/);
  assert.ok(
    ui.node('wallet-packs').children.every((button) => button.disabled),
  );
  await ui.setAccount(ui.user, true);
  assert.equal(ui.node('wallet-shortcut').hidden, true);
  assert.equal(ui.node('paid-suggestions').hidden, true);
});

test('an insufficient balance highlights the available top-up action', async (t) => {
  const ui = setup(t);
  ui.balance.availableCredits = 0;
  await ui.setAccount(ui.user);
  assert.equal(ui.node('paid-suggestion-submit').disabled, true);
  assert.equal(ui.node('suggestion-wallet-open').disabled, false);
  assert.equal(
    ui.node('suggestion-wallet-open').textContent,
    'Add credits to continue',
  );
  assert.equal(
    ui.node('suggestion-wallet-open').attributes.get('data-needed'),
    'true',
  );
});

test('unavailable top-ups are not promoted for an insufficient balance', async (t) => {
  const ui = setup(t, { config: { topUpsEnabled: false } });
  ui.balance.availableCredits = 0;
  await ui.setAccount(ui.user);
  assert.equal(ui.node('suggestion-wallet-open').disabled, true);
  assert.equal(
    ui.node('suggestion-wallet-open').attributes.get('data-needed'),
    'false',
  );
});
