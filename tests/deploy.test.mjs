import assert from 'node:assert/strict';
import test from 'node:test';
import { checkApi, deploy } from '../scripts/deploy.mjs';

const publicEnv = {
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'five-people-ai',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'public-key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'example.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_APP_ID: 'public-app-id',
};

function service() {
  const values = {
    NODE_ENV: 'production',
    GOOGLE_CLOUD_PROJECT: 'five-people-ai',
    LIVE_WEB_ORIGIN: 'https://five-people-ai.web.app',
    LIVE_SINGLE_INSTANCE_CONFIRMED: 'true',
    LIVE_AI_PROVIDER: 'gemini',
    STRIPE_TEST_ENABLED: 'false',
    GEMINI_MODEL: 'test-model',
    LIVE_AI_DAILY_BUDGET_USD: '1',
    LIVE_AI_INPUT_USD_PER_MILLION: '1',
    LIVE_AI_OUTPUT_USD_PER_MILLION: '1',
  };
  return {
    spec: {
      template: {
        metadata: {
          annotations: {
            'autoscaling.knative.dev/minScale': '1',
            'autoscaling.knative.dev/maxScale': '1',
            'run.googleapis.com/cpu-throttling': 'false',
          },
        },
        spec: {
          serviceAccountName:
            'five-people-runtime@five-people-ai.iam.gserviceaccount.com',
          timeoutSeconds: 3600,
          containers: [
            {
              resources: { limits: { cpu: '1', memory: '1Gi' } },
              env: [
                ...Object.entries(values).map(([name, value]) => ({
                  name,
                  value,
                })),
                {
                  name: 'GEMINI_API_KEY',
                  valueFrom: { secretKeyRef: { name: 'gemini-api-key' } },
                },
              ],
            },
          ],
        },
      },
    },
    status: {
      conditions: [{ type: 'Ready', status: 'True' }],
      traffic: [{ latestRevision: true, percent: 100 }],
      url: 'https://api.example.com',
    },
  };
}

function harness(overrides = {}) {
  const calls = [];
  const currentService = overrides.service ?? service();
  return {
    calls,
    options: {
      env: overrides.env ?? publicEnv,
      childEnv: {
        PATH: '/bin',
        VITE_LIVE_DEV_PROXY: 'true',
        VITE_PRIVATE: 'secret',
      },
      log() {},
      run(command, args, options) {
        calls.push({ command, args, options });
        if (overrides.fail?.(command, args)) throw new Error('command failed');
        if (args[0] === 'run' && args[1] === 'services')
          return JSON.stringify(currentService);
      },
      async checkApi(api, origin) {
        calls.push({ command: 'checkApi', args: [api, origin] });
        if (overrides.healthFailure) throw new Error('API unavailable');
      },
    },
  };
}

test('deploy verifies, builds, deploys API and checks it before Hosting', async () => {
  const { calls, options } = harness();
  await deploy(options);
  const cloudBuild = calls.findIndex((call) => call.args[0] === 'builds');
  const cloudRun = calls.findIndex(
    (call) => call.command === 'gcloud' && call.args[1] === 'deploy',
  );
  const health = calls.findIndex((call) => call.command === 'checkApi');
  const hosting = calls.findIndex((call) => call.args.includes('hosting'));
  assert.ok(cloudBuild > 0 && cloudBuild < cloudRun);
  assert.ok(cloudRun < health && health < hosting);
  assert.ok(calls.some((call) => call.args[0] === 'test:emulator'));
  const emulator = calls.find((call) => call.args[0] === 'test:emulator');
  assert.equal(emulator.options.env.FIREBASE_PROJECT_ID, 'demo-five-people');
  const webBuild = calls.find((call) => call.args[1] === '@five-people/web');
  assert.equal(
    webBuild.options.env.VITE_LIVE_API_ORIGIN,
    'https://api.example.com',
  );
  assert.equal(webBuild.options.env.VITE_LIVE_ENV, 'production');
  assert.equal(webBuild.options.env.VITE_LIVE_DEV_PROXY, undefined);
  assert.equal(webBuild.options.env.VITE_PRIVATE, undefined);
  assert.equal(webBuild.options.env.GEMINI_API_KEY, undefined);
  assert.ok(calls[hosting].args.includes('--only'));
  assert.ok(!calls[cloudRun].args.some((arg) => arg.includes('env-vars')));
});

test('deploy stops before mutation for wrong project or unsafe Cloud Run settings', async () => {
  const wrongProject = harness({
    env: { ...publicEnv, NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'other-project' },
  });
  await assert.rejects(deploy(wrongProject.options), /project/);
  assert.equal(wrongProject.calls.length, 0);

  const unsafe = service();
  unsafe.spec.template.metadata.annotations[
    'autoscaling.knative.dev/maxScale'
  ] = '2';
  const h = harness({ service: unsafe });
  await assert.rejects(deploy(h.options), /runtime settings/);
  assert.equal(h.calls.length, 1);
});

test('deploy stops on check failure and does not publish Hosting on API failure', async () => {
  const checks = harness({ fail: (_command, args) => args[0] === 'test' });
  await assert.rejects(deploy(checks.options), /command failed/);
  assert.ok(!checks.calls.some((call) => call.args[0] === 'builds'));

  const unhealthy = harness({ healthFailure: true });
  await assert.rejects(deploy(unhealthy.options), /API unavailable/);
  assert.ok(!unhealthy.calls.some((call) => call.args.includes('hosting')));
});

test('API check requires a valid room response and the configured CORS origin', async () => {
  const origin = 'https://web.example.com';
  const body = JSON.stringify({
    episode: { id: 'episode' },
    snapshot: { sequence: 0 },
  });
  const send = async () =>
    new Response(body, { headers: { 'access-control-allow-origin': origin } });
  await checkApi('https://api.example.com', origin, send);
  let attempts = 0;
  await assert.rejects(
    checkApi(
      'https://api.example.com',
      origin,
      async () => {
        attempts++;
        return new Response(body);
      },
      async () => {},
    ),
    /invalid CORS response/,
  );
  assert.equal(attempts, 6);
});
