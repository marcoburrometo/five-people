import { getApps, initializeApp } from 'firebase/app';
import { parseLiveConfig } from './live-config.js';

export const liveConfig = parseLiveConfig(import.meta.env);

export const app =
  getApps().find((candidate) => candidate.name === 'five-people-live-auth') ??
  initializeApp(
    liveConfig.kind === 'local'
      ? {
          apiKey: 'demo-api-key',
          authDomain: 'localhost',
          projectId: liveConfig.projectId,
          appId: '1:000000000000:web:five-people-live',
        }
      : {
          apiKey: liveConfig.apiKey,
          authDomain: liveConfig.authDomain,
          projectId: liveConfig.projectId,
          appId: liveConfig.appId,
          ...(liveConfig.measurementId
            ? { measurementId: liveConfig.measurementId }
            : {}),
        },
    'five-people-live-auth',
  );

if (liveConfig.kind === 'production' && liveConfig.measurementId) {
  void import('firebase/analytics')
    .then(async ({ getAnalytics, isSupported }) => {
      if (await isSupported()) getAnalytics(app);
    })
    .catch((error: unknown) => {
      console.error('Firebase Analytics initialization failed.', error);
    });
}
