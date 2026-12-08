import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeSuggestionDrawer } from '../apps/web/src/suggestion-drawer.ts';

function setup(url = 'http://localhost/') {
  class Element {
    listeners = new Map();
    hidden = false;
    disabled = false;
    focus() {
      this.focused = true;
    }
    scrollIntoView() {
      this.scrolled = true;
    }
    addEventListener(type, handler) {
      this.listeners.set(type, handler);
    }
    getBoundingClientRect() {
      return { left: 100, right: 500, top: 0, bottom: 900 };
    }
    emit(type, target = this, coordinates = {}) {
      const event = {
        target,
        clientX: 0,
        clientY: 0,
        ...coordinates,
        preventDefault() {},
      };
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
  const addCredits = new Element();
  const suggestionWallet = new Element();
  const wallet = new Element();
  wallet.open = false;
  wallet.showModal = () => {
    wallet.open = true;
  };
  wallet.close = () => {
    wallet.open = false;
    wallet.emit('close');
  };
  const walletClose = new Element();
  const walletBack = new Element();
  const walletAccountLink = new Element();
  const topUpsHeading = new Element();
  topUpsHeading.focus = () => {
    topUpsHeading.focused = true;
  };
  topUpsHeading.scrollIntoView = () => {
    topUpsHeading.scrolled = true;
  };
  const accountLink = new Element();
  const paidPanel = new Element();
  paidPanel.hidden = true;
  const paidInput = new Element();
  const paidForm = new Element();
  const rootPanel = new Element();
  rootPanel.hidden = true;
  const rootInput = new Element();
  const rootForm = new Element();
  const accountHeading = new Element();
  const signInLink = new Element();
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
    '#wallet-add': addCredits,
    '#suggestion-wallet-open': suggestionWallet,
    '#wallet-drawer': wallet,
    '#wallet-close': walletClose,
    '#wallet-back-to-suggestion': walletBack,
    '#wallet-account-link': walletAccountLink,
    '#wallet-topups-heading': topUpsHeading,
    '#suggestions-account-link': accountLink,
    '#suggestions-signin-link': signInLink,
    '#account-heading': accountHeading,
    '#paid-suggestions': paidPanel,
    '#paid-suggestion-text': paidInput,
    '#paid-suggestion-form': paidForm,
    '#root-suggestion': rootPanel,
    '#root-text': rootInput,
    '#root-form': rootForm,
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
    addCredits,
    suggestionWallet,
    wallet,
    walletClose,
    walletBack,
    walletAccountLink,
    topUpsHeading,
    accountLink,
    signInLink,
    accountHeading,
    paidPanel,
    paidInput,
    paidForm,
    rootPanel,
    rootInput,
    rootForm,
    classes,
    cleanup() {
      globalThis.document = oldDocument;
      globalThis.location = oldLocation;
    },
  };
}

test('returning from the wallet reopens the suggestion and focuses the draft', () => {
  const ui = setup();
  try {
    ui.paidPanel.hidden = false;
    ui.paidInput.value = 'A small surprise';
    ui.open.emit('click');
    ui.suggestionWallet.emit('click');
    assert.equal(ui.wallet.open, true);
    ui.walletBack.emit('click');
    assert.equal(ui.wallet.open, false);
    assert.equal(ui.drawer.open, true);
    assert.equal(ui.paidInput.focused, true);
    assert.equal(ui.paidInput.value, 'A small surprise');
    assert.equal(ui.classes.has('suggestions-open'), true);
  } finally {
    ui.cleanup();
  }
});

test('drawer opens, unlocks on close, and ignores clicks inside', () => {
  const ui = setup();
  try {
    ui.open.emit('click');
    assert.equal(ui.drawer.open, true);
    assert.equal(ui.accountLink.focused, true);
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

test('suggestion CTA reveals the editable spectator or operator input, not top-up offers', () => {
  const ui = setup();
  try {
    ui.paidPanel.hidden = false;
    ui.open.emit('click');
    assert.equal(ui.paidInput.focused, true);
    assert.equal(ui.paidForm.scrolled, true);
    assert.equal(ui.topUpsHeading.focused, undefined);
    ui.close.emit('click');
    ui.paidPanel.hidden = true;
    ui.rootPanel.hidden = false;
    ui.open.emit('click');
    assert.equal(ui.rootInput.focused, true);
    assert.equal(ui.rootForm.scrolled, true);
  } finally {
    ui.cleanup();
  }
});

test('a locked suggestion remains visible without focusing a hidden sign-in link', () => {
  const ui = setup();
  try {
    ui.paidPanel.hidden = false;
    ui.paidInput.disabled = true;
    ui.open.emit('click');
    assert.equal(ui.paidForm.focused, true);
    assert.equal(ui.paidForm.scrolled, true);
    assert.equal(ui.accountLink.focused, undefined);
  } finally {
    ui.cleanup();
  }
});

test('opening while account state loads focuses the close button, not a hidden signup link', () => {
  const ui = setup();
  try {
    ui.accountLink.hidden = true;
    ui.open.emit('click');
    assert.equal(ui.close.focused, true);
    assert.equal(ui.accountLink.focused, undefined);
  } finally {
    ui.cleanup();
  }
});

test('Add credits opens only the wallet, and switching drawers preserves the scroll lock', () => {
  const ui = setup();
  try {
    ui.open.emit('click');
    ui.suggestionWallet.emit('click');
    assert.equal(ui.drawer.open, false);
    assert.equal(ui.wallet.open, true);
    ui.drawer.emit('close');
    assert.equal(ui.classes.has('suggestions-open'), true);
    assert.equal(ui.topUpsHeading.focused, true);
    assert.equal(ui.topUpsHeading.scrolled, true);
    ui.wallet.emit('click', ui.wallet, { clientX: 200, clientY: 200 });
    assert.equal(ui.wallet.open, true);
    ui.walletClose.emit('click');
    assert.equal(ui.classes.has('suggestions-open'), false);
    ui.addCredits.emit('click');
    assert.equal(ui.wallet.open, true);
    ui.wallet.emit('keydown', ui.wallet, { key: 'Escape' });
    assert.equal(ui.wallet.open, false);
    assert.equal(ui.classes.has('suggestions-open'), false);
    ui.addCredits.emit('click');
    ui.wallet.emit('click');
    assert.equal(ui.wallet.open, false);
  } finally {
    ui.cleanup();
  }
});

test('checkout return opens drawer and create-account link focuses account', () => {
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

test('sign-in link closes the suggestion drawer and focuses account', () => {
  const ui = setup();
  try {
    ui.open.emit('click');
    ui.signInLink.emit('click');
    assert.equal(ui.drawer.open, false);
    assert.equal(ui.accountHeading.focused, true);
    assert.equal(ui.accountHeading.scrolled, true);
  } finally {
    ui.cleanup();
  }
});

test('wallet top-up return opens only the wallet and its account link closes it', () => {
  const ui = setup('http://localhost/?wallet_topup=returned');
  try {
    assert.equal(ui.drawer.open, false);
    assert.equal(ui.wallet.open, true);
    ui.walletAccountLink.emit('click');
    assert.equal(ui.wallet.open, false);
    assert.equal(ui.accountHeading.focused, true);
  } finally {
    ui.cleanup();
  }
});
