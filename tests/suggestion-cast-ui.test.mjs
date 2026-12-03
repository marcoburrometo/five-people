import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuggestionCastView } from '../apps/web/src/suggestion-cast.ts';

class Element {
  children = [];
  listeners = new Map();
  textContent = '';
  disabled = false;
  readOnly = false;
  value = '';
  maxLength = 120;
  selectionStart = 0;
  selectionEnd = 0;
  focused = false;
  events = [];
  setAttribute() {}
  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  click() {
    this.listeners.get('click')?.();
  }
  setRangeText(value, start, end) {
    this.value = this.value.slice(0, start) + value + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + value.length;
  }
  dispatchEvent(event) {
    this.events.push(event.type);
    return true;
  }
  focus() {
    this.focused = true;
  }
}

function setup(t) {
  const previousDocument = globalThis.document;
  const previousObserver = globalThis.MutationObserver;
  const elements = new Map();
  const node = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let onMutation;
  globalThis.document = {
    querySelector: (selector) => node(selector.slice(1)),
    createElement: () => new Element(),
  };
  globalThis.MutationObserver = class {
    constructor(callback) {
      onMutation = callback;
    }
    observe() {}
  };
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.MutationObserver = previousObserver;
  });
  return {
    node,
    view: createSuggestionCastView(),
    sync: () => onMutation(),
  };
}

test('current cast names insert at the caret or replace a selection in either form', (t) => {
  const { node, view } = setup(t);
  view.render([{ name: 'Mara Chen' }, { name: 'Inez Ortega' }]);
  const paid = node('paid-suggestion-text');
  paid.value = 'Ask about the call';
  paid.selectionStart = 3;
  paid.selectionEnd = 3;
  node('paid-suggestion-cast-names').children[0].click();
  assert.equal(paid.value, 'Ask Mara Chen about the call');
  assert.equal(paid.focused, true);
  assert.deepEqual(paid.events, ['input']);

  const root = node('root-text');
  root.value = 'Ask someone to call.';
  root.selectionStart = 4;
  root.selectionEnd = 11;
  node('root-suggestion-cast-names').children[1].click();
  assert.equal(root.value, 'Ask Inez Ortega to call.');
});

test('name insertion respects the length limit and locked inputs', (t) => {
  const { node, view, sync } = setup(t);
  view.render([{ name: 'Mara Chen' }]);
  const input = node('paid-suggestion-text');
  input.value = 'x'.repeat(115);
  input.selectionStart = input.selectionEnd = 115;
  const button = node('paid-suggestion-cast-names').children[0];
  button.click();
  assert.equal(input.value, 'x'.repeat(115));
  assert.match(node('paid-suggestion-cast-status').textContent, /not enough/i);
  input.disabled = true;
  sync();
  assert.equal(node('paid-suggestion-cast').disabled, true);
  button.click();
  assert.equal(input.value, 'x'.repeat(115));
  input.disabled = false;
  sync();
  assert.equal(node('paid-suggestion-cast').disabled, false);
});

test('roster changes and room failures remove stale names', (t) => {
  const { node, view } = setup(t);
  view.render([{ name: 'Mara Chen' }]);
  const oldButton = node('paid-suggestion-cast-names').children[0];
  view.loading();
  assert.equal(node('paid-suggestion-cast').disabled, true);
  assert.equal(node('paid-suggestion-cast-names').children.length, 0);
  oldButton.click();
  assert.equal(node('paid-suggestion-text').value, '');
  view.render([{ name: 'New Person' }]);
  assert.equal(
    node('paid-suggestion-cast-names').children[0].textContent,
    'New Person',
  );
  view.unavailable();
  assert.match(node('root-suggestion-cast-status').textContent, /unavailable/i);
  assert.equal(node('root-suggestion-cast-names').children.length, 0);
});
