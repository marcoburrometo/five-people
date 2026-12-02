import { randomUUID } from 'node:crypto';
import { createScriptedFakeProvider } from '@five-people/ai-provider';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '@five-people/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import 'reflect-metadata';
import { WebSocket, WebSocketServer } from 'ws';
import { createAccountApi } from './account-api.ts';
import { episodeAt, LiveRoom } from './room.ts';

process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9199';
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
const firestore = initializeFirebaseAdmin(projectId);
const credits = new FirestoreCreditLedger(firestore);
const provider = createScriptedFakeProvider((context) => {
  const lines = [
    'We should review the launch plan together.',
    'Does anyone have an update for the meeting?',
    'Let us make sure the numbers are correct.',
    'I have a question about the deadline.',
    'We can work this out as a team.',
  ];
  return {
    output: {
      action:
        context.sequence % 3 === 0
          ? {
              type: 'MOVE_TO',
              position: {
                x: context.self.position.x,
                y: context.self.position.y === 1 ? 2 : 1,
              },
            }
          : { type: 'SPEAK', text: lines[context.sequence % lines.length] },
    },
    usage: { inputTokens: 0, outputTokens: 0 },
  };
});
const room = new LiveRoom(
  new FirestoreSimulationRepository(firestore),
  clock,
  provider,
  randomUUID(),
);

class AppModule {}
Module({})(AppModule);
const app = await NestFactory.create(AppModule);
app.use(createAccountApi(initializeFirebaseAdminAuth(projectId), credits));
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
sockets.on('connection', (socket, request) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const episode = url.searchParams.get('episode');
  const rawCursor = url.searchParams.get('after');
  const cursor =
    rawCursor !== null && /^\d+$/.test(rawCursor) ? Number(rawCursor) : NaN;
  if (
    !episode ||
    episode !== episodeAt(clock.now()).id ||
    !Number.isSafeInteger(cursor)
  ) {
    socket.close(1008, 'Invalid episode or cursor');
    return;
  }
  let next = cursor;
  let reading = false;
  const poll = async () => {
    if (reading || socket.readyState !== WebSocket.OPEN) return;
    reading = true;
    try {
      if (episodeAt(clock.now()).id !== episode) {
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
      } while (fullPage && episodeAt(clock.now()).id === episode);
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
});
const tick = () =>
  void room
    .tick()
    .catch((error: unknown) => console.error('Worker tick failed:', error));
tick();
const timer = setInterval(tick, 3000);
const shutdown = async () => {
  clearInterval(timer);
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  await room.stop();
  await app.close();
};
process.once('SIGINT', () => void shutdown().then(() => process.exit(0)));
process.once('SIGTERM', () => void shutdown().then(() => process.exit(0)));
