import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeShareRoom } from '../apps/web/src/share.ts';

async function withShareUi(navigator, run) {
  const originals = Object.fromEntries(
    ['document', 'window', 'navigator'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  let click;
  const button = {
    hidden: true,
    disabled: false,
    addEventListener(_type, handler) {
      click = handler;
    },
  };
  const status = { textContent: '' };
  const label = { hidden: true };
  const link = { value: '' };
  const document = {
    querySelector(selector) {
      return {
        '#share-room': button,
        '#share-status': status,
        '#share-link-label': label,
        '#share-link': link,
      }[selector];
    },
  };
  try {
    for (const [key, value] of Object.entries({
      document,
      window: { location: { origin: 'https://example.test' } },
      navigator,
    }))
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value,
      });
    initializeShareRoom();
    await run({ button, status, label, link, click });
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test('shares the public room URL via the native share sheet', async () => {
  let shared;
  await withShareUi(
    {
      async share(data) {
        shared = data;
      },
    },
    async ({ button, status, label, click }) => {
      assert.equal(button.hidden, false);
      await click();
      assert.deepEqual(shared, {
        title: 'Five People',
        url: 'https://example.test/',
      });
      assert.equal(status.textContent, '');
      assert.equal(label.hidden, true);
      assert.equal(button.disabled, false);
    },
  );
});

test('copies the public URL when native sharing is unavailable', async () => {
  let copied;
  await withShareUi(
    {
      clipboard: {
        async writeText(value) {
          copied = value;
        },
      },
    },
    async ({ status, label, click }) => {
      await click();
      assert.equal(copied, 'https://example.test/');
      assert.equal(status.textContent, 'Room link copied.');
      assert.equal(label.hidden, true);
    },
  );
});

test('shows a selectable link when copying or sharing fails or is unavailable', async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    for (const navigator of [
      {},
      {
        clipboard: {
          async writeText() {
            throw new Error('denied');
          },
        },
      },
      {
        async share() {
          throw new Error('unavailable');
        },
      },
    ]) {
      await withShareUi(navigator, async ({ status, label, link, click }) => {
        await click();
        assert.match(status.textContent, /copy.*link/i);
        assert.equal(label.hidden, false);
        assert.equal(link.value, 'https://example.test/');
      });
    }
  } finally {
    console.error = originalError;
  }
});

test('canceling the native share sheet is not treated as an error', async () => {
  await withShareUi(
    {
      async share() {
        throw new DOMException('Canceled', 'AbortError');
      },
    },
    async ({ button, status, label, click }) => {
      await click();
      assert.equal(status.textContent, '');
      assert.equal(label.hidden, true);
      assert.equal(button.disabled, false);
    },
  );
});
