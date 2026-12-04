import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { publicLegalContact } from './public-legal.mjs';

function required(env, name) {
  const value = env[name];
  if (!value || value !== value.trim())
    throw new Error(`${name} must be configured without whitespace`);
  return value;
}

function validateService(service, { project, webOrigin, serviceAccount }) {
  const template = service.spec?.template;
  const container = template?.spec?.containers?.[0];
  const env = new Map(
    container?.env?.map((entry) => [entry.name, entry]) ?? [],
  );
  const expected = {
    NODE_ENV: 'production',
    GOOGLE_CLOUD_PROJECT: project,
    LIVE_WEB_ORIGIN: webOrigin,
    LIVE_SINGLE_INSTANCE_CONFIRMED: 'true',
    LIVE_AI_PROVIDER: 'gemini',
    STRIPE_TEST_ENABLED: 'false',
  };
  for (const [name, value] of Object.entries(expected)) {
    if (env.get(name)?.value !== value)
      throw new Error(`Cloud Run configuration mismatch: ${name}`);
  }
  for (const name of [
    'GEMINI_MODEL',
    'LIVE_AI_DAILY_BUDGET_USD',
    'LIVE_AI_INPUT_USD_PER_MILLION',
    'LIVE_AI_OUTPUT_USD_PER_MILLION',
  ]) {
    if (!env.get(name)?.value)
      throw new Error(`Cloud Run configuration missing: ${name}`);
  }
  if (!env.get('GEMINI_API_KEY')?.valueFrom?.secretKeyRef)
    throw new Error('Cloud Run GEMINI_API_KEY must use Secret Manager');
  const live = env.get('STRIPE_LIVE_ENABLED')?.value;
  if (live !== undefined && live !== 'true' && live !== 'false')
    throw new Error('Cloud Run STRIPE_LIVE_ENABLED must be true or false');
  if (live === 'true') {
    for (const name of [
      'STRIPE_LIVE_SECRET_KEY',
      'STRIPE_LIVE_WEBHOOK_SECRET',
    ]) {
      if (!env.get(name)?.valueFrom?.secretKeyRef)
        throw new Error(`Cloud Run ${name} must use Secret Manager`);
    }
    if (env.get('STRIPE_LIVE_COMMERCIAL_READY')?.value !== 'true')
      throw new Error('Live commercial and fiscal review must be confirmed');
    for (const name of [
      'STRIPE_LIVE_TOPUPS_ENABLED',
      'STRIPE_LIVE_SUGGESTIONS_ENABLED',
    ]) {
      if (!['true', 'false'].includes(env.get(name)?.value))
        throw new Error(`Cloud Run ${name} must be true or false`);
    }
    for (const name of [
      'STRIPE_LIVE_TOPUP_PACKS',
      'STRIPE_LIVE_TOPUP_CURRENCY',
      'SUGGESTION_CREDIT_COST',
      'STRIPE_LIVE_TAX_CODE',
      'LIVE_TERMS_URL',
      'LIVE_PRIVACY_URL',
      'LIVE_SUPPORT_URL',
      'SUGGESTION_MODERATION_MODEL',
    ]) {
      if (!env.get(name)?.value)
        throw new Error(`Cloud Run configuration missing: ${name}`);
    }
  }
  if (
    env.has('FIRESTORE_EMULATOR_HOST') ||
    env.has('FIREBASE_AUTH_EMULATOR_HOST')
  )
    throw new Error('Cloud Run cannot use Firebase emulators');
  const annotations = template?.metadata?.annotations;
  if (
    template?.spec?.serviceAccountName !== serviceAccount ||
    annotations?.['autoscaling.knative.dev/minScale'] !== '1' ||
    annotations?.['autoscaling.knative.dev/maxScale'] !== '1' ||
    annotations?.['run.googleapis.com/cpu-throttling'] !== 'false' ||
    container?.resources?.limits?.cpu !== '1' ||
    container?.resources?.limits?.memory !== '1Gi' ||
    template?.spec?.timeoutSeconds !== 3600
  )
    throw new Error(
      'Cloud Run runtime settings differ from the approved setup',
    );
  if (
    !service.status?.conditions?.some(
      (condition) => condition.type === 'Ready' && condition.status === 'True',
    ) ||
    service.status.traffic?.length !== 1 ||
    service.status.traffic[0].latestRevision !== true ||
    service.status.traffic[0].percent !== 100
  )
    throw new Error(
      'Cloud Run must be ready and send all traffic to the latest revision',
    );
  const origin = new URL(service.status.url);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('Cloud Run service URL must be an HTTPS origin');
  return origin.origin;
}

export async function deploy({
  env,
  childEnv,
  run,
  checkApi,
  log = console.log,
}) {
  const project = required(env, 'GCP_PROJECT_ID');
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project))
    throw new Error('GCP_PROJECT_ID is invalid');
  const region = env.GCP_REGION || 'europe-west1';
  const serviceName = env.GCP_SERVICE_NAME || 'five-people-api';
  if (!/^[a-z]+-[a-z]+\d$/.test(region))
    throw new Error('GCP_REGION is invalid');
  if (!/^[a-z][a-z0-9-]{0,48}$/.test(serviceName))
    throw new Error('GCP_SERVICE_NAME is invalid');
  const webOrigin = required(env, 'LIVE_WEB_ORIGIN');
  let parsedWebOrigin;
  try {
    parsedWebOrigin = new URL(webOrigin);
  } catch {
    throw new Error('LIVE_WEB_ORIGIN must be an HTTPS origin');
  }
  if (
    parsedWebOrigin.protocol !== 'https:' ||
    parsedWebOrigin.origin !== webOrigin ||
    parsedWebOrigin.username ||
    parsedWebOrigin.password
  )
    throw new Error('LIVE_WEB_ORIGIN must be an HTTPS origin');
  const serviceAccount = `five-people-runtime@${project}.iam.gserviceaccount.com`;
  const buildServiceAccount = `five-people-build@${project}.iam.gserviceaccount.com`;
  const dedicatedBuild = env.DEPLOY_USE_DEDICATED_BUILD_ACCOUNT;
  if (dedicatedBuild !== undefined && dedicatedBuild !== 'true')
    throw new Error('DEPLOY_USE_DEDICATED_BUILD_ACCOUNT must be true or unset');
  const buildLogsBucket =
    dedicatedBuild === 'true'
      ? required(env, 'GCP_BUILD_LOGS_BUCKET')
      : undefined;
  if (buildLogsBucket && !/^gs:\/\/[a-z0-9._-]+$/.test(buildLogsBucket))
    throw new Error('GCP_BUILD_LOGS_BUCKET is invalid');
  const firebaseProject = required(env, 'NEXT_PUBLIC_FIREBASE_PROJECT_ID');
  if (firebaseProject !== project)
    throw new Error(
      'Firebase web project does not match the deployment project',
    );
  const measurementId = env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID;
  if (measurementId && !/^G-[A-Z0-9]+$/.test(measurementId))
    throw new Error('NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID is invalid');
  const contact = publicLegalContact(env);
  const webEnv = Object.fromEntries(
    Object.entries(childEnv).filter(([name]) => !name.startsWith('VITE_')),
  );
  Object.assign(webEnv, {
    NODE_ENV: 'production',
    VITE_LIVE_ENV: 'production',
    VITE_LIVE_FIREBASE_PROJECT_ID: firebaseProject,
    VITE_LIVE_FIREBASE_API_KEY: required(env, 'NEXT_PUBLIC_FIREBASE_API_KEY'),
    VITE_LIVE_FIREBASE_AUTH_DOMAIN: required(
      env,
      'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
    ),
    VITE_LIVE_FIREBASE_APP_ID: required(env, 'NEXT_PUBLIC_FIREBASE_APP_ID'),
    ...(measurementId
      ? {
          VITE_LIVE_FIREBASE_MEASUREMENT_ID: measurementId,
        }
      : {}),
    PUBLIC_LEGAL_OPERATOR_NAME: contact.operatorName,
    PUBLIC_LEGAL_CONTACT_EMAIL: contact.contactEmail,
  });

  log('Checking the existing Cloud Run service...');
  const description = run(
    'gcloud',
    [
      'run',
      'services',
      'describe',
      serviceName,
      `--project=${project}`,
      `--region=${region}`,
      '--format=json',
    ],
    { capture: true },
  );
  const currentService = JSON.parse(description);
  const apiOrigin = validateService(currentService, {
    project,
    webOrigin,
    serviceAccount,
  });
  webEnv.VITE_LIVE_API_ORIGIN = apiOrigin;

  log('Running local checks...');
  run('pnpm', ['exec', 'firebase', '--version']);
  run('pnpm', ['lint']);
  run('pnpm', ['typecheck']);
  run('pnpm', ['test']);
  run('pnpm', ['test:emulator'], {
    env: { ...childEnv, FIREBASE_PROJECT_ID: 'demo-five-people' },
  });
  run('pnpm', ['build']);
  log('Building the production web app...');
  run('pnpm', ['--filter', '@five-people/web', 'build'], { env: webEnv });
  if (
    currentService.spec.template.spec.containers[0].env.some(
      (entry) => entry.name === 'STRIPE_LIVE_ENABLED' && entry.value === 'true',
    )
  ) {
    log('Publishing wallet query indexes before the live API...');
    run('pnpm', [
      'exec',
      'firebase',
      'deploy',
      '--only',
      'firestore:indexes',
      '--project',
      project,
      '--non-interactive',
    ]);
  }

  const image = `${region}-docker.pkg.dev/${project}/five-people/api:deploy-${randomUUID()}`;
  log(
    'Building and deploying the API. Revision overlap can interrupt viewers.',
  );
  run('gcloud', [
    'builds',
    'submit',
    '.',
    `--project=${project}`,
    '--pack',
    `image=${image}`,
    ...(dedicatedBuild === 'true'
      ? [
          `--service-account=projects/${project}/serviceAccounts/${buildServiceAccount}`,
          `--gcs-log-dir=${buildLogsBucket}`,
        ]
      : []),
    '--quiet',
  ]);
  run('gcloud', [
    'run',
    'deploy',
    serviceName,
    `--project=${project}`,
    `--region=${region}`,
    `--image=${image}`,
    '--quiet',
  ]);
  log('Checking the deployed API before publishing Hosting...');
  await checkApi(apiOrigin, webOrigin);
  run('pnpm', [
    'exec',
    'firebase',
    'deploy',
    '--only',
    'hosting',
    '--project',
    project,
    '--non-interactive',
  ]);
  log(`Deployment complete: ${webOrigin}`);
}

function commandRunner(childEnv) {
  return (command, args, options = {}) => {
    const result = spawnSync(command, args, {
      env: options.env ?? childEnv,
      encoding: 'utf8',
      stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(
        `${command} failed with exit status ${result.status ?? 'unknown'}`,
      );
    return result.stdout;
  };
}

export async function checkApi(
  origin,
  allowedOrigin,
  send = fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  let detail = 'no response';
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await send(`${origin}/api/room`, {
        headers: { Origin: allowedOrigin },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        detail = `HTTP ${response.status}`;
      } else if (
        response.headers.get('access-control-allow-origin') !== allowedOrigin
      ) {
        detail = 'invalid CORS response';
      } else {
        const room = await response.json();
        if (
          typeof room?.episode?.id === 'string' &&
          room.episode.id.length > 0 &&
          Number.isSafeInteger(room?.snapshot?.sequence)
        )
          return;
        detail = 'invalid room response';
      }
    } catch {
      detail = 'network error or invalid response';
    }
    if (attempt < 5) await wait(5000);
  }
  throw new Error(
    `API health check failed (${detail}); Hosting was not deployed`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const childEnv = { ...process.env };
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  try {
    await deploy({
      env: process.env,
      childEnv,
      run: commandRunner(childEnv),
      checkApi,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
