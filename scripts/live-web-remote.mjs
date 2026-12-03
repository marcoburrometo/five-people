import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const inheritedEnv = { ...process.env };
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const apiOrigin = required('LIVE_REMOTE_API_ORIGIN');
const webOrigin = required('LIVE_REMOTE_WEB_ORIGIN');
const projectId = required('NEXT_PUBLIC_FIREBASE_PROJECT_ID');
if (projectId.startsWith('demo-'))
  throw new Error('Remote web mode requires a non-demo Firebase project');

console.info(
  'Remote web mode uses real Firebase and API data and may incur AI costs.',
);
const child = spawnSync('pnpm', ['--filter', '@five-people/web', 'dev'], {
  stdio: 'inherit',
  env: {
    ...inheritedEnv,
    LIVE_REMOTE_API_ORIGIN: apiOrigin,
    LIVE_REMOTE_WEB_ORIGIN: webOrigin,
    VITE_LIVE_DEV_PROXY: 'true',
    VITE_LIVE_ENV: 'production',
    VITE_LIVE_FIREBASE_PROJECT_ID: projectId,
    VITE_LIVE_FIREBASE_API_KEY: required('NEXT_PUBLIC_FIREBASE_API_KEY'),
    VITE_LIVE_FIREBASE_AUTH_DOMAIN: required(
      'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
    ),
    VITE_LIVE_FIREBASE_APP_ID: required('NEXT_PUBLIC_FIREBASE_APP_ID'),
    ...(process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID
      ? {
          VITE_LIVE_FIREBASE_MEASUREMENT_ID:
            process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
        }
      : {}),
    VITE_LIVE_API_ORIGIN: apiOrigin,
  },
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
