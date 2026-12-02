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
import { parseLiveConfig } from './live-config.js';

export const liveConfig = parseLiveConfig(import.meta.env);

const app =
  getApps().find((candidate) => candidate.name === 'five-people-live-auth') ??
  initializeApp(
    liveConfig.kind === 'local'
      ? {
          apiKey: 'demo-api-key',
          authDomain: 'localhost',
          projectId: liveConfig.projectId,
          appId: '1:000000000000:web:five-people-live',
        }
      : {
          apiKey: liveConfig.apiKey,
          authDomain: liveConfig.authDomain,
          projectId: liveConfig.projectId,
          appId: liveConfig.appId,
        },
    'five-people-live-auth',
  );
export const auth = getAuth(app);
if (liveConfig.kind === 'local') {
  connectAuthEmulator(auth, `http://127.0.0.1:${liveConfig.authPort}`, {
    disableWarnings: true,
  });
}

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
