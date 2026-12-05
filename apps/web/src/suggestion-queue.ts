import type { PublicSuggestionQueueSchema } from '@five-people/contracts';

type PublicSuggestionQueue = ReturnType<
  typeof PublicSuggestionQueueSchema.parse
>;

export function createSuggestionQueueView() {
  const list = document.querySelector<HTMLOListElement>('#suggestions-list');
  const status = document.querySelector<HTMLElement>('#suggestions-status');
  const responses = document.querySelector<HTMLUListElement>(
    '#suggestion-follow-through',
  );
  const count = document.querySelector<HTMLElement>('#queue-count');
  const shortcut = document.querySelector<HTMLAnchorElement>('#queue-shortcut');
  if (!list || !status || !responses || !count || !shortcut)
    throw new Error('Suggestion queue elements are missing');

  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) element.textContent = text;
  };
  return {
    render(queue: PublicSuggestionQueue, now = Date.now()) {
      setText(count, `${queue.entries.length} waiting`);
      setText(shortcut, `View queue (${queue.entries.length})`);
      const fragment = document.createDocumentFragment();
      for (const [index, entry] of queue.entries.entries()) {
        const item = document.createElement('li');
        const position = document.createElement('strong');
        position.textContent =
          index === 0 ? 'Up next' : `Position ${index + 1}`;
        const content = document.createElement('div');
        const sequence = document.createElement('span');
        sequence.className = 'suggestion-sequence';
        sequence.textContent = `Suggestion #${entry.sequence}`;
        const text = document.createElement('p');
        text.textContent = entry.text;
        content.append(sequence, text);
        item.append(position, content);
        fragment.append(item);
      }
      list.replaceChildren(fragment);
      const updates = document.createDocumentFragment();
      for (const entry of queue.followThrough ?? []) {
        const item = document.createElement('li');
        const descriptions = {
          processing: 'Interpreting the suggestion',
          'awaiting-response': 'Waiting for an independent character response',
          executing: 'Carrying out the suggestion',
          retrying:
            entry.reason === 'unrelated'
              ? 'Waiting for a relevant response'
              : 'Processing failed; will retry',
          responded: 'Relevant response or interaction recorded',
          completed: 'Suggestion completed',
          unsupported:
            entry.sequence !== undefined
              ? 'Added as a story cue; no supported outcome confirmed'
              : 'Could not interpret or support this suggestion',
          impossible: 'Could not validate a plan in this episode',
          discarded: 'Discarded when a new episode started',
        };
        const label =
          entry.sequence !== undefined
            ? `#${entry.sequence} ${entry.text}`
            : entry.legacyEpisodeId
              ? `Earlier suggestion (${entry.legacyEpisodeId})`
              : `Initial suggestion (${entry.initialEpisodeId})`;
        item.textContent = `${label}: ${entry.physicalResponse ? `${entry.physicalResponse.changeCount} physical consequences recorded; ` : ''}${descriptions[entry.status]}${
          entry.response
            ? ` (episode ${entry.response.episodeId}, event #${entry.response.sequence})`
            : ''
        }`;
        updates.append(item);
      }
      responses.replaceChildren(updates);
      if (queue.entries.length === 0) {
        setText(
          status,
          'The queue is empty. Approved suggestions will appear here.',
        );
      } else if (
        queue.nextEligibleAt &&
        Date.parse(queue.nextEligibleAt) > now
      ) {
        setText(
          status,
          `Next suggestion eligible after ${new Date(queue.nextEligibleAt).toLocaleTimeString()}. This is not a guaranteed start time.`,
        );
      } else {
        setText(
          status,
          'Waiting for the next simulation update. Processing may wait while the room is paused or has no active viewers.',
        );
      }
    },
    unavailable() {
      list.replaceChildren();
      responses.replaceChildren();
      setText(count, 'Unavailable');
      setText(shortcut, 'View queue · unavailable');
      setText(status, 'Queue unavailable; retrying...');
    },
  };
}
