import { randomUUID } from 'node:crypto';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '@five-people/database';
import { productionConfig } from './production-config.ts';
import { createProductionServer } from './production-server.ts';
import { createLiveProvider } from './provider.ts';

const config = productionConfig(process.env);
const clock = { now: () => new Date() };
const settings = createLiveProvider(process.env, fetch, undefined, clock);
const firestore = initializeFirebaseAdmin(config.projectId);
const workerId = randomUUID();
let server: Awaited<ReturnType<typeof createProductionServer>>;
let stopping = false;
const shutdown = (code: number) => {
  if (stopping) return;
  stopping = true;
  void server.stop().then(
    () => process.exit(code),
    () => {
      console.error('Production server shutdown failed.');
      process.exit(1);
    },
  );
};
server = await createProductionServer({
  repository: new FirestoreSimulationRepository(firestore, {
    enforceCurrentEpisode: true,
    requireViewers: true,
    singleInstanceId: workerId,
  }),
  credits: new FirestoreCreditLedger(firestore),
  auth: initializeFirebaseAdminAuth(config.projectId),
  settings,
  clock,
  workerId,
  webOrigin: config.webOrigin,
  onOwnershipLost: () => shutdown(1),
});
await server.listen(config.port, '0.0.0.0');
process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));
