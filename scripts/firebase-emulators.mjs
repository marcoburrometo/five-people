import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env.local')) {
  process.loadEnvFile('.env.local');
}

const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
const mode = process.argv[2];
const emulatorArgs = ['--project', projectId, '--only', 'auth,firestore'];

let args;
if (mode === 'start') {
  args = ['emulators:start', ...emulatorArgs];
} else if (mode === 'test') {
  args = ['emulators:exec', ...emulatorArgs, 'pnpm test'];
} else {
  throw new Error('Usage: firebase-emulators.mjs <start|test>');
}

const result = spawnSync('firebase', args, { stdio: 'inherit' });
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
