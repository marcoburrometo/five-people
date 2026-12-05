import {
  PublicSimulationStatusSchema,
  PublishCastRequestSchema,
  PublishPremiseRequestSchema,
  RootEpisodeRestartRequestSchema,
  RootInitialSetupSchema,
  RootInterventionRequestSchema,
  SimulationControlSchema,
} from '@five-people/contracts';
import {
  EpisodeRestartConflictError,
  InterventionQueueError,
} from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';
import { UnsafePublicPremiseError } from './room.ts';
import type { RootDiagnostics } from './root-diagnostics.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';

export function localEmulatorHost(portValue: string): string {
  if (!/^[0-9]+$/.test(portValue)) throw new Error('Invalid emulator port');
  const port = Number(portValue);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid emulator port');
  }
  return `127.0.0.1:${port}`;
}

function isLocalEmulatorHost(value: string | undefined): boolean {
  const port = /^127\.0\.0\.1:([0-9]+)$/.exec(value ?? '')?.[1];
  if (!port) return false;
  const number = Number(port);
  return Number.isSafeInteger(number) && number >= 1 && number <= 65535;
}

export function assertLocalRootEnvironment(settings: {
  projectId: string;
  authHost: string | undefined;
  firestoreHost: string | undefined;
  bindHost: string;
  nodeEnv: string | undefined;
}) {
  if (
    !/^demo-[a-z0-9-]+$/.test(settings.projectId) ||
    !isLocalEmulatorHost(settings.authHost) ||
    !isLocalEmulatorHost(settings.firestoreHost) ||
    settings.bindHost !== '127.0.0.1' ||
    settings.nodeEnv === 'production'
  ) {
    throw new Error('Root interventions require the local demo emulators');
  }
}

export function createRootApi(
  auth: TokenVerifier,
  queue: {
    enqueueRootIntervention(
      userId: string,
      value: unknown,
    ): Promise<{ sequence: number; duplicate: boolean }>;
    existingRootIntervention?(
      userId: string,
      value: unknown,
    ): Promise<{ sequence: number; duplicate: boolean } | undefined>;
    publicSuggestionQueue(episodeId?: string): Promise<unknown>;
  },
  settings: Parameters<typeof assertLocalRootEnvironment>[0],
  diagnostics?: RootDiagnostics,
  restart?: {
    restartEpisode(
      userId: string,
      value: unknown,
    ): Promise<{ episodeId: string; duplicate: boolean }>;
    currentEpisode?(): Promise<{ id: string }>;
    existingEpisodeRestart?(
      userId: string,
      value: unknown,
    ): Promise<{ episodeId: string; duplicate: boolean } | undefined>;
    initialSetup?(): Promise<unknown>;
    validatePublicPremise?(value: unknown): Promise<unknown>;
    publishPremise?(value: unknown): Promise<unknown>;
    draftCast?(expectedEpisodeId: string): Promise<unknown>;
    validatePublicCast?(value: unknown): Promise<unknown>;
    publishCast?(value: unknown): Promise<unknown>;
    simulationControl?(): Promise<{
      running: boolean;
      waitingForViewers: boolean;
    }>;
    setSimulationRunning?(running: boolean): Promise<{ running: boolean }>;
  },
  moderate?: SuggestionModerator,
) {
  assertLocalRootEnvironment(settings);
  const moderateSuggestion = async (text: string) => {
    if (!moderate) return 'unavailable' as const;
    try {
      return (await moderate(text))
        ? ('allowed' as const)
        : ('rejected' as const);
    } catch {
      console.error('Suggestion moderation unavailable; request denied.');
      return 'unavailable' as const;
    }
  };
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
  ) => {
    const path = new URL(request.originalUrl ?? '/', 'http://localhost')
      .pathname;
    if (path === '/api/simulation') {
      if (request.method?.toUpperCase() !== 'GET')
        return response.status(405).json({ error: 'Method not allowed' });
      response.setHeader?.('Cache-Control', 'no-store');
      try {
        if (!restart?.simulationControl) throw new Error('Control unavailable');
        return response.json(
          PublicSimulationStatusSchema.parse(await restart.simulationControl()),
        );
      } catch {
        console.error('Simulation status unavailable.');
        return response
          .status(503)
          .json({ error: 'Simulation status unavailable' });
      }
    }
    if (path === '/api/suggestions/queue') {
      if (request.method?.toUpperCase() !== 'GET')
        return response.status(405).json({ error: 'Method not allowed' });
      response.setHeader?.('Cache-Control', 'no-store');
      try {
        const episode = await restart?.currentEpisode?.();
        return response.json(await queue.publicSuggestionQueue(episode?.id));
      } catch {
        console.error('Suggestion queue unavailable.');
        return response
          .status(503)
          .json({ error: 'Suggestion queue unavailable' });
      }
    }
    if (
      path !== '/api/root/interventions' &&
      path !== '/api/root/diagnostics' &&
      path !== '/api/root/restart' &&
      path !== '/api/root/publish-premise' &&
      path !== '/api/root/draft-cast' &&
      path !== '/api/root/publish-cast' &&
      path !== '/api/root/initial-setup' &&
      path !== '/api/root/simulation'
    ) {
      next();
      return;
    }
    if (
      request.method?.toUpperCase() !==
      (path === '/api/root/diagnostics' || path === '/api/root/initial-setup'
        ? 'GET'
        : 'POST')
    )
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
    response.setHeader?.('Cache-Control', 'no-store');
    if (path === '/api/root/initial-setup') {
      try {
        if (!restart?.initialSetup)
          throw new Error('Initial setup unavailable');
        return response.json(
          RootInitialSetupSchema.parse(await restart.initialSetup()),
        );
      } catch {
        console.error('Initial episode setup unavailable.');
        return response
          .status(503)
          .json({ error: 'Initial setup unavailable' });
      }
    }
    if (path === '/api/root/draft-cast') {
      const parsed = PublishPremiseRequestSchema.pick({
        expectedEpisodeId: true,
      }).safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid episode' });
      try {
        if (!restart?.draftCast)
          throw new Error('Cast profile generation unavailable');
        return response.json(
          await restart.draftCast(parsed.data.expectedEpisodeId),
        );
      } catch (error) {
        if (error instanceof EpisodeRestartConflictError)
          return response.status(409).json({ error: 'Episode changed' });
        console.error('Cast profile generation failed.');
        return response
          .status(503)
          .json({ error: 'Cast profile generation unavailable' });
      }
    }
    if (path === '/api/root/publish-cast') {
      const parsed = PublishCastRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid cast profiles' });
      if (!restart?.validatePublicCast || !restart.publishCast)
        return response
          .status(503)
          .json({ error: 'Cast profile publication unavailable' });
      try {
        await restart.validatePublicCast(parsed.data);
        for (const profile of parsed.data.profiles) {
          const moderation = await moderateSuggestion(
            [
              profile.role,
              ...profile.traits,
              profile.history,
              ...(profile.publicGoal ? [profile.publicGoal] : []),
            ].join('\n'),
          );
          if (moderation !== 'allowed')
            return response.status(moderation === 'rejected' ? 422 : 503).json({
              error:
                moderation === 'rejected'
                  ? 'Cast profile rejected'
                  : 'Suggestion moderation unavailable; retry',
            });
        }
        return response.json(await restart.publishCast(parsed.data));
      } catch (error) {
        if (error instanceof EpisodeRestartConflictError)
          return response.status(409).json({ error: 'Episode changed' });
        if (error instanceof UnsafePublicPremiseError)
          return response.status(422).json({ error: 'Cast profile rejected' });
        console.error('Cast profile publication failed.');
        return response
          .status(503)
          .json({ error: 'Cast profile publication unavailable' });
      }
    }
    if (path === '/api/root/publish-premise') {
      const parsed = PublishPremiseRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid public premise' });
      if (!restart?.publishPremise || !restart.validatePublicPremise)
        return response
          .status(503)
          .json({ error: 'Public premise unavailable' });
      try {
        await restart.validatePublicPremise(parsed.data);
        const moderation = await moderateSuggestion(parsed.data.text);
        if (moderation !== 'allowed')
          return response.status(moderation === 'rejected' ? 422 : 503).json({
            error:
              moderation === 'rejected'
                ? 'Public premise rejected'
                : 'Suggestion moderation unavailable; retry',
          });
        return response.json(await restart.publishPremise(parsed.data));
      } catch (error) {
        if (error instanceof EpisodeRestartConflictError)
          return response.status(409).json({ error: 'Episode changed' });
        if (error instanceof UnsafePublicPremiseError)
          return response
            .status(422)
            .json({ error: 'Public premise rejected' });
        console.error('Public premise publication failed.');
        return response
          .status(503)
          .json({ error: 'Public premise unavailable' });
      }
    }
    if (path === '/api/root/diagnostics') {
      if (!diagnostics)
        return response.status(503).json({ error: 'Diagnostics unavailable' });
      return response.json(diagnostics.snapshot());
    }
    if (path === '/api/root/simulation') {
      const parsed = SimulationControlSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid simulation state' });
      if (!restart?.setSimulationRunning)
        return response
          .status(503)
          .json({ error: 'Simulation control unavailable' });
      try {
        return response.json(
          SimulationControlSchema.parse(
            await restart.setSimulationRunning(parsed.data.running),
          ),
        );
      } catch {
        console.error('Simulation control failed.');
        return response
          .status(503)
          .json({ error: 'Simulation control unavailable' });
      }
    }
    if (path === '/api/root/restart') {
      const parsed = RootEpisodeRestartRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid episode restart' });
      if (!restart)
        return response
          .status(503)
          .json({ error: 'Episode restart unavailable' });
      try {
        const existing = await restart.existingEpisodeRestart?.(
          identity.uid,
          parsed.data,
        );
        if (existing) return response.json(existing);
        if (parsed.data.text) {
          const moderation = await moderateSuggestion(parsed.data.text);
          if (moderation !== 'allowed')
            return response.status(moderation === 'rejected' ? 422 : 503).json({
              error:
                moderation === 'rejected'
                  ? 'Suggestion rejected by moderation'
                  : 'Suggestion moderation unavailable; retry',
            });
        }
        return response.json(
          await restart.restartEpisode(identity.uid, parsed.data),
        );
      } catch (error) {
        if (error instanceof EpisodeRestartConflictError)
          return response
            .status(409)
            .json({ error: 'Episode changed or request conflicts' });
        console.error('Episode restart failed.');
        return response
          .status(503)
          .json({ error: 'Episode restart unavailable' });
      }
    }
    const parsed = RootInterventionRequestSchema.safeParse(request.body);
    if (!parsed.success)
      return response.status(400).json({ error: 'Invalid intervention' });
    try {
      const existing = await queue.existingRootIntervention?.(
        identity.uid,
        parsed.data,
      );
      if (!existing) {
        const moderation = await moderateSuggestion(parsed.data.text);
        if (moderation !== 'allowed')
          return response.status(moderation === 'rejected' ? 422 : 503).json({
            error:
              moderation === 'rejected'
                ? 'Suggestion rejected by moderation'
                : 'Suggestion moderation unavailable; retry',
          });
      }
      const result = await queue.enqueueRootIntervention(
        identity.uid,
        parsed.data,
      );
      diagnostics?.record({
        kind: result.duplicate ? 'duplicate' : 'queued',
        queueSequence: result.sequence,
      });
      return response.json(result);
    } catch (error) {
      diagnostics?.record({
        kind: 'enqueue-error',
        queueError:
          error instanceof InterventionQueueError ? error.code : 'unavailable',
      });
      if (error instanceof InterventionQueueError)
        return response.status(409).json({ error: error.message });
      console.error('Root intervention enqueue failed.');
      return response
        .status(503)
        .json({ error: 'Intervention service unavailable' });
    }
  };
}
