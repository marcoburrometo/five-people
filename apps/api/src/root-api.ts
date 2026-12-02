import { RootInterventionRequestSchema } from '@five-people/contracts';
import { InterventionQueueError } from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';

export function assertLocalRootEnvironment(settings: {
  projectId: string;
  authHost: string | undefined;
  firestoreHost: string | undefined;
  bindHost: string;
  nodeEnv: string | undefined;
}) {
  if (
    !/^demo-[a-z0-9-]+$/.test(settings.projectId) ||
    settings.authHost !== '127.0.0.1:9199' ||
    settings.firestoreHost !== '127.0.0.1:8180' ||
    settings.bindHost !== '127.0.0.1' ||
    settings.nodeEnv === 'production'
  ) {
    throw new Error('Root interventions require the local demo emulators');
  }
}

export function createRootApi(
  auth: TokenVerifier,
  queue: {
    enqueueRootIntervention(userId: string, value: unknown): Promise<unknown>;
  },
  settings: Parameters<typeof assertLocalRootEnvironment>[0],
) {
  assertLocalRootEnvironment(settings);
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
    },
    next: () => void,
  ) => {
    if (
      new URL(request.originalUrl ?? '/', 'http://localhost').pathname !==
      '/api/root/interventions'
    ) {
      next();
      return;
    }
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
    if (identity.root !== true)
      return response.status(403).json({ error: 'Root role required' });
    const parsed = RootInterventionRequestSchema.safeParse(request.body);
    if (!parsed.success)
      return response.status(400).json({ error: 'Invalid intervention' });
    try {
      return response.json(
        await queue.enqueueRootIntervention(identity.uid, parsed.data),
      );
    } catch (error) {
      if (error instanceof InterventionQueueError)
        return response.status(409).json({ error: error.message });
      console.error('Root intervention enqueue failed:', error);
      return response
        .status(503)
        .json({ error: 'Intervention service unavailable' });
    }
  };
}
