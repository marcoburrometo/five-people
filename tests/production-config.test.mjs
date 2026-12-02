import assert from 'node:assert/strict';
import test from 'node:test';
import { productionConfig } from '../apps/api/src/production-config.ts';

const valid = {
  NODE_ENV: 'production',
  GOOGLE_CLOUD_PROJECT: 'five-people-example',
  LIVE_SINGLE_INSTANCE_CONFIRMED: 'true',
  LIVE_WEB_ORIGIN: 'https://example.test',
  PORT: '8080',
};

test('production runtime requires an explicit single-instance, HTTPS configuration', () => {
  assert.deepEqual(productionConfig(valid), {
    projectId: 'five-people-example',
    port: 8080,
    webOrigin: 'https://example.test',
  });
  for (const [overrides, error] of [
    [{ NODE_ENV: 'test' }, /NODE_ENV/],
    [{ LIVE_SINGLE_INSTANCE_CONFIRMED: undefined }, /single-instance/],
    [{ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, /emulators/],
    [{ FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }, /emulators/],
    [{ GOOGLE_CLOUD_PROJECT: 'demo-example' }, /demo/],
    [{ LIVE_WEB_ORIGIN: 'http://example.test' }, /HTTPS/],
    [{ LIVE_WEB_ORIGIN: 'https://example.test/path' }, /HTTPS/],
    [{ PORT: '65536' }, /PORT/],
    [{ STRIPE_TEST_ENABLED: 'true' }, /Stripe/],
  ]) {
    assert.throws(() => productionConfig({ ...valid, ...overrides }), error);
  }
});
