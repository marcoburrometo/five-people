import { randomUUID } from 'node:crypto';
import type {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
} from '@five-people/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'reflect-metadata';
import type { WalletConfig } from '@five-people/contracts';
import { type WebSocket, WebSocketServer } from 'ws';
import { createAccountApi, type TokenVerifier } from './account-api.ts';
import { createAdminApi } from './admin-api.ts';
import { EventFanout } from './event-fanout.ts';
import { initializeEventStream } from './event-stream.ts';
import type { createLiveProvider } from './provider.ts';
import { EpisodeRecaps } from './recaps.ts';
import { createReplayCatalogApi } from './replay-catalog-api.ts';
import { LiveRoom } from './room.ts';
import { createRoomStatsApi } from './room-stats.ts';
import {
  createRootDiagnostics,
  type RootDiagnostics,
} from './root-diagnostics.ts';
import type { WalletCheckoutProvider } from './stripe-wallet.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';
import { createWalletApi } from './wallet-api.ts';

export async function createProductionServer(options: {
  repository: FirestoreSimulationRepository;
  credits: FirestoreCreditLedger;
  auth: TokenVerifier;
  settings: ReturnType<typeof createLiveProvider>;
  webOrigin: string;
  clock: { now(): Date };
  workerId: string;
  onOwnershipLost: () => void;
  rootDiagnostics?: RootDiagnostics;
  moderate?: SuggestionModerator;
  wallet?: {
    store: FirestoreWallet;
    provider: WalletCheckoutProvider;
    config: WalletConfig;
    projectId: string;
  };
}) {
  if (options.wallet && !options.moderate)
    throw new Error('Live wallet requires moderation');
  const { repository, settings, clock } = options;
  const rootDiagnostics =
    options.rootDiagnostics ?? createRootDiagnostics(clock);
  const viewers = new Set<WebSocket>();
  const room = new LiveRoom(
    repository,
    clock,
    settings.provider,
    options.workerId,
    {
      ...settings,
      simulationControls: true,
      requireViewers: true,
      rootInterventions: true,
      episodeRestarts: true,
      scenarioCatalogue: true,
      rootDiagnostics,
    },
  );
  await repository.claimSingleInstance();
  await room.setViewersPresent(false);

  class AppModule {}
  Module({})(AppModule);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    rawBody: true,
  });
  let stopping = false;
  app.use(
    (
      request: { headers: { origin?: string }; method?: string },
      response: {
        setHeader(name: string, value: string): void;
        status(code: number): typeof response;
        json(value: unknown): unknown;
        end(): void;
      },
      next: () => void,
    ) => {
      const origin = request.headers.origin;
      response.setHeader('Vary', 'Origin');
      if (stopping)
        return response.status(503).json({ error: 'Service unavailable' });
      if (origin && origin !== options.webOrigin)
        return response.status(403).json({ error: 'Origin not allowed' });
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader(
          'Access-Control-Allow-Methods',
          'GET, POST, OPTIONS',
        );
        response.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type',
        );
      }
      if (request.method === 'OPTIONS') {
        response.status(204).end();
        return;
      }
      next();
    },
  );
  app.useBodyParser('json', { limit: options.wallet ? '256kb' : '16kb' });
  let walletSweep: Promise<unknown> | undefined;
  let lastRecovery = 0;
  const settleWallet = () => {
    if (stopping || !options.wallet || walletSweep) return;
    const wallet = options.wallet;
    walletSweep = (async () => {
      await wallet.store.settlePending(100, clock.now());
      if (
        wallet.provider.recover &&
        clock.now().getTime() >= lastRecovery + 30_000
      ) {
        lastRecovery = clock.now().getTime();
        await wallet.provider.recover();
      }
    })()
      .catch(() => console.error('Live wallet settlement failed; will retry.'))
      .finally(() => {
        walletSweep = undefined;
      });
  };
  if (options.wallet) {
    const moderate = options.moderate;
    if (!moderate) throw new Error('Live wallet requires moderation');
    app.use(
      createWalletApi(
        options.auth,
        options.wallet.store,
        options.credits,
        options.wallet.provider,
        moderate,
        options.wallet.config,
        {
          live: true,
          projectId: options.wallet.projectId,
          nodeEnv: 'production',
        },
        clock,
      ),
    );
  }
  const walletTimer = options.wallet
    ? setInterval(settleWallet, 5000)
    : undefined;
  app.use(createAccountApi(options.auth, options.credits, false, true));
  app.use(
    createAdminApi(options.auth, repository, clock, randomUUID, {
      queue: repository,
      room,
      diagnostics: rootDiagnostics,
      ...(options.moderate ? { moderate: options.moderate } : {}),
    }),
  );
  app.use(
    '/api/stats',
    createRoomStatsApi({
      workerStartedAt: clock.now().toISOString(),
      viewerCount: () => viewers.size,
      contributorCount: () => repository.countSuggestionContributors(),
    }),
  );
  app.use(
    '/api/simulation',
    async (
      _request: unknown,
      response: {
        json(value: unknown): void;
        status(code: number): typeof response;
      },
    ) => {
      try {
        response.json(await room.simulationControl());
      } catch {
        console.error('Simulation status unavailable.');
        response.status(503).json({ error: 'Simulation status unavailable' });
      }
    },
  );
  app.use(
    '/api/suggestions/queue',
    async (
      request: { method?: string },
      response: {
        status(code: number): typeof response;
        setHeader(name: string, value: string): void;
        json(value: unknown): void;
      },
    ) => {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method?.toUpperCase() !== 'GET')
        return response.status(405).json({ error: 'Method not allowed' });
      try {
        const episode = await room.currentEpisode();
        return response.json(
          await repository.publicSuggestionQueue(episode.id),
        );
      } catch {
        console.error('Suggestion queue unavailable.');
        return response.status(503).json({ error: 'Suggestions unavailable' });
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
      request: { method?: string },
      response: {
        setHeader(name: string, value: string): void;
        json(value: unknown): void;
        status(code: number): typeof response;
      },
    ) => {
      response.setHeader('Cache-Control', 'no-store');
      if (request.method?.toUpperCase() !== 'GET')
        return response.status(405).json({ error: 'Method not allowed' });
      try {
        return response.json(await room.publicPremise());
      } catch {
        console.error('Public premise unavailable.');
        return response
          .status(503)
          .json({ error: 'Public premise unavailable' });
      }
    },
  );
  app.use(
    '/api/room',
    async (
      _request: unknown,
      response: {
        json(value: unknown): void;
        status(code: number): typeof response;
      },
    ) => {
      try {
        response.json(await room.snapshot());
      } catch {
        console.error('Snapshot unavailable.');
        response.status(503).json({ error: 'Room unavailable' });
      }
    },
  );
  app.use(
    '/api/replay',
    async (
      _request: unknown,
      response: {
        json(value: unknown): void;
        status(code: number): typeof response;
      },
    ) => {
      try {
        response.json(await room.replay());
      } catch {
        console.error('Replay unavailable.');
        response.status(503).json({ error: 'Replay unavailable' });
      }
    },
  );

  const sockets = new WebSocketServer({
    server: app.getHttpServer(),
    path: '/api/events',
    verifyClient: ({ origin }: { origin: string }) =>
      !stopping && origin === options.webOrigin,
  });
  const fanout = new EventFanout(room);
  let ownershipCheck: Promise<void> | undefined;
  const tick = () => {
    void room.tick().catch(() => console.error('Simulation tick failed.'));
  };
  sockets.on('connection', (socket, request) => {
    void initializeEventStream(socket, request.url, {
      room,
      fanout,
      viewers,
      shuttingDown: () => stopping,
      onPresenceChange(present) {
        void room.setViewersPresent(present).then(
          () => {
            if (present && !stopping) tick();
          },
          () => console.error('Viewer presence synchronization failed.'),
        );
      },
    });
  });
  tick();
  const timer = setInterval(tick, settings.tickMs);
  const ownershipTimer = setInterval(() => {
    if (stopping || ownershipCheck) return;
    let deadline: ReturnType<typeof setTimeout>;
    ownershipCheck = Promise.race([
      repository.assertSingleInstanceOwnership(),
      new Promise<void>((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error('Ownership verification timed out')),
          5000,
        );
      }),
    ])
      .catch(() => {
        if (stopping) return;
        console.error('Single-instance ownership lost or unavailable.');
        stopping = true;
        fanout.stop();
        for (const socket of sockets.clients) socket.terminate();
        options.onOwnershipLost();
      })
      .finally(() => {
        clearTimeout(deadline);
        ownershipCheck = undefined;
      });
  }, 1000);
  return {
    async listen(port: number, host: string) {
      await app.listen(port, host);
      return app.getHttpServer().address();
    },
    async stop() {
      stopping = true;
      clearInterval(timer);
      clearInterval(ownershipTimer);
      if (walletTimer) clearInterval(walletTimer);
      await walletSweep;
      fanout.stop();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      await ownershipCheck;
      try {
        await room.setViewersPresent(false);
      } finally {
        try {
          await room.stop();
        } finally {
          await app.close();
        }
      }
    },
  };
}
