import { randomUUID } from 'node:crypto';
import {
  PublishCastRequestSchema,
  PublishPremiseRequestSchema,
  RootEpisodeRestartRequestSchema,
  RootInitialSetupSchema,
  RootInterventionRequestSchema,
  SimulationControlSchema,
} from '@five-people/contracts';
import {
  EpisodeRestartConflictError,
  type FirestoreSimulationRepository,
  InterventionQueueError,
} from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';
import { type LiveRoom, UnsafePublicPremiseError } from './room.ts';
import type { RootDiagnostics } from './root-diagnostics.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';

export function createAdminApi(
  auth: TokenVerifier,
  repository: Pick<
    FirestoreSimulationRepository,
    'setSimulationRunningAsAdmin'
  >,
  clock: { now(): Date } = { now: () => new Date() },
  newId: () => string = randomUUID,
  controls?: {
    queue: Pick<
      FirestoreSimulationRepository,
      'enqueueRootIntervention' | 'existingRootIntervention'
    >;
    room: Pick<
      LiveRoom,
      | 'restartEpisode'
      | 'existingEpisodeRestart'
      | 'initialSetup'
      | 'validatePublicPremise'
      | 'publishPremise'
      | 'draftCast'
      | 'validatePublicCast'
      | 'publishCast'
    >;
    diagnostics: RootDiagnostics;
    moderate?: SuggestionModerator;
  },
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
    if (
      path !== '/api/root/simulation' &&
      path !== '/api/root/interventions' &&
      path !== '/api/root/restart' &&
      path !== '/api/root/publish-premise' &&
      path !== '/api/root/draft-cast' &&
      path !== '/api/root/publish-cast' &&
      path !== '/api/root/initial-setup' &&
      path !== '/api/root/diagnostics'
    )
      return next();
    response.setHeader?.('Cache-Control', 'no-store');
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
    if (identity.admin !== true)
      return response
        .status(403)
        .json({ error: 'Administrator role required' });
    if (path === '/api/root/initial-setup') {
      try {
        if (!controls) throw new Error('Initial setup unavailable');
        return response.json(
          RootInitialSetupSchema.parse(await controls.room.initialSetup()),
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
        if (!controls) throw new Error('Cast profile generation unavailable');
        return response.json(
          await controls.room.draftCast(parsed.data.expectedEpisodeId),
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
      if (!controls?.moderate)
        return response
          .status(503)
          .json({ error: 'Suggestion moderation unavailable; retry' });
      try {
        await controls.room.validatePublicCast(parsed.data);
        for (const profile of parsed.data.profiles) {
          if (
            !(await controls.moderate(
              [
                profile.role,
                ...profile.traits,
                profile.history,
                ...(profile.publicGoal ? [profile.publicGoal] : []),
              ].join('\n'),
            ))
          )
            return response
              .status(422)
              .json({ error: 'Cast profile rejected' });
        }
        return response.json(
          await controls.room.publishCast(parsed.data, {
            id: newId(),
            actorId: identity.uid,
            at: clock.now().toISOString(),
          }),
        );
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
      if (!controls?.moderate)
        return response
          .status(503)
          .json({ error: 'Suggestion moderation unavailable; retry' });
      try {
        await controls.room.validatePublicPremise(parsed.data);
        try {
          if (!(await controls.moderate(parsed.data.text)))
            return response
              .status(422)
              .json({ error: 'Public premise rejected' });
        } catch {
          console.error('Suggestion moderation unavailable; request denied.');
          return response
            .status(503)
            .json({ error: 'Suggestion moderation unavailable; retry' });
        }
        return response.json(
          await controls.room.publishPremise(parsed.data, {
            id: newId(),
            actorId: identity.uid,
            at: clock.now().toISOString(),
          }),
        );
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
      if (!controls)
        return response.status(503).json({ error: 'Diagnostics unavailable' });
      const snapshot = controls.diagnostics.snapshot();
      return response.json({
        ...snapshot,
        entries: snapshot.entries.map(({ detail: _detail, ...entry }) => entry),
      });
    }
    if (path === '/api/root/interventions' || path === '/api/root/restart') {
      if (!controls)
        return response
          .status(503)
          .json({ error: 'Admin controls unavailable' });
      const intervention = path === '/api/root/interventions';
      const parsed = intervention
        ? RootInterventionRequestSchema.safeParse(request.body)
        : RootEpisodeRestartRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid request' });
      try {
        const existing = intervention
          ? await controls.queue.existingRootIntervention(
              identity.uid,
              parsed.data,
            )
          : await controls.room.existingEpisodeRestart(
              identity.uid,
              parsed.data,
            );
        if (existing) return response.json(existing);
        if (parsed.data.text) {
          if (!controls.moderate)
            return response
              .status(503)
              .json({ error: 'Suggestion moderation unavailable; retry' });
          let allowed: boolean;
          try {
            allowed = await controls.moderate(parsed.data.text);
          } catch {
            console.error('Suggestion moderation unavailable; request denied.');
            return response
              .status(503)
              .json({ error: 'Suggestion moderation unavailable; retry' });
          }
          if (!allowed)
            return response
              .status(422)
              .json({ error: 'Suggestion rejected by moderation' });
        }
        const audit = {
          id: newId(),
          actorId: identity.uid,
          at: clock.now().toISOString(),
        };
        if (!intervention)
          return response.json(
            await controls.room.restartEpisode(
              identity.uid,
              parsed.data,
              audit,
            ),
          );
        const result = await controls.queue.enqueueRootIntervention(
          identity.uid,
          parsed.data,
          audit,
        );
        controls.diagnostics.record({
          kind: result.duplicate ? 'duplicate' : 'queued',
          queueSequence: result.sequence,
        });
        return response.json(result);
      } catch (error) {
        if (
          error instanceof EpisodeRestartConflictError ||
          error instanceof InterventionQueueError
        )
          return response
            .status(409)
            .json({ error: 'Request conflicts with existing operation' });
        console.error('Administrative operation failed.');
        return response
          .status(503)
          .json({ error: 'Admin operation unavailable' });
      }
    }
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
