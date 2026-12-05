import { randomUUID } from 'node:crypto';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
  INITIAL_SPECTATOR_CREDITS,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '@five-people/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'reflect-metadata';
import { type WebSocket, WebSocketServer } from 'ws';
import { createAccountApi } from './account-api.ts';
import { EventFanout } from './event-fanout.ts';
import { initializeEventStream } from './event-stream.ts';
import { createGeminiBudget, createLiveProvider } from './provider.ts';
import { EpisodeRecaps } from './recaps.ts';
import { createInitialGrantEligibility } from './registration-grant.ts';
import { createReplayCatalogApi } from './replay-catalog-api.ts';
import { LiveRoom } from './room.ts';
import { createRoomStatsApi } from './room-stats.ts';
import {
  assertLocalRootEnvironment,
  createRootApi,
  localEmulatorHost,
} from './root-api.ts';
import { createRootDiagnostics } from './root-diagnostics.ts';
import { SharedPresencePublisher } from './shared-presence.ts';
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
const splitGateway = process.env.LIVE_SPLIT_GATEWAY === 'true';
if (
  process.env.LIVE_SPLIT_GATEWAY !== undefined &&
  !['true', 'false'].includes(process.env.LIVE_SPLIT_GATEWAY)
)
  throw new Error('LIVE_SPLIT_GATEWAY must be true or false');
if (
  splitGateway &&
  ((process.env.LIVE_AI_PROVIDER ?? 'fake') !== 'fake' ||
    process.env.STRIPE_TEST_ENABLED === 'true')
)
  throw new Error('The split emulator gateway requires fake AI and no Stripe');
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
const auth = initializeFirebaseAdminAuth(projectId);
const credits = new FirestoreCreditLedger(firestore, {
  initialGrant: INITIAL_SPECTATOR_CREDITS,
  initialGrantEligible: createInitialGrantEligibility(auth),
});
const repository = new FirestoreSimulationRepository(firestore, {
  enforceCurrentEpisode: true,
  requireViewers: true,
  sharedPresence: splitGateway,
  idleSimulation: settings.idleTickMs > 0,
});
const rootDiagnostics = createRootDiagnostics({ now: () => new Date() });
const room = new LiveRoom(repository, clock, settings.provider, randomUUID(), {
  ...settings,
  rootInterventions: true,
  rootDiagnostics,
  episodeRestarts: true,
  scenarioCatalogue: true,
  simulationControls: true,
  requireViewers: true,
  sharedPresence: splitGateway,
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
  !splitGateway &&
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
if (splitGateway) {
  app.use(
    '/api/stats',
    (
      _req: unknown,
      res: { status(code: number): { json(value: unknown): void } },
    ) => res.status(503).json({ error: 'Shared room statistics unavailable' }),
  );
} else {
  app.use(
    '/api/stats',
    createRoomStatsApi({
      workerStartedAt,
      viewerCount: () => viewers.size,
      contributorCount: () => repository.countSuggestionContributors(),
    }),
  );
}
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
  '/api/replays',
  createReplayCatalogApi({
    room,
    recaps: new EpisodeRecaps(
      room,
      repository,
      settings.recapProvider,
      clock,
    ),
  }),
);
app.use(
  '/api/episode-premise',
  async (
    req: { method?: string },
    res: {
      setHeader(name: string, value: string): void;
      json(value: unknown): void;
      status(code: number): { json(value: unknown): void };
    },
  ) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method?.toUpperCase() !== 'GET')
      return res.status(405).json({ error: 'Method not allowed' });
    try {
      return res.json(await room.publicPremise());
    } catch {
      console.error('Public premise unavailable.');
      return res.status(503).json({ error: 'Public premise unavailable' });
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
const fanout = new EventFanout(room);
const gatewayId = randomUUID();
const publisher = splitGateway
  ? new SharedPresencePublisher(viewers, (present) =>
      repository.setGatewayViewers(gatewayId, present),
    )
  : undefined;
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
  void initializeEventStream(socket, request.url, {
    room,
    fanout,
    viewers,
    shuttingDown: () => shuttingDown,
    onPresenceChange(present) {
      if (publisher) {
        publisher.request();
        return;
      }
      void room.setViewersPresent(present).then(
        () => {
          if (present && !shuttingDown) tick();
        },
        () => console.error('Viewer presence synchronization failed.'),
      );
    },
  });
});
if (!splitGateway) tick();
const timer = splitGateway ? undefined : setInterval(tick, settings.tickMs);
const shutdown = async () => {
  shuttingDown = true;
  if (timer) clearInterval(timer);
  if (walletSweep) clearInterval(walletSweep);
  fanout.stop();
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  if (publisher) await publisher.stop();
  else await room.setViewersPresent(false);
  await room.stop();
  await app.close();
};
process.once('SIGINT', () => void shutdown().then(() => process.exit(0)));
process.once('SIGTERM', () => void shutdown().then(() => process.exit(0)));
