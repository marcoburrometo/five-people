export function productionConfig(env: NodeJS.ProcessEnv): {
  projectId: string;
  port: number;
  webOrigin: string;
} {
  if (env.NODE_ENV !== 'production')
    throw new Error('Production runtime requires NODE_ENV=production');
  if (
    env.FIRESTORE_EMULATOR_HOST !== undefined ||
    env.FIREBASE_AUTH_EMULATOR_HOST !== undefined
  )
    throw new Error('Production runtime cannot use Firebase emulators');
  if (env.LIVE_SINGLE_INSTANCE_CONFIRMED !== 'true')
    throw new Error(
      'Production runtime requires single-instance configuration',
    );
  if (env.STRIPE_TEST_ENABLED && env.STRIPE_TEST_ENABLED !== 'false')
    throw new Error('Stripe is unavailable in the production runtime');
  const projectId = env.GOOGLE_CLOUD_PROJECT;
  if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId))
    throw new Error('GOOGLE_CLOUD_PROJECT must be a production project ID');
  if (projectId.startsWith('demo-'))
    throw new Error('Production runtime cannot use a demo project');
  const rawPort = env.PORT ?? '8080';
  const port = Number(rawPort);
  if (!/^[0-9]+$/.test(rawPort) || port < 1 || port > 65535)
    throw new Error('PORT must be a valid port');
  const originValue = env.LIVE_WEB_ORIGIN;
  if (!originValue || originValue.trim() !== originValue)
    throw new Error('LIVE_WEB_ORIGIN must be an HTTPS origin');
  const origin = new URL(originValue);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('LIVE_WEB_ORIGIN must be an HTTPS origin');
  return { projectId, port, webOrigin: origin.origin };
}
