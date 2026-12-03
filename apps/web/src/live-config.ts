export interface LiveEnvironment {
  VITE_LIVE_ENV?: string | undefined;
  VITE_LIVE_FIREBASE_PROJECT_ID?: string | undefined;
  VITE_LIVE_AUTH_EMULATOR_PORT?: string | undefined;
  VITE_LIVE_FIREBASE_API_KEY?: string | undefined;
  VITE_LIVE_FIREBASE_AUTH_DOMAIN?: string | undefined;
  VITE_LIVE_FIREBASE_APP_ID?: string | undefined;
  VITE_LIVE_FIREBASE_MEASUREMENT_ID?: string | undefined;
  VITE_LIVE_API_ORIGIN?: string | undefined;
}

export type LiveConfig =
  | {
      kind: 'local';
      projectId: string;
      authPort: number;
    }
  | {
      kind: 'production';
      projectId: string;
      apiKey: string;
      authDomain: string;
      appId: string;
      measurementId?: string;
      apiOrigin: string;
    };

function required(name: string, value: string | undefined): string {
  if (!value || value !== value.trim())
    throw new Error(`${name} must be configured without whitespace`);
  return value;
}

export function parseLiveConfig(env: LiveEnvironment): LiveConfig {
  const kind = env.VITE_LIVE_ENV ?? 'local';
  if (kind === 'local') {
    const projectId =
      env.VITE_LIVE_FIREBASE_PROJECT_ID ?? 'demo-five-people-live';
    if (!/^demo-[a-z0-9-]+$/.test(projectId))
      throw new Error(
        'The local account client requires a demo Firebase project',
      );
    const port = env.VITE_LIVE_AUTH_EMULATOR_PORT ?? '9199';
    const authPort = Number(port);
    if (!/^[0-9]+$/.test(port) || authPort < 1 || authPort > 65535)
      throw new Error('Invalid local Auth emulator port');
    return { kind, projectId, authPort };
  }
  if (kind !== 'production')
    throw new Error('VITE_LIVE_ENV must be local or production');
  if (env.VITE_LIVE_AUTH_EMULATOR_PORT !== undefined)
    throw new Error('Production cannot use the Auth emulator');
  const projectId = required(
    'VITE_LIVE_FIREBASE_PROJECT_ID',
    env.VITE_LIVE_FIREBASE_PROJECT_ID,
  );
  if (projectId.startsWith('demo-'))
    throw new Error('Production cannot use a demo Firebase project');
  const apiKey = required(
    'VITE_LIVE_FIREBASE_API_KEY',
    env.VITE_LIVE_FIREBASE_API_KEY,
  );
  const authDomain = required(
    'VITE_LIVE_FIREBASE_AUTH_DOMAIN',
    env.VITE_LIVE_FIREBASE_AUTH_DOMAIN,
  );
  const appId = required(
    'VITE_LIVE_FIREBASE_APP_ID',
    env.VITE_LIVE_FIREBASE_APP_ID,
  );
  const measurementId = env.VITE_LIVE_FIREBASE_MEASUREMENT_ID;
  if (measurementId && !/^G-[A-Z0-9]+$/.test(measurementId))
    throw new Error('VITE_LIVE_FIREBASE_MEASUREMENT_ID is invalid');
  const origin = new URL(
    required('VITE_LIVE_API_ORIGIN', env.VITE_LIVE_API_ORIGIN),
  );
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('VITE_LIVE_API_ORIGIN must be an HTTPS origin');
  return {
    kind,
    projectId,
    apiKey,
    authDomain,
    appId,
    ...(measurementId ? { measurementId } : {}),
    apiOrigin: origin.origin,
  };
}

export function liveApiUrl(
  config: LiveConfig,
  path: string,
  useProxy = false,
): string {
  if (!path.startsWith('/api/') || path.startsWith('//'))
    throw new Error('Invalid API path');
  return config.kind === 'production' && !useProxy
    ? `${config.apiOrigin}${path}`
    : path;
}

export function liveWebSocketUrl(
  config: LiveConfig,
  pageOrigin: string,
  useProxy = false,
): URL {
  const origin =
    config.kind === 'production' && !useProxy ? config.apiOrigin : pageOrigin;
  const url = new URL('/api/events', origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Invalid WebSocket origin');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}
