import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { initializeTheme } from '../apps/web/src/theme.ts';

const bootstrap = readFileSync(
  new URL('../apps/web/public/theme-bootstrap.js', import.meta.url),
  'utf8',
);

function setup(saved, systemDark) {
  const root = { dataset: {} };
  const system = {
    matches: systemDark,
    addEventListener(_type, callback) {
      this.change = callback;
    },
  };
  let stored = saved;
  const storage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };
  runInNewContext(bootstrap, {
    localStorage: storage,
    document: { documentElement: root },
    matchMedia: () => system,
    console,
  });
  const button = {
    hidden: true,
    setAttribute(_name, value) {
      this.pressed = value;
    },
    addEventListener(_type, callback) {
      this.click = callback;
    },
  };
  const state = {};
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
  };
  globalThis.document = {
    documentElement: root,
    querySelector: (selector) =>
      selector === '#theme-toggle' ? button : state,
  };
  const windowListeners = new Map();
  globalThis.window = {
    matchMedia: () => system,
    addEventListener: (type, callback) => windowListeners.set(type, callback),
  };
  globalThis.localStorage = storage;
  initializeTheme();
  return {
    root,
    system,
    button,
    state,
    saved: () => stored,
    storageChanged: (key, newValue) =>
      windowListeners.get('storage')({ key, newValue }),
    cleanup() {
      Object.assign(globalThis, previous);
    },
  };
}

test('theme follows the system until a choice is made and then persists it', () => {
  const ui = setup(null, true);
  try {
    assert.equal(ui.root.dataset.theme, 'dark');
    assert.equal(ui.button.pressed, 'true');
    assert.equal(ui.state.textContent, 'On');
    assert.equal(ui.button.hidden, false);
    ui.system.matches = false;
    ui.system.change();
    assert.equal(ui.root.dataset.theme, 'light');
    assert.equal(ui.button.pressed, 'false');
    ui.button.click();
    assert.equal(ui.root.dataset.theme, 'dark');
    assert.equal(ui.saved(), 'dark');
    ui.system.matches = true;
    ui.system.change();
    ui.system.matches = false;
    ui.system.change();
    assert.equal(ui.root.dataset.theme, 'dark');
    ui.storageChanged('five-people-theme', null);
    assert.equal(ui.root.dataset.theme, 'light');
    assert.equal(ui.root.dataset.themePreference, undefined);
    ui.storageChanged('five-people-theme', 'dark');
    assert.equal(ui.root.dataset.theme, 'dark');
  } finally {
    ui.cleanup();
  }
});

test('saved choices override the system on initial paint; invalid values do not', () => {
  for (const [saved, systemDark, expected] of [
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['invalid', true, 'dark'],
  ]) {
    const ui = setup(saved, systemDark);
    try {
      assert.equal(ui.root.dataset.theme, expected);
      assert.equal(ui.button.pressed, String(expected === 'dark'));
      assert.equal(
        ui.root.dataset.themePreference,
        saved === 'invalid' ? undefined : saved,
      );
    } finally {
      ui.cleanup();
    }
  }
});

test('unavailable storage is reported and the current theme remains usable', () => {
  const root = { dataset: {} };
  const warnings = [];
  runInNewContext(bootstrap, {
    localStorage: {
      getItem() {
        throw new Error('Storage unavailable');
      },
    },
    document: { documentElement: root },
    matchMedia: () => ({ matches: true }),
    console: { warn: (...args) => warnings.push(args) },
  });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.dataset.themePreference, undefined);
  assert.equal(warnings.length, 1);
});
