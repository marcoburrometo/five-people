import { randomUUID } from 'node:crypto';
import {
  FirestoreSimulationRepository,
  initializeFirebaseAdmin,
} from '@five-people/database';
import { createLiveProvider } from './provider.ts';
import { LiveRoom } from './room.ts';
import { assertLocalRootEnvironment, localEmulatorHost } from './root-api.ts';

process.env.FIRESTORE_EMULATOR_HOST = localEmulatorHost(
  process.env.LIVE_FIRESTORE_EMULATOR_PORT ?? '8180',
);
process.env.FIREBASE_AUTH_EMULATOR_HOST = localEmulatorHost(
  process.env.LIVE_AUTH_EMULATOR_PORT ?? '9199',
);
const projectId =
  process.env.LIVE_FIREBASE_PROJECT_ID || 'demo-five-people-split';
assertLocalRootEnvironment({
  projectId,
  authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
  bindHost: '127.0.0.1',
  nodeEnv: process.env.NODE_ENV,
});
const clock = { now: () => new Date() };
const settings = createLiveProvider(process.env, fetch, undefined, clock);
const repository = new FirestoreSimulationRepository(
  initializeFirebaseAdmin(projectId),
  {
    enforceCurrentEpisode: true,
    requireViewers: true,
    sharedPresence: true,
    idleSimulation: settings.idleTickMs > 0,
  },
);
const room = new LiveRoom(repository, clock, settings.provider, randomUUID(), {
  ...settings,
  rootInterventions: true,
  episodeRestarts: true,
  scenarioCatalogue: true,
  simulationControls: true,
  requireViewers: true,
  sharedPresence: true,
  random: { next: () => Math.random() },
});
let stopping = false;
let check: Promise<void> | undefined;
const synchronize = async () => {
  try {
    const present = await repository.sharedViewersPresent();
    if (stopping) return;
    await room.setViewersPresent(present);
    if (!stopping)
      void room.tick().catch(() => console.error('Worker tick failed.'));
  } catch {
    console.error('Shared viewer presence unavailable; worker paused.');
    await room.setViewersPresent(false);
  }
};
const tick = () => {
  if (check || stopping) return;
  check = synchronize().finally(() => {
    check = undefined;
  });
};
tick();
const timer = setInterval(tick, settings.tickMs);
const shutdown = async () => {
  stopping = true;
  clearInterval(timer);
  await check;
  await room.setViewersPresent(false);
  await room.stop();
};
process.once('SIGINT', () => void shutdown().then(() => process.exit(0)));
process.once('SIGTERM', () => void shutdown().then(() => process.exit(0)));
