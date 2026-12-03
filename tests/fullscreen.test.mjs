import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeFullscreen } from '../apps/web/src/fullscreen.ts';

test('full screen enters, exits, and reflects browser-initiated changes', async () => {
  const original = globalThis.document;
  const listeners = {};
  const button = {
    hidden: true,
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    focus() {
      this.focused = true;
    },
  };
  const status = { textContent: '' };
  const focusButton = {
    hidden: true,
    addEventListener(_type, handler) {
      listeners.focusClick = handler;
    },
    setAttribute(name, value) {
      this[name] = value;
    },
    getClientRects() {
      return this.hiddenByLayout ? [] : [{}];
    },
  };
  const page = {
    dataset: {},
    async requestFullscreen() {
      document.fullscreenElement = page;
      listeners.fullscreenchange();
    },
  };
  globalThis.document = {
    fullscreenEnabled: true,
    fullscreenElement: null,
    querySelector(selector) {
      return {
        '.live-room-page': page,
        '#room-fullscreen': button,
        '#room-focus': focusButton,
        '#fullscreen-status': status,
      }[selector];
    },
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    async exitFullscreen() {
      this.fullscreenElement = null;
      listeners.fullscreenchange();
    },
  };
  try {
    initializeFullscreen();
    assert.equal(button.hidden, false);
    await listeners.click();
    assert.equal(document.fullscreenElement, page);
    assert.equal(button.textContent, 'Exit full screen');
    assert.equal(focusButton.hidden, false);
    listeners.focusClick();
    assert.equal(page.dataset.roomFocus, 'true');
    assert.equal(focusButton['aria-pressed'], 'true');
    focusButton.hiddenByLayout = true;
    listeners.focusClick();
    assert.equal(page.dataset.roomFocus, 'false');
    assert.equal(button.focused, true);
    listeners.focusClick();
    await listeners.click();
    assert.equal(document.fullscreenElement, null);
    assert.equal(focusButton.hidden, true);
    assert.equal(page.dataset.roomFocus, undefined);
    assert.equal(focusButton['aria-pressed'], 'false');
    await listeners.click();
    document.fullscreenElement = null;
    listeners.fullscreenchange();
    assert.equal(button.textContent, 'Full screen');
  } finally {
    globalThis.document = original;
  }
});

test('unsupported full screen stays hidden and rejected requests report an error', async () => {
  const original = globalThis.document;
  const originalError = console.error;
  let click;
  const button = {
    hidden: true,
    addEventListener(_type, handler) {
      click = handler;
    },
  };
  const page = {
    dataset: {},
    async requestFullscreen() {
      throw new Error('Denied');
    },
  };
  const status = { textContent: '' };
  const focusButton = {
    hidden: true,
    addEventListener() {},
    setAttribute() {},
  };
  globalThis.document = {
    fullscreenEnabled: false,
    fullscreenElement: null,
    querySelector(selector) {
      return {
        '.live-room-page': page,
        '#room-fullscreen': button,
        '#room-focus': focusButton,
        '#fullscreen-status': status,
      }[selector];
    },
    addEventListener() {},
  };
  try {
    initializeFullscreen();
    assert.equal(button.hidden, true);
    document.fullscreenEnabled = true;
    initializeFullscreen();
    console.error = () => {};
    await click();
    assert.match(status.textContent, /unavailable/i);
  } finally {
    globalThis.document = original;
    console.error = originalError;
  }
});
