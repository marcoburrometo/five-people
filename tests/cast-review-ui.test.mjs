import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readCastReview,
  renderCastReview,
} from '../apps/web/src/cast-review.ts';

class Element {
  constructor(tag = '') {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.value = '';
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.tag === selector ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) {
    const name = /^\[name="(.+)"\]$/.exec(selector)?.[1];
    return this.children.flatMap((child) => [
      ...(child.name === name ? [child] : []),
      ...(child.querySelector(selector) ? [child.querySelector(selector)] : []),
    ])[0];
  }
}

test('cast review keeps private goals out of drafts and round-trips optional public details', (t) => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  t.after(() => {
    globalThis.document = previous;
  });
  const container = new Element();
  const setup = {
    agents: Array.from({ length: 5 }, (_, i) => ({
      id: `agent-${i + 1}`,
      name: `Person ${i + 1}`,
      goals: ['A private goal'],
      setup: {
        age: 30 + i,
        role: 'Artist',
        traits: ['Curious'],
        historyDraft: 'A history.',
      },
    })),
  };
  renderCastReview(container, setup);
  const first = container.children[0];
  assert.equal(first.querySelector('[name="age"]').value, '30');
  assert.equal(first.querySelector('[name="public goal"]').value, '');
  first.querySelector('[name="public goal"]').value = 'Help the team.';
  const profiles = readCastReview(container);
  assert.equal(profiles[0].publicGoal, 'Help the team.');
  assert.equal(profiles[0].age, 30);
  assert.equal(profiles[1].publicGoal, undefined);
  first.querySelector('[name="age"]').value = '17';
  assert.throws(() => readCastReview(container));
  renderCastReview(container, setup, profiles);
  assert.equal(
    container.children[0].querySelector('[name="public goal"]').value,
    'Help the team.',
  );
});
