import assert from 'node:assert/strict';
import test from 'node:test';
import { followHistory } from '../apps/web/src/history-scroll.ts';

test('history follows new events and resizing only while at the end', () => {
  const original = globalThis.ResizeObserver;
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resize = callback;
    }
    observe() {}
  };
  try {
    let onScroll;
    let onClick;
    const list = {
      scrollTop: 0,
      scrollHeight: 100,
      clientHeight: 100,
      addEventListener(type, callback) {
        assert.equal(type, 'scroll');
        onScroll = callback;
      },
      append(fragment) {
        this.scrollHeight += fragment.height;
      },
      focus(options) {
        this.focusOptions = options;
      },
    };
    const button = {
      hidden: true,
      addEventListener(type, callback) {
        assert.equal(type, 'click');
        onClick = callback;
      },
    };
    const history = followHistory(list, button);
    history.append({ height: 300 });
    assert.equal(list.scrollTop, 400);

    list.scrollHeight = 600;
    resize();
    assert.equal(list.scrollTop, 600);

    list.scrollTop = 100;
    onScroll();
    assert.equal(button.hidden, false);
    history.append({ height: 100 });
    resize();
    assert.equal(list.scrollTop, 100);

    onClick();
    assert.equal(list.scrollTop, 700);
    assert.equal(button.hidden, true);
    assert.deepEqual(list.focusOptions, { preventScroll: true });
    list.scrollTop = list.scrollHeight - list.clientHeight;
    onScroll();
    history.append({ height: 50 });
    assert.equal(list.scrollTop, 750);

    list.scrollTop = 0;
    onScroll();
    history.reset();
    assert.equal(button.hidden, true);
    history.append({ height: 10 });
    assert.equal(list.scrollTop, 760);
  } finally {
    globalThis.ResizeObserver = original;
  }
});
