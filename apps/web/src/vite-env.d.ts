interface ImportMetaEnv {
  readonly VITE_LIVE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_LIVE_AUTH_EMULATOR_PORT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
