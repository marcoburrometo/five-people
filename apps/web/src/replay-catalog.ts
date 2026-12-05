import type { PublicReplayCatalog } from '@five-people/contracts';

export type ReplayEntry = PublicReplayCatalog['replays'][number];

export function replayHref(episodeId: string): string {
  return `/replay/?episode=${encodeURIComponent(episodeId)}`;
}

export function requestedEpisode(search: string): string | undefined {
  const id = new URLSearchParams(search).get('episode');
  return id && id.length <= 128 ? id : undefined;
}

export function replayDate(startsAt: string): string {
  return new Date(startsAt).toISOString().slice(0, 10);
}

export function describeReplay(entry: ReplayEntry): string {
  const events = `${entry.eventCount} ${entry.eventCount === 1 ? 'event' : 'events'}`;
  return `${replayDate(entry.episode.startsAt)} · ${events}`;
}

// Builds list items with text nodes only; episode data is never parsed as HTML.
export function renderReplayCatalog(
  list: HTMLElement,
  entries: readonly ReplayEntry[],
): void {
  list.replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement('li');
      item.className = 'replay-catalog-item';
      const link = document.createElement('a');
      link.href = replayHref(entry.episode.id);
      link.textContent = entry.episode.scenario;
      const meta = document.createElement('span');
      meta.textContent = describeReplay(entry);
      item.append(link, meta);
      if (entry.current) {
        const badge = document.createElement('strong');
        badge.textContent = 'Live now';
        item.append(badge);
      }
      return item;
    }),
  );
}
