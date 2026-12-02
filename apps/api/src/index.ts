import { randomUUID } from 'node:crypto';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '@five-people/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'reflect-metadata';
import { WebSocket, WebSocketServer } from 'ws';
import { createAccountApi } from './account-api.ts';
import { createGeminiBudget, createLiveProvider } from './provider.ts';
import { LiveRoom } from './room.ts';
import { createRoomStatsApi, trackRoomViewer } from './room-stats.ts';
import {
  assertLocalRootEnvironment,
  createRootApi,
  localEmulatorHost,
} from './root-api.ts';
import { createRootDiagnostics } from './root-diagnostics.ts';
import {
  createStripeWalletProvider,
  stripeWalletSettings,
} from './stripe-wallet.ts';
import { createSuggestionModerator } from './suggestion-moderation.ts';
import { createWalletApi } from './wallet-api.ts';

process.env.FIRESTORE_EMULATOR_HOST = localEmulatorHost(
  process.env.LIVE_FIRESTORE_EMULATOR_PORT ?? '8180',
);
process.env.FIREBASE_AUTH_EMULATOR_HOST = localEmulatorHost(
  process.env.LIVE_AUTH_EMULATOR_PORT ?? '9199',
);
const projectId =
  process.env.LIVE_FIREBASE_PROJECT_ID || 'demo-five-people-live';
if (!/^demo-[a-z0-9-]+$/.test(projectId)) {
  throw new Error('The local room requires a demo Firebase project ID');
}
const port = Number(process.env.LIVE_API_PORT ?? '3001');
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error('LIVE_API_PORT must be a valid port');
}
const clock = { now: () => new Date() };
const workerStartedAt = clock.now().toISOString();
const viewers = new Set<WebSocket>();
const localRootSettings = {
  projectId,
  authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
  bindHost: '127.0.0.1',
  nodeEnv: process.env.NODE_ENV,
};
assertLocalRootEnvironment(localRootSettings);
const settings = createLiveProvider(process.env, fetch, undefined, clock);
const firestore = initializeFirebaseAdmin(projectId);
const credits = new FirestoreCreditLedger(firestore);
const repository = new FirestoreSimulationRepository(firestore, {
  enforceCurrentEpisode: true,
  requireViewers: true,
});
const rootDiagnostics = createRootDiagnostics({ now: () => new Date() });
const room = new LiveRoom(repository, clock, settings.provider, randomUUID(), {
  ...settings,
  rootInterventions: true,
  rootDiagnostics,
  episodeRestarts: true,
  simulationControls: true,
  requireViewers: true,
  random: { next: () => Math.random() },
});
await room.setViewersPresent(false);

class AppModule {}
Module({})(AppModule);
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  bodyParser: false,
  rawBody: true,
});
app.useBodyParser('json', { limit: '16kb' });
const auth = initializeFirebaseAdminAuth(projectId);
const paymentSettings = stripeWalletSettings(process.env);
const moderationModel =
  process.env.SUGGESTION_MODERATION_MODEL?.trim() ||
  process.env.GEMINI_MODEL?.trim();
if (
  settings.kind === 'gemini' &&
  moderationModel !== process.env.GEMINI_MODEL?.trim()
) {
  throw new Error(
    'SUGGESTION_MODERATION_MODEL must match GEMINI_MODEL for budget accounting',
  );
}
let moderationBudget = settings.kind === 'gemini' ? settings.budget : undefined;
if (
  settings.kind === 'fake' &&
  moderationModel &&
  process.env.GEMINI_API_KEY?.trim()
) {
  try {
    moderationBudget = createGeminiBudget(process.env);
  } catch {
    console.error(
      'Suggestion moderation unavailable: configure the Gemini budget and token prices.',
    );
  }
}
const moderationAccountingBudget = moderationBudget;
const moderator =
  moderationAccountingBudget &&
  moderationModel &&
  process.env.GEMINI_API_KEY?.trim()
    ? createSuggestionModerator(
        { apiKey: process.env.GEMINI_API_KEY, model: moderationModel },
        fetch,
        {
          budget: moderationAccountingBudget,
          clock,
          onUsage: (inputTokens, outputTokens) =>
            rootDiagnostics.record({
              kind: 'provider-usage',
              purpose: 'moderation',
              provider: 'gemini',
              inputTokens,
              outputTokens,
              estimatedCost:
                inputTokens *
                  moderationAccountingBudget.options.inputCostPerToken +
                outputTokens *
                  moderationAccountingBudget.options.outputCostPerToken,
            }),
        },
      )
    : undefined;
let walletSweep: ReturnType<typeof setInterval> | undefined;
if (paymentSettings) {
  const wallet = new FirestoreWallet(firestore, credits);
  app.use(
    createWalletApi(
      auth,
      wallet,
      credits,
      createStripeWalletProvider(paymentSettings),
      moderator ??
        (async () => {
          throw new Error('Suggestion moderation unavailable');
        }),
      {
        currency: paymentSettings.currency,
        suggestionCost: paymentSettings.suggestionCost,
        packs: paymentSettings.packs,
      },
      localRootSettings,
      clock,
    ),
  );
  // Settles held suggestion credits even when the owner is not polling.
  walletSweep = setInterval(() => {
    wallet.settlePending().catch(() => {
      console.error('Wallet settlement sweep failed; it will retry.');
    });
  }, 5000);
}
app.use(createAccountApi(auth, credits, true));
app.use(
  createRootApi(
    auth,
    repository,
    localRootSettings,
    rootDiagnostics,
    room,
    moderator,
  ),
);
app.use(
  '/api/stats',
  createRoomStatsApi({
    workerStartedAt,
    viewerCount: () => viewers.size,
    contributorCount: () => repository.countSuggestionContributors(),
  }),
);
app.use(
  '/api/replay',
  async (
    _req: unknown,
    res: {
      json(value: unknown): void;
      status(code: number): { json(value: unknown): void };
    },
  ) => {
    try {
      res.json(await room.replay());
    } catch (error) {
      console.error('Replay failed:', error);
      res.status(503).json({ error: 'Replay unavailable' });
    }
  },
);
app.use(
  '/api/room',
  async (
    _req: unknown,
    res: {
      json(value: unknown): void;
      status(code: number): { json(value: unknown): void };
    },
  ) => {
    try {
      res.json(await room.snapshot());
    } catch (error) {
      console.error('Snapshot failed:', error);
      res.status(503).json({ error: 'Room unavailable' });
    }
  },
);
await app.listen(port, '127.0.0.1');
const sockets = new WebSocketServer({
  server: app.getHttpServer(),
  path: '/api/events',
});
const EVENT_PAGE_SIZE = 100;
let shuttingDown = false;
const tick = () =>
  void room
    .tick()
    .catch((error: unknown) =>
      console.error(
        'Worker tick failed:',
        error instanceof TypeError
          ? 'TypeError'
          : error instanceof RangeError
            ? 'RangeError'
            : 'Error',
      ),
    );
sockets.on('connection', (socket, request) => {
  void initializeStream(socket, request.url);
});
async function initializeStream(
  socket: WebSocket,
  requestUrl: string | undefined,
) {
  const url = new URL(requestUrl ?? '/', 'http://localhost');
  const episode = url.searchParams.get('episode');
  const rawCursor = url.searchParams.get('after');
  const cursor =
    rawCursor !== null && /^\d+$/.test(rawCursor) ? Number(rawCursor) : NaN;
  if (!episode || !Number.isSafeInteger(cursor)) {
    socket.close(1008, 'Invalid episode or cursor');
    return;
  }
  try {
    if ((await room.currentEpisode()).id !== episode) {
      socket.close(4001, 'Episode changed');
      return;
    }
  } catch (error) {
    console.error('Event stream initialization failed:', error);
    socket.close(1011, 'Event stream unavailable');
    return;
  }
  if (socket.readyState !== WebSocket.OPEN || shuttingDown) return;
  trackRoomViewer(socket, viewers, 15_000, (present) => {
    void room.setViewersPresent(present).then(
      () => {
        if (present && !shuttingDown) tick();
      },
      () => console.error('Viewer presence synchronization failed.'),
    );
  });
  let next = cursor;
  let reading = false;
  const poll = async () => {
    if (reading || socket.readyState !== WebSocket.OPEN) return;
    reading = true;
    try {
      if ((await room.currentEpisode()).id !== episode) {
        socket.close(4001, 'Episode changed');
        return;
      }
      let fullPage = false;
      do {
        const events = await room.events(episode, next, EVENT_PAGE_SIZE);
        for (const event of events) {
          if (socket.readyState !== WebSocket.OPEN) return;
          if (event.sequence !== next + 1)
            throw new Error('Noncontiguous public event log');
          socket.send(JSON.stringify(event));
          next = event.sequence;
        }
        fullPage = events.length === EVENT_PAGE_SIZE;
      } while (fullPage && (await room.currentEpisode()).id === episode);
    } catch (error) {
      console.error('Event stream failed:', error);
      socket.close(1011, 'Event stream unavailable');
    } finally {
      reading = false;
    }
  };
  const timer = setInterval(() => void poll(), 500);
  socket.on('close', () => clearInterval(timer));
  void poll();
}
tick();
const timer = setInterval(tick, settings.tickMs);
const shutdown = async () => {
  shuttingDown = true;
  clearInterval(timer);
  if (walletSweep) clearInterval(walletSweep);
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  await room.setViewersPresent(false);
  await room.stop();
  await app.close();
};
process.once('SIGINT', () => void shutdown().then(() => process.exit(0)));
process.once('SIGTERM', () => void shutdown().then(() => process.exit(0)));
