import {
  liveApiUrl,
  liveWebSocketUrl,
  parseLiveConfig,
} from './live-config.js';

const config = parseLiveConfig(import.meta.env);
const useProxy =
  import.meta.env.DEV && import.meta.env.VITE_LIVE_DEV_PROXY === 'true';

export function apiUrl(path: string): string {
  return liveApiUrl(config, path, useProxy);
}

export function eventStreamUrl(): URL {
  return liveWebSocketUrl(config, location.origin, useProxy);
}
