import { existsSync } from 'node:fs';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (existsSync('.env.local')) {
  process.loadEnvFile('.env.local');
}

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (!emulatorHost) {
  throw new Error('FIRESTORE_EMULATOR_HOST must point to a local emulator');
}
const emulatorHostname = emulatorHost.slice(0, emulatorHost.lastIndexOf(':'));
if (!['localhost', '127.0.0.1', '[::1]'].includes(emulatorHostname)) {
  throw new Error('Refusing to seed a non-local Firestore endpoint');
}

const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';

const app =
  getApps().find((candidate) => candidate.name === 'five-people-seed') ??
  initializeApp({ projectId }, 'five-people-seed');
const firestore = getFirestore(app);
const episodeId = 'seed-episode';
const agents = Array.from({ length: 5 }, (_, index) => ({
  id: `agent-${index + 1}`,
  name: `Agent ${index + 1}`,
  position: { x: index, y: 0 },
  status: 'idle',
}));

await firestore
  .doc(`episodes/${episodeId}/publicSnapshots/0000000000000001`)
  .set({
    version: 1,
    episodeId,
    sequence: 1,
    capturedAt: '2026-01-01T00:00:00.000Z',
    map: { id: 'office', width: 10, height: 8 },
    agents,
    objects: [],
  });
await firestore.doc(`episodes/${episodeId}/publicEvents/seed-event`).set({
  version: 1,
  episodeId,
  eventId: 'seed-event',
  sequence: 1,
  occurredAt: '2026-01-01T00:00:00.000Z',
  type: 'world.weather_changed',
  payload: { weather: 'clear' },
});
console.log(`Seeded emulator project ${projectId} with one public episode.`);
