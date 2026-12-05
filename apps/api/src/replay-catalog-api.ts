import {
  PublicEpisodeRecapSchema,
  PublicPremiseSchema,
  PublicReplayCatalogSchema,
  PublicReplayEventPageSchema,
  PublicReplaySchema,
} from '@five-people/contracts';
import { z } from 'zod';
import { EpisodeNotFinishedError, type EpisodeRecaps } from './recaps.ts';
import { ReplayNotFoundError } from './room.ts';

const PAGE_LIMIT = 1000;
const EpisodeIdSchema = z.string().min(1).max(128);

type Room = {
  replayCatalog(): Promise<unknown>;
  replay(episodeId: string): Promise<unknown>;
  publicPremise(episodeId: string): Promise<unknown>;
  events(episodeId: string, after: number, limit?: number): Promise<unknown[]>;
};

// Mounted at /api/replays; read-only and never calls a model except to create
// the one-time recap of a finished episode.
export function createReplayCatalogApi(options: {
  room: Room;
  recaps: Pick<EpisodeRecaps, 'recap' | 'liveRecap'>;
}) {
  return async (
    request: { method?: string; url?: string },
    response: {
      status(code: number): typeof response;
      json(value: unknown): unknown;
      setHeader(name: string, value: string): unknown;
    },
  ) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method?.toUpperCase() !== 'GET')
      return response.status(405).json({ error: 'Method not allowed' });
    const url = new URL(request.url ?? '/', 'http://localhost');
    const [rawId, section, extra] = url.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return '';
        }
      });
    const id =
      rawId === undefined ? undefined : EpisodeIdSchema.safeParse(rawId);
    if (
      extra !== undefined ||
      (id && !id.success) ||
      (section !== undefined &&
        section !== 'recap' &&
        section !== 'events' &&
        section !== 'premise')
    )
      return response.status(404).json({ error: 'Not found' });
    try {
      if (!id)
        return response.json(
          PublicReplayCatalogSchema.parse(await options.room.replayCatalog()),
        );
      if (section === 'premise')
        return response.json(
          PublicPremiseSchema.parse(await options.room.publicPremise(id.data)),
        );
      if (section === 'recap') {
        const rawThrough = url.searchParams.get('through');
        if (rawThrough !== null) {
          if (!/^\d{1,15}$/.test(rawThrough))
            return response
              .status(400)
              .json({ error: 'Invalid recap boundary' });
          const through = Number(rawThrough);
          if (!Number.isSafeInteger(through) || through < 50)
            return response
              .status(400)
              .json({ error: 'Invalid recap boundary' });
          const recap = await options.recaps.liveRecap(id.data, through);
          return recap
            ? response.json(PublicEpisodeRecapSchema.parse(recap))
            : response.status(503).json({ error: 'Recap unavailable' });
        }
        const recap = await options.recaps.recap(id.data);
        return recap
          ? response.json(PublicEpisodeRecapSchema.parse(recap))
          : response.status(503).json({ error: 'Recap unavailable' });
      }
      if (section === 'events') {
        const raw = url.searchParams.get('after') ?? '0';
        const after = /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN;
        if (!Number.isSafeInteger(after))
          return response.status(400).json({ error: 'Invalid cursor' });
        const events = await options.room.events(id.data, after, PAGE_LIMIT);
        return response.json(PublicReplayEventPageSchema.parse({ events }));
      }
      return response.json(
        PublicReplaySchema.parse(await options.room.replay(id.data)),
      );
    } catch (error) {
      if (error instanceof ReplayNotFoundError)
        return response.status(404).json({ error: 'Replay not found' });
      if (error instanceof EpisodeNotFinishedError)
        return response
          .status(404)
          .json({ error: 'Recap is available after the episode ends' });
      console.error('Replay catalog unavailable.');
      return response.status(503).json({ error: 'Replays unavailable' });
    }
  };
}
