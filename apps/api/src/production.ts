import { randomUUID } from 'node:crypto';
import {
  FirestoreCreditLedger,
  FirestoreSimulationRepository,
  FirestoreWallet,
  INITIAL_SPECTATOR_CREDITS,
  initializeFirebaseAdmin,
  initializeFirebaseAdminAuth,
} from '@five-people/database';
import {
  createLiveStripeWalletProvider,
  liveWalletSettings,
} from './live-stripe-wallet.ts';
import { productionConfig } from './production-config.ts';
import { createProductionServer } from './production-server.ts';
import { createLiveProvider } from './provider.ts';
import { createInitialGrantEligibility } from './registration-grant.ts';
import { createRootDiagnostics } from './root-diagnostics.ts';
import { createSuggestionModerator } from './suggestion-moderation.ts';

const config = productionConfig(process.env);
const clock = { now: () => new Date() };
const settings = createLiveProvider(process.env, fetch, undefined, clock);
const rootDiagnostics = createRootDiagnostics(clock);
const moderationModel =
  process.env.SUGGESTION_MODERATION_MODEL?.trim() ||
  process.env.GEMINI_MODEL?.trim();
if (
  settings.kind === 'gemini' &&
  moderationModel !== process.env.GEMINI_MODEL?.trim()
) {
  throw new Error(
    'SUGGESTION_MODERATION_MODEL must match GEMINI_MODEL for budget accounting',
  );
}
const moderator =
  settings.kind === 'gemini' &&
  moderationModel &&
  process.env.GEMINI_API_KEY?.trim()
    ? createSuggestionModerator(
        { apiKey: process.env.GEMINI_API_KEY, model: moderationModel },
        fetch,
        {
          budget: settings.budget,
          clock,
          onUsage: (inputTokens, outputTokens) =>
            rootDiagnostics.record({
              kind: 'provider-usage',
              purpose: 'moderation',
              provider: 'gemini',
              inputTokens,
              outputTokens,
              estimatedCost:
                inputTokens * settings.budget.options.inputCostPerToken +
                outputTokens * settings.budget.options.outputCostPerToken,
            }),
        },
      )
    : undefined;
const firestore = initializeFirebaseAdmin(config.projectId);
const auth = initializeFirebaseAdminAuth(config.projectId);
const paymentSettings = liveWalletSettings(process.env);
const credits = new FirestoreCreditLedger(firestore, {
  mode: paymentSettings ? 'live' : 'test',
  initialGrant: INITIAL_SPECTATOR_CREDITS,
  initialGrantEligible: createInitialGrantEligibility(auth),
});
const wallet = paymentSettings
  ? new FirestoreWallet(firestore, credits)
  : undefined;
const workerId = randomUUID();
let server: Awaited<ReturnType<typeof createProductionServer>>;
let stopping = false;
const shutdown = (code: number) => {
  if (stopping) return;
  stopping = true;
  void server.stop().then(
    () => process.exit(code),
    () => {
      console.error('Production server shutdown failed.');
      process.exit(1);
    },
  );
};
server = await createProductionServer({
  repository: new FirestoreSimulationRepository(firestore, {
    enforceCurrentEpisode: true,
    requireViewers: true,
    idleSimulation: settings.idleTickMs > 0,
    singleInstanceId: workerId,
  }),
  credits,
  auth,
  settings,
  clock,
  workerId,
  webOrigin: config.webOrigin,
  onOwnershipLost: () => shutdown(1),
  rootDiagnostics,
  ...(moderator ? { moderate: moderator } : {}),
  ...(wallet && paymentSettings
    ? {
        wallet: {
          store: wallet,
          provider: createLiveStripeWalletProvider(paymentSettings, wallet),
          config: paymentSettings.config,
          projectId: config.projectId,
        },
      }
    : {}),
});
await server.listen(config.port, '0.0.0.0');
process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));
