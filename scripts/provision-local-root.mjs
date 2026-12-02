import { localEmulatorHost } from '../apps/api/src/root-api.ts';
import { initializeFirebaseAdminAuth } from '../packages/database/src/index.ts';

const projectId =
  process.env.LIVE_FIREBASE_PROJECT_ID || 'demo-five-people-live';
const uid = process.argv[2];
if (
  process.env.NODE_ENV === 'production' ||
  !/^demo-[a-z0-9-]+$/.test(projectId) ||
  !uid ||
  uid.length > 128 ||
  process.argv.length !== 3
) {
  throw new Error('Provide one emulator user UID in a local demo project');
}
process.env.FIREBASE_AUTH_EMULATOR_HOST = localEmulatorHost(
  process.env.LIVE_AUTH_EMULATOR_PORT ?? '9199',
);
const auth = initializeFirebaseAdminAuth(projectId);
const user = await auth.getUser(uid);
await auth.setCustomUserClaims(uid, { ...user.customClaims, root: true });
console.log('Local emulator root claim set. Sign out and sign in again.');
