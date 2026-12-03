interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly VITE_LIVE_DEV_PROXY?: string;
  readonly VITE_LIVE_ENV?: string;
  readonly VITE_LIVE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_LIVE_AUTH_EMULATOR_PORT?: string;
  readonly VITE_LIVE_FIREBASE_API_KEY?: string;
  readonly VITE_LIVE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_LIVE_FIREBASE_APP_ID?: string;
  readonly VITE_LIVE_FIREBASE_MEASUREMENT_ID?: string;
  readonly VITE_LIVE_API_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
