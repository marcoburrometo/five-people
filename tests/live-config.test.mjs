import assert from 'node:assert/strict';
import test from 'node:test';
import {
  liveApiUrl,
  liveWebSocketUrl,
  parseLiveConfig,
} from '../apps/web/src/live-config.ts';
import { remoteProxy } from '../apps/web/vite.config.mjs';

const production = {
  VITE_LIVE_ENV: 'production',
  VITE_LIVE_FIREBASE_PROJECT_ID: 'five-people-example',
  VITE_LIVE_FIREBASE_API_KEY: 'public-firebase-web-key',
  VITE_LIVE_FIREBASE_AUTH_DOMAIN: 'example.firebaseapp.com',
  VITE_LIVE_FIREBASE_APP_ID: 'public-app-id',
  VITE_LIVE_API_ORIGIN: 'https://api.example.com',
};

test('local configuration retains the emulator and same-origin transport', () => {
  const config = parseLiveConfig({});
  assert.deepEqual(config, {
    kind: 'local',
    projectId: 'demo-five-people-live',
    authPort: 9199,
  });
  assert.equal(liveApiUrl(config, '/api/room'), '/api/room');
  assert.equal(
    liveWebSocketUrl(config, 'http://127.0.0.1:5173').href,
    'ws://127.0.0.1:5173/api/events',
  );
  assert.throws(() =>
    parseLiveConfig({ VITE_LIVE_FIREBASE_PROJECT_ID: 'real-project' }),
  );
});

test('production uses configured HTTPS API and Firebase project', () => {
  const config = parseLiveConfig(production);
  assert.equal(config.kind, 'production');
  assert.equal(
    liveApiUrl(config, '/api/room'),
    'https://api.example.com/api/room',
  );
  assert.equal(
    liveWebSocketUrl(config, 'https://web.example.com').href,
    'wss://api.example.com/api/events',
  );
});

test('production accepts a valid optional Firebase Analytics measurement ID', () => {
  const config = parseLiveConfig({
    ...production,
    VITE_LIVE_FIREBASE_MEASUREMENT_ID: 'G-Q6BDE9Z0CD',
  });
  assert.equal(config.kind, 'production');
  assert.equal(config.measurementId, 'G-Q6BDE9Z0CD');
  assert.throws(() =>
    parseLiveConfig({
      ...production,
      VITE_LIVE_FIREBASE_MEASUREMENT_ID: 'invalid',
    }),
  );
});

test('remote development uses same-origin transport and rejects other browser origins', () => {
  const config = parseLiveConfig(production);
  assert.equal(liveApiUrl(config, '/api/room', true), '/api/room');
  assert.equal(
    liveWebSocketUrl(config, 'http://127.0.0.1:5173', true).href,
    'ws://127.0.0.1:5173/api/events',
  );
  const proxy = remoteProxy(
    'https://api.example.com',
    'https://web.example.com',
  );
  assert.equal(proxy.target, 'https://api.example.com');
  assert.equal(proxy.headers.origin, 'https://web.example.com');
  assert.equal(
    proxy.bypass({ headers: { origin: 'http://127.0.0.1:5173' } }),
    undefined,
  );
  assert.equal(
    proxy.bypass({ headers: { origin: 'https://attacker.example' } }),
    false,
  );
  assert.equal(proxy.bypass({ headers: { upgrade: 'websocket' } }), false);
  assert.equal(
    proxy.bypass({ headers: { 'sec-fetch-site': 'cross-site' } }),
    false,
  );
  assert.equal(
    proxy.bypass({ headers: { 'sec-fetch-site': 'same-site' } }),
    false,
  );
  for (const invalid of [
    'http://api.example.com',
    'https://user:pass@api.example.com',
    'https://api.example.com/path',
    'https://api.example.com/?query=1',
    'https://api.example.com/#fragment',
  ]) {
    assert.throws(() => remoteProxy(invalid, 'https://web.example.com'));
    assert.throws(() => remoteProxy('https://api.example.com', invalid));
  }
});

test('production rejects incomplete or unsafe configuration', () => {
  for (const override of [
    { VITE_LIVE_API_ORIGIN: undefined },
    { VITE_LIVE_API_ORIGIN: 'http://api.example.com' },
    { VITE_LIVE_API_ORIGIN: 'https://user:pass@api.example.com' },
    { VITE_LIVE_API_ORIGIN: 'https://api.example.com/path' },
    { VITE_LIVE_FIREBASE_PROJECT_ID: 'demo-five-people' },
    { VITE_LIVE_FIREBASE_API_KEY: '' },
    { VITE_LIVE_AUTH_EMULATOR_PORT: '9199' },
  ]) {
    assert.throws(() => parseLiveConfig({ ...production, ...override }));
  }
  assert.throws(() => parseLiveConfig({ VITE_LIVE_ENV: 'invalid' }));
});
