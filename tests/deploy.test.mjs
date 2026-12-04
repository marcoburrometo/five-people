import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkApi, deploy } from '../scripts/deploy.mjs';
import { publicLegalMarkup } from '../scripts/public-legal.mjs';

const publicEnv = {
  GCP_PROJECT_ID: 'demo-deployment-project',
  GCP_REGION: 'europe-west1',
  GCP_SERVICE_NAME: 'five-people-api',
  GCP_BUILD_LOGS_BUCKET: 'gs://demo-deployment-logs',
  LIVE_WEB_ORIGIN: 'https://viewer.example.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-deployment-project',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'public-key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'example.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_APP_ID: 'public-app-id',
  NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID: 'G-TEST1234',
  PUBLIC_LEGAL_OPERATOR_NAME: 'Example operator',
  PUBLIC_LEGAL_CONTACT_EMAIL: 'support@example.com',
};

test('automatic production deploy requires successful main CI and an explicit gate', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/ci.yml', import.meta.url),
    'utf8',
  );
  const [checks, deployJob] = workflow.split('\n  deploy:\n');
  assert.ok(deployJob);
  assert.match(checks, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(checks, /id-token: write/);
  assert.match(deployJob, /needs: checks/);
  assert.match(deployJob, /github\.event_name == 'push'/);
  assert.match(deployJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deployJob, /vars\.DEPLOY_AUTOMATION_ENABLED == 'true'/);
  assert.match(deployJob, /project_id: \$\{\{ vars\.GCP_PROJECT_ID \}\}/);
  assert.match(deployJob, /GCP_PROJECT_ID: \$\{\{ vars\.GCP_PROJECT_ID \}\}/);
  assert.doesNotMatch(deployJob, /^\s+environment:/m);
  assert.match(deployJob, /cancel-in-progress: false/);
  assert.match(
    deployJob,
    /gh api "repos\/\$GITHUB_REPOSITORY\/git\/ref\/heads\/main"/,
  );
  assert.match(
    deployJob,
    /google-github-actions\/auth@[a-f0-9]{40}[^\n]*\n\s+if: steps\.current\.outputs\.deploy == 'true'/,
  );
  assert.match(
    deployJob,
    /name: Deploy API and Hosting\n\s+if: steps\.current\.outputs\.deploy == 'true'/,
  );
  assert.match(deployJob, /DEPLOY_USE_DEDICATED_BUILD_ACCOUNT: 'true'/);
});

function service() {
  const values = {
    NODE_ENV: 'production',
    GOOGLE_CLOUD_PROJECT: 'demo-deployment-project',
    LIVE_WEB_ORIGIN: 'https://viewer.example.com',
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
            'five-people-runtime@demo-deployment-project.iam.gserviceaccount.com',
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
  assert.equal(calls[health].args[1], 'https://viewer.example.com');
  const describe = calls.find(({ args }) => args[1] === 'services');
  assert.ok(describe.args.includes('--project=demo-deployment-project'));
  assert.ok(cloudBuild > 0 && cloudBuild < cloudRun);
  assert.ok(
    !calls[cloudBuild].args.some((arg) => arg.startsWith('--service-account=')),
  );
  assert.ok(
    !calls[cloudBuild].args.some((arg) => arg.startsWith('--gcs-log-dir=')),
  );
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
  assert.equal(
    webBuild.options.env.VITE_LIVE_FIREBASE_MEASUREMENT_ID,
    'G-TEST1234',
  );
  assert.equal(webBuild.options.env.VITE_LIVE_DEV_PROXY, undefined);
  assert.equal(webBuild.options.env.VITE_PRIVATE, undefined);
  assert.equal(webBuild.options.env.GEMINI_API_KEY, undefined);
  assert.equal(
    webBuild.options.env.PUBLIC_LEGAL_OPERATOR_NAME,
    'Example operator',
  );
  assert.equal(
    webBuild.options.env.PUBLIC_LEGAL_CONTACT_EMAIL,
    'support@example.com',
  );
  assert.ok(calls[hosting].args.includes('--only'));
  assert.ok(!calls[cloudRun].args.some((arg) => arg.includes('env-vars')));
});

test('deploy requires an explicit project, HTTPS origin, and dedicated build bucket', async () => {
  for (const env of [
    { ...publicEnv, GCP_PROJECT_ID: '' },
    { ...publicEnv, LIVE_WEB_ORIGIN: 'http://viewer.example.com' },
    { ...publicEnv, LIVE_WEB_ORIGIN: 'https://viewer.example.com/path' },
    {
      ...publicEnv,
      DEPLOY_USE_DEDICATED_BUILD_ACCOUNT: 'true',
      GCP_BUILD_LOGS_BUCKET: '',
    },
  ]) {
    const { calls, options } = harness({ env });
    await assert.rejects(deploy(options));
    assert.equal(calls.length, 0);
  }
});

test('dedicated build identity is explicit and invalid opt-in fails before commands', async () => {
  const dedicated = harness({
    env: { ...publicEnv, DEPLOY_USE_DEDICATED_BUILD_ACCOUNT: 'true' },
  });
  await deploy(dedicated.options);
  const build = dedicated.calls.find((call) => call.args[0] === 'builds');
  assert.ok(
    build.args.includes(
      '--service-account=projects/demo-deployment-project/serviceAccounts/five-people-build@demo-deployment-project.iam.gserviceaccount.com',
    ),
  );
  assert.ok(build.args.includes('--gcs-log-dir=gs://demo-deployment-logs'));
  const invalid = harness({
    env: { ...publicEnv, DEPLOY_USE_DEDICATED_BUILD_ACCOUNT: 'false' },
  });
  await assert.rejects(
    deploy(invalid.options),
    /DEPLOY_USE_DEDICATED_BUILD_ACCOUNT/,
  );
  assert.equal(invalid.calls.length, 0);
});

test('deploy rejects absent or invalid public contacts before invoking commands', async () => {
  for (const contact of [
    { PUBLIC_LEGAL_OPERATOR_NAME: '' },
    { PUBLIC_LEGAL_CONTACT_EMAIL: undefined },
    { PUBLIC_LEGAL_CONTACT_EMAIL: 'invalid' },
    { PUBLIC_LEGAL_CONTACT_EMAIL: 'support@example.com\n' },
    {
      PUBLIC_LEGAL_CONTACT_EMAIL: 'support@example.com\nBcc: other@example.com',
    },
  ]) {
    const { calls, options } = harness({ env: { ...publicEnv, ...contact } });
    await assert.rejects(deploy(options), /PUBLIC_LEGAL_/);
    assert.equal(calls.length, 0);
  }
});

test('deploy rejects an invalid Analytics measurement ID before invoking commands', async () => {
  const { calls, options } = harness({
    env: { ...publicEnv, NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID: 'invalid' },
  });
  await assert.rejects(deploy(options), /NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID/);
  assert.equal(calls.length, 0);
});

test('public contact markup escapes operator text and encodes mailto recipients', () => {
  const html = publicLegalMarkup({
    PUBLIC_LEGAL_OPERATOR_NAME: '<Operator & "Co">',
    PUBLIC_LEGAL_CONTACT_EMAIL: 'support?bcc=other@example.com',
  });
  assert.ok(html.includes('&lt;Operator &amp; &quot;Co&quot;&gt;'));
  assert.ok(html.includes('href="mailto:support%3Fbcc%3Dother%40example.com"'));
  assert.ok(!html.includes('<Operator'));
});

test('deploy stops before mutation for wrong project or unsafe Cloud Run settings', async () => {
  const wrongProject = harness({
    env: { ...publicEnv, NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'other-project' },
  });

  test('live deploy requires managed payment secrets and publishes query indexes before the API', async () => {
    const liveService = service();
    const entries = liveService.spec.template.spec.containers[0].env;
    const values = {
      STRIPE_LIVE_ENABLED: 'true',
      STRIPE_LIVE_COMMERCIAL_READY: 'true',
      STRIPE_LIVE_TOPUPS_ENABLED: 'false',
      STRIPE_LIVE_SUGGESTIONS_ENABLED: 'false',
      STRIPE_LIVE_TOPUP_PACKS: '[{"id":"one","credits":1,"amount":100}]',
      STRIPE_LIVE_TOPUP_CURRENCY: 'eur',
      SUGGESTION_CREDIT_COST: '1',
      STRIPE_LIVE_TAX_CODE: 'txcd_fixture',
      LIVE_TERMS_URL: 'https://example.test/terms/',
      LIVE_PRIVACY_URL: 'https://example.test/privacy/',
      LIVE_SUPPORT_URL: 'https://example.test/support/',
      SUGGESTION_MODERATION_MODEL: 'test-model',
    };
    entries.push(
      ...Object.entries(values).map(([name, value]) => ({ name, value })),
    );
    const missingSecrets = harness({ service: liveService });
    await assert.rejects(deploy(missingSecrets.options), /Secret Manager/);
    assert.equal(missingSecrets.calls.length, 1);
    for (const name of ['STRIPE_LIVE_SECRET_KEY', 'STRIPE_LIVE_WEBHOOK_SECRET'])
      entries.push({
        name,
        valueFrom: { secretKeyRef: { name: name.toLowerCase() } },
      });
    const live = harness({ service: liveService });
    await deploy(live.options);
    const indexes = live.calls.findIndex(({ args }) =>
      args.includes('firestore:indexes'),
    );
    const api = live.calls.findIndex(
      ({ command, args }) => command === 'gcloud' && args[1] === 'deploy',
    );
    assert.ok(indexes > 0 && indexes < api);
    assert.ok(!live.calls.some(({ args }) => args.includes('firestore:rules')));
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

test('deploy rejects the previous web origin before mutation', async () => {
  const oldService = service();
  const entries = oldService.spec.template.spec.containers[0].env;
  entries.find((entry) => entry.name === 'LIVE_WEB_ORIGIN').value =
    'https://old.example.com';
  const { calls, options } = harness({ service: oldService });
  await assert.rejects(
    deploy(options),
    /Cloud Run configuration mismatch: LIVE_WEB_ORIGIN/,
  );
  assert.equal(calls.length, 1);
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
