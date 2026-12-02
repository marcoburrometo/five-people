import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeSuggestionDrawer } from '../apps/web/src/suggestion-drawer.ts';

function setup(url = 'http://localhost/') {
  class Element {
    listeners = new Map();
    addEventListener(type, handler) {
      this.listeners.set(type, handler);
    }
    emit(type, target = this) {
      const event = { target, preventDefault() {} };
      this.listeners.get(type)?.(event);
    }
  }
  const drawer = new Element();
  drawer.open = false;
  drawer.showModal = () => {
    drawer.open = true;
  };
  drawer.close = () => {
    drawer.open = false;
    drawer.emit('close');
  };
  const open = new Element();
  const close = new Element();
  const accountLink = new Element();
  const accountHeading = new Element();
  accountHeading.focus = () => {
    accountHeading.focused = true;
  };
  accountHeading.scrollIntoView = () => {
    accountHeading.scrolled = true;
  };
  const classes = new Set();
  const elements = {
    '#suggestions-drawer': drawer,
    '#suggestions-open': open,
    '#suggestions-close': close,
    '#suggestions-account-link': accountLink,
    '#account-heading': accountHeading,
  };
  const oldDocument = globalThis.document;
  const oldLocation = globalThis.location;
  globalThis.document = {
    querySelector: (selector) => elements[selector],
    documentElement: {
      classList: {
        add: (value) => classes.add(value),
        remove: (value) => classes.delete(value),
      },
    },
  };
  globalThis.location = { href: url };
  initializeSuggestionDrawer();
  return {
    drawer,
    open,
    close,
    accountLink,
    accountHeading,
    classes,
    cleanup() {
      globalThis.document = oldDocument;
      globalThis.location = oldLocation;
    },
  };
}

test('drawer opens, unlocks on close, and ignores clicks inside', () => {
  const ui = setup();
  try {
    ui.open.emit('click');
    assert.equal(ui.drawer.open, true);
    assert.equal(ui.classes.has('suggestions-open'), true);
    ui.drawer.emit('click', {});
    assert.equal(ui.drawer.open, true);
    ui.drawer.emit('click');
    assert.equal(ui.drawer.open, false);
    assert.equal(ui.classes.has('suggestions-open'), false);
    ui.open.emit('click');
    ui.drawer.emit('close');
    assert.equal(ui.classes.has('suggestions-open'), true);
    ui.close.emit('click');
    assert.equal(ui.drawer.open, false);
  } finally {
    ui.cleanup();
  }
});

test('checkout return opens drawer and account link closes it and focuses account', () => {
  const ui = setup('http://localhost/?suggestion_purchase=test');
  try {
    assert.equal(ui.drawer.open, true);
    ui.accountLink.emit('click');
    assert.equal(ui.drawer.open, false);
    assert.equal(ui.classes.has('suggestions-open'), false);
    assert.equal(ui.accountHeading.focused, true);
    assert.equal(ui.accountHeading.scrolled, true);
  } finally {
    ui.cleanup();
  }
});
