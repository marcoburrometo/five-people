import { randomUUID } from 'node:crypto';
import type {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
} from '@five-people/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'reflect-metadata';
import { type WebSocket, WebSocketServer } from 'ws';
import { createAccountApi, type TokenVerifier } from './account-api.ts';
import { createAdminApi } from './admin-api.ts';
import { EventFanout } from './event-fanout.ts';
import { initializeEventStream } from './event-stream.ts';
import type { createLiveProvider } from './provider.ts';
import { LiveRoom } from './room.ts';
import { createRoomStatsApi } from './room-stats.ts';

export async function createProductionServer(options: {
  repository: FirestoreSimulationRepository;
  credits: FirestoreCreditLedger;
  auth: TokenVerifier;
  settings: ReturnType<typeof createLiveProvider>;
  webOrigin: string;
  clock: { now(): Date };
  workerId: string;
  onOwnershipLost: () => void;
}) {
  const { repository, settings, clock } = options;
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
    },
  );
  await repository.claimSingleInstance();
  await room.setViewersPresent(false);

  class AppModule {}
  Module({})(AppModule);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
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
  app.useBodyParser('json', { limit: '16kb' });
  app.use(createAccountApi(options.auth, options.credits));
  app.use(createAdminApi(options.auth, repository, clock, randomUUID));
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
    (
      _request: unknown,
      response: {
        status(code: number): typeof response;
        json(value: unknown): void;
      },
    ) => response.status(503).json({ error: 'Suggestions unavailable' }),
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
