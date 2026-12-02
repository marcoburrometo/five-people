import { randomUUID } from 'node:crypto';
import { SimulationControlSchema } from '@five-people/contracts';
import type { FirestoreSimulationRepository } from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';

export function createAdminApi(
  auth: TokenVerifier,
  repository: Pick<
    FirestoreSimulationRepository,
    'setSimulationRunningAsAdmin'
  >,
  clock: { now(): Date } = { now: () => new Date() },
  newId: () => string = randomUUID,
) {
  return async (
    request: {
      originalUrl?: string;
      method?: string;
      headers: { authorization?: string | string[] };
      body?: unknown;
    },
    response: {
      status(code: number): typeof response;
      json(value: unknown): unknown;
      setHeader?(name: string, value: string): unknown;
    },
    next: () => void,
  ): Promise<unknown> => {
    const path = new URL(request.originalUrl ?? '/', 'http://localhost')
      .pathname;
    if (path !== '/api/root/simulation') return next();
    response.setHeader?.('Cache-Control', 'no-store');
    if (request.method?.toUpperCase() !== 'POST')
      return response.status(405).json({ error: 'Method not allowed' });
    const header = request.headers.authorization;
    const token =
      typeof header === 'string'
        ? /^Bearer ([^\s]+)$/.exec(header)?.[1]
        : undefined;
    if (!token)
      return response.status(401).json({ error: 'Authentication required' });
    let identity: Awaited<ReturnType<TokenVerifier['verifyIdToken']>>;
    try {
      identity = await auth.verifyIdToken(token, true);
    } catch {
      return response
        .status(401)
        .json({ error: 'Invalid authentication token' });
    }
    if (identity.admin !== true)
      return response
        .status(403)
        .json({ error: 'Administrator role required' });
    const parsed = SimulationControlSchema.safeParse(request.body);
    if (!parsed.success)
      return response.status(400).json({ error: 'Invalid simulation state' });
    try {
      return response.json(
        SimulationControlSchema.parse(
          await repository.setSimulationRunningAsAdmin(parsed.data.running, {
            id: newId(),
            actorId: identity.uid,
            at: clock.now().toISOString(),
          }),
        ),
      );
    } catch {
      console.error('Administrative simulation control failed.');
      return response
        .status(503)
        .json({ error: 'Simulation control unavailable' });
    }
  };
}
