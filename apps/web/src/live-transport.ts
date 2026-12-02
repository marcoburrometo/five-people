import {
  liveApiUrl,
  liveWebSocketUrl,
  parseLiveConfig,
} from './live-config.js';

const config = parseLiveConfig(import.meta.env);

export function apiUrl(path: string): string {
  return liveApiUrl(config, path);
}

export function eventStreamUrl(): URL {
  return liveWebSocketUrl(config, location.origin);
}
