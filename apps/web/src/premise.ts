import { PublicPremiseSchema } from '@five-people/contracts';
import { apiUrl } from './live-transport.js';

export function createPremiseView(
  element: HTMLElement,
  currentEpisode: () => string | undefined,
) {
  let revision = 0;
  return {
    async refresh() {
      const episodeId = currentEpisode();
      const requestRevision = ++revision;
      if (!episodeId) {
        element.textContent = 'Waiting for the current episode...';
        return;
      }
      try {
        const response = await fetch(apiUrl('/api/episode-premise'), {
          cache: 'no-store',
        });
        if (!response.ok)
          throw new Error(`Public plot HTTP ${response.status}`);
        const premise = PublicPremiseSchema.parse(await response.json());
        if (requestRevision !== revision || episodeId !== currentEpisode())
          return;
        if (premise.episodeId !== episodeId) {
          element.textContent = 'The episode changed; reconnecting...';
          return;
        }
        element.textContent =
          premise.text ??
          'The initial plot is awaiting review and publication by an administrator.';
      } catch (error) {
        if (requestRevision !== revision || episodeId !== currentEpisode())
          return;
        console.error('Public initial plot unavailable:', error);
        element.textContent = 'Initial plot unavailable; retrying...';
      }
    },
  };
}
