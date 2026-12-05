import { PublicReplayCatalogSchema } from '@five-people/contracts';
import './live-firebase.js';
import { apiUrl } from './live-transport.js';
import { renderReplayCatalog } from './replay-catalog.js';
import { initializeTheme } from './theme.js';
import './live.css';
import './experience.css';
import './replay.css';

initializeTheme();

const list = document.querySelector<HTMLElement>('#replay-list');
const status = document.querySelector<HTMLElement>('#status');
if (!list || !status) throw new Error('Missing replay catalog elements');

async function main(target: HTMLElement, label: HTMLElement) {
  const response = await fetch(apiUrl('/api/replays'), { cache: 'no-store' });
  if (!response.ok) throw new Error(`Replays HTTP ${response.status}`);
  const { replays } = PublicReplayCatalogSchema.parse(await response.json());
  renderReplayCatalog(target, replays);
  label.textContent = replays.length
    ? `${replays.length} replays available.`
    : 'No replays yet.';
}

void main(list, status).catch((error: unknown) => {
  console.error('Replay catalog unavailable:', error);
  status.textContent = 'Replays are unavailable right now; try again soon.';
});
