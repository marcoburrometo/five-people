import { getApps, initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';

const projectId =
  import.meta.env.VITE_LIVE_FIREBASE_PROJECT_ID ?? 'demo-five-people-live';
if (!/^demo-[a-z0-9-]+$/.test(projectId)) {
  throw new Error('The local account client requires a demo Firebase project');
}

const app =
  getApps().find((candidate) => candidate.name === 'five-people-live-auth') ??
  initializeApp(
    {
      apiKey: 'demo-api-key',
      authDomain: 'localhost',
      projectId,
      appId: '1:000000000000:web:five-people-live',
    },
    'five-people-live-auth',
  );
export const auth = getAuth(app);
const authPort = import.meta.env.VITE_LIVE_AUTH_EMULATOR_PORT ?? '9199';
if (
  !/^[0-9]+$/.test(authPort) ||
  Number(authPort) < 1 ||
  Number(authPort) > 65535
) {
  throw new Error('Invalid local Auth emulator port');
}
connectAuthEmulator(auth, `http://127.0.0.1:${Number(authPort)}`, {
  disableWarnings: true,
});

export async function register(email: string, password: string) {
  return createUserWithEmailAndPassword(auth, email, password);
}

export async function signIn(email: string, password: string) {
  return signInWithEmailAndPassword(auth, email, password);
}

export async function signOutAccount() {
  return signOut(auth);
}

export { onAuthStateChanged, type User };
