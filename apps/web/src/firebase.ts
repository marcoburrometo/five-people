import { type FirebaseOptions, getApps, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`${name} must be configured`);
  }
  return value;
}

const measurementId = process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID;
const config: FirebaseOptions = {
  apiKey: required(
    'NEXT_PUBLIC_FIREBASE_API_KEY',
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  ),
  authDomain: required(
    'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  ),
  projectId: required(
    'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  ),
  storageBucket: required(
    'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  ),
  messagingSenderId: required(
    'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  ),
  appId: required(
    'NEXT_PUBLIC_FIREBASE_APP_ID',
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  ),
  ...(measurementId ? { measurementId } : {}),
};

const app =
  getApps().find((candidate) => candidate.name === 'five-people-web') ??
  initializeApp(config, 'five-people-web');

export const auth = getAuth(app);
export const firestore = getFirestore(app);

const authEmulatorHost = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;
if (authEmulatorHost) {
  connectAuthEmulator(auth, authEmulatorHost, { disableWarnings: true });
}

const firestoreEmulatorHost = process.env.NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST;
if (firestoreEmulatorHost) {
  const separator = firestoreEmulatorHost.lastIndexOf(':');
  if (separator <= 0) {
    throw new Error(
      'NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST must use the host:port format',
    );
  }
  const host = firestoreEmulatorHost.slice(0, separator);
  const port = Number(firestoreEmulatorHost.slice(separator + 1));
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      'NEXT_PUBLIC_FIRESTORE_EMULATOR_HOST must include a valid port',
    );
  }
  connectFirestoreEmulator(firestore, host, port);
}
