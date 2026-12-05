import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuggestionQueueView } from '../apps/web/src/suggestion-queue.ts';

class Element {
  children = [];
  textContent = '';
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children.flatMap((child) =>
      child.fragment ? child.children : [child],
    );
  }
}

function setup(t) {
  const previous = globalThis.document;
  const elements = new Map();
  globalThis.document = {
    querySelector(selector) {
      const element = new Element();
      elements.set(selector, element);
      return element;
    },
    createElement: () => new Element(),
    createDocumentFragment: () =>
      Object.assign(new Element(), { fragment: true }),
  };
  t.after(() => {
    globalThis.document = previous;
  });
  return {
    view: createSuggestionQueueView(),
    node: (id) => elements.get(`#${id}`),
  };
}

const pending = {
  entries: [
    { sequence: 9, text: 'An unexpected parcel arrives.' },
    { sequence: 14, text: 'The group gathers in the kitchen.' },
  ],
  nextEligibleAt: null,
};

test('public queue distinguishes current positions from suggestion IDs and keeps the shortcut count in sync', (t) => {
  const { view, node } = setup(t);
  view.render(pending);
  assert.equal(node('queue-count').textContent, '2 waiting');
  assert.equal(node('queue-shortcut').textContent, 'View queue (2)');
  const items = node('suggestions-list').children;
  assert.equal(items[0].children[0].textContent, 'Up next');
  assert.equal(items[1].children[0].textContent, 'Position 2');
  assert.equal(items[1].children[1].children[0].textContent, 'Suggestion #14');
  assert.equal(
    items[1].children[1].children[1].textContent,
    pending.entries[1].text,
  );
  assert.match(
    node('suggestions-status').textContent,
    /paused|no active viewers/,
  );
});

test('eligibility is not presented as a guaranteed execution time, and an empty queue clears prior entries', (t) => {
  const { view, node } = setup(t);
  view.render(
    { ...pending, nextEligibleAt: '2026-12-03T14:00:00.000Z' },
    Date.parse('2026-12-03T13:00:00.000Z'),
  );
  assert.match(
    node('suggestions-status').textContent,
    /not a guaranteed start time/,
  );
  view.render({ entries: [], nextEligibleAt: null });
  assert.equal(node('queue-count').textContent, '0 waiting');
  assert.equal(node('queue-shortcut').textContent, 'View queue (0)');
  assert.equal(node('suggestions-list').children.length, 0);
  assert.match(node('suggestions-status').textContent, /queue is empty/);
});

test('queue failure clears stale entries and counts instead of claiming there are no pending suggestions', (t) => {
  const { view, node } = setup(t);
  view.render({
    ...pending,
    followThrough: [
      { sequence: 7, text: 'A rain shower begins.', status: 'responded' },
      { sequence: 8, text: 'Mara hugs Jules.', status: 'executing' },
    ],
  });

  assert.match(
    node('suggestion-follow-through').children[0].textContent,
    /Relevant response or interaction recorded/,
  );
  assert.match(
    node('suggestion-follow-through').children[1].textContent,
    /Carrying out the suggestion/,
  );
  view.unavailable();
  assert.equal(node('queue-count').textContent, 'Unavailable');
  assert.equal(node('queue-shortcut').textContent, 'View queue · unavailable');
  assert.equal(node('suggestions-list').children.length, 0);
  assert.equal(node('suggestion-follow-through').children.length, 0);
  assert.match(node('suggestions-status').textContent, /unavailable; retrying/);
  view.render(pending);
  assert.equal(node('queue-count').textContent, '2 waiting');
});

test('unsupported queued suggestions are identified as cues, not completed outcomes', (t) => {
  const { view, node } = setup(t);
  view.render({
    entries: [],
    nextEligibleAt: null,
    followThrough: [
      {
        sequence: 63,
        text: 'A character shares news.',
        status: 'unsupported',
      },
      { initialEpisodeId: 'episode-1', status: 'unsupported' },
    ],
  });
  const entries = node('suggestion-follow-through').children;
  assert.match(
    entries[0].textContent,
    /story cue; no supported outcome confirmed/,
  );
  assert.match(entries[1].textContent, /Could not interpret or support/);
});
