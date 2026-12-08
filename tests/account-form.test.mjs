import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeAccountForm } from '../apps/web/src/account-form.ts';

function setup(authenticate) {
  class Element {
    listeners = new Map();
    attributes = new Map();
    disabled = false;
    hidden = false;
    textContent = '';
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }
    setAttribute(name, value) {
      this.attributes.set(name, value);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    reset() {
      this.resetCalled = true;
    }
    emit(type) {
      return this.listeners.get(type)?.({ preventDefault() {} });
    }
  }
  const form = new Element();
  const register = new Element();
  const signIn = new Element();
  const submit = new Element();
  const password = new Element();
  const hint = new Element();
  const status = new Element();
  const select = initializeAccountForm(
    form,
    register,
    signIn,
    submit,
    password,
    hint,
    status,
    authenticate,
  );
  return { form, register, signIn, submit, password, hint, status, select };
}

test('sign-in mode updates password autofill and the default submit action', async (t) => {
  const previous = globalThis.FormData;
  globalThis.FormData = class {
    get(key) {
      return key === 'email' ? ' guest@example.test ' : 'password';
    }
  };
  t.after(() => {
    globalThis.FormData = previous;
  });
  const calls = [];
  const ui = setup(async (...args) => {
    calls.push(args);
  });
  ui.signIn.emit('click');
  assert.equal(ui.signIn.attributes.get('aria-pressed'), 'true');
  assert.equal(ui.password.autocomplete, 'current-password');
  assert.equal(ui.hint.hidden, true);
  assert.equal(ui.submit.textContent, 'Sign in');
  await ui.form.emit('submit');
  assert.deepEqual(calls, [['sign-in', 'guest@example.test', 'password']]);
  assert.equal(ui.form.resetCalled, true);
  ui.select('register');
  assert.equal(ui.password.autocomplete, 'new-password');
  assert.equal(ui.password.minLength, 6);
  assert.equal(ui.hint.hidden, false);
});

test('authentication prevents duplicate submits and recovers after failure', async (t) => {
  const previous = globalThis.FormData;
  globalThis.FormData = class {
    get() {
      return 'value';
    }
  };
  t.after(() => {
    globalThis.FormData = previous;
  });
  const previousError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = previousError;
  });
  let reject;
  let calls = 0;
  const ui = setup(() => {
    calls += 1;
    return new Promise((_, fail) => {
      reject = fail;
    });
  });
  const pending = ui.form.emit('submit');
  await ui.form.emit('submit');
  assert.equal(calls, 1);
  assert.equal(ui.submit.disabled, true);
  reject(new Error('failed'));
  await pending;
  assert.equal(ui.submit.disabled, false);
  assert.match(ui.status.textContent, /Could not create/);
  assert.equal(ui.submit.textContent, 'Create free account');
});
