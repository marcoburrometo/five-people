import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { app, liveConfig } from './live-firebase.js';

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
export { liveConfig };
