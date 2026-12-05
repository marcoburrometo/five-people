import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeSound } from '../apps/web/src/sound.ts';

function setup(saved) {
  let stored = saved;
  const storage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };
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
  const windowListeners = new Map();
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
  };
  globalThis.document = {
    querySelector: (selector) =>
      selector === '#sound-toggle' ? button : state,
  };
  globalThis.window = {
    addEventListener: (type, callback) => windowListeners.set(type, callback),
    dispatchEvent: (_event) => true,
  };
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class {
    constructor(type, options) {
      this.type = type;
      this.detail = options.detail;
    }
  };
  initializeSound();
  return {
    button,
    state,
    saved: () => stored,
    cleanup() {
      Object.assign(globalThis, previous);
    },
  };
}

test('sound toggle starts off and persists an enabled choice', () => {
  const ui = setup(null);
  try {
    assert.equal(ui.button.pressed, 'false');
    assert.equal(ui.state.textContent, 'Off');
    assert.equal(ui.button.hidden, false);
    ui.button.click();
    assert.equal(ui.button.pressed, 'true');
    assert.equal(ui.state.textContent, 'On');
    assert.equal(ui.saved(), 'on');
  } finally {
    ui.cleanup();
  }
});

test('saved sound preference initializes enabled', () => {
  const ui = setup('on');
  try {
    assert.equal(ui.button.pressed, 'true');
    assert.equal(ui.state.textContent, 'On');
  } finally {
    ui.cleanup();
  }
});
