import {
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
  type WalletConfig,
  WalletConfigSchema,
  WalletSuggestionViewSchema,
  WalletTopUpRequestSchema,
  WalletViewSchema,
} from '@five-people/contracts';
import {
  CHECKOUT_LIFETIME_MS,
  CreditLedgerError,
  type FirestoreCreditLedger,
  type FirestoreWallet,
  InterventionQueueError,
  SESSION_CREATION_WINDOW_MS,
  WalletConflict,
  walletSuggestionId,
  walletTopUpId,
} from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';
import { assertLocalRootEnvironment } from './root-api.ts';
import type { WalletCheckoutProvider } from './stripe-wallet.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';

type WalletStore = Pick<
  FirestoreWallet,
  | 'findTopUp'
  | 'reserveTopUp'
  | 'bindTopUpSession'
  | 'viewTopUp'
  | 'confirmTopUp'
  | 'findSuggestion'
  | 'submitSuggestion'
  | 'settleSuggestion'
  | 'balance'
  | 'allowRequest'
>;

export function createWalletApi(
  auth: TokenVerifier,
  wallet: WalletStore,
  ledger: Pick<FirestoreCreditLedger, 'history'>,
  stripe: WalletCheckoutProvider,
  moderate: SuggestionModerator,
  config: Omit<WalletConfig, 'enabled'>,
  localSettings:
    | Parameters<typeof assertLocalRootEnvironment>[0]
    | { live: true; projectId: string; nodeEnv: string },
  clock = { now: () => new Date() },
) {
  if ('live' in localSettings) {
    if (
      localSettings.nodeEnv !== 'production' ||
      localSettings.projectId.startsWith('demo-') ||
      config.mode !== 'live'
    )
      throw new Error('Production wallet requires explicit live configuration');
  } else assertLocalRootEnvironment(localSettings);
  const publicConfig = WalletConfigSchema.parse({ enabled: true, ...config });
  return async (
    request: {
      originalUrl?: string;
      method?: string;
      headers: {
        authorization?: string | string[];
        'stripe-signature'?: string | string[];
      };
      body?: unknown;
      rawBody?: Buffer;
    },
    response: {
      status(code: number): typeof response;
      json(value: unknown): unknown;
      setHeader?(name: string, value: string): unknown;
    },
    next: () => void,
  ) => {
    const path = new URL(request.originalUrl ?? '/', 'http://localhost')
      .pathname;
    const topUpMatch = /^\/api\/wallet\/topups\/([^/]+)$/.exec(path);
    const suggestionMatch = /^\/api\/wallet\/suggestions\/([^/]+)$/.exec(path);
    const routes = {
      webhook: path === '/api/stripe/webhook',
      config: path === '/api/wallet/config',
      wallet: path === '/api/wallet',
      topUp: path === '/api/wallet/topups',
      suggest: path === '/api/wallet/suggestions',
    };
    if (
      !Object.values(routes).some(Boolean) &&
      !topUpMatch &&
      !suggestionMatch
    ) {
      next();
      return;
    }
    response.setHeader?.('Cache-Control', 'no-store');
    const readOnly =
      routes.config || routes.wallet || topUpMatch || suggestionMatch;
    if (request.method?.toUpperCase() !== (readOnly ? 'GET' : 'POST'))
      return response.status(405).json({ error: 'Method not allowed' });
    if (routes.config) return response.json(publicConfig);

    if (routes.webhook) {
      const signature = request.headers['stripe-signature'];
      let payment: ReturnType<WalletCheckoutProvider['verify']>;
      try {
        if (!Buffer.isBuffer(request.rawBody) || typeof signature !== 'string')
          throw new Error('Signed raw body required');
        payment = stripe.verify(request.rawBody, signature);
      } catch {
        console.error('Wallet webhook verification rejected.');
        return response.status(400).json({ error: 'Invalid Stripe webhook' });
      }
      try {
        if (payment && 'kind' in payment) {
          if (!stripe.reconcile)
            throw new Error('Financial processing unavailable');
          await stripe.reconcile(payment);
        } else if (payment) await wallet.confirmTopUp(payment, clock.now());
        return response.json({ received: true });
      } catch {
        console.error(
          'Wallet payment could not be committed; webhook must retry.',
        );
        return response
          .status(503)
          .json({ error: 'Payment processing unavailable; retry' });
      }
    }

    const header = request.headers.authorization;
    const token =
      typeof header === 'string'
        ? /^Bearer ([^\s]+)$/.exec(header)?.[1]
        : undefined;
    if (!token)
      return response.status(401).json({ error: 'Authentication required' });
    let identity: Awaited<ReturnType<TokenVerifier['verifyIdToken']>>;
    try {
      identity = await auth.verifyIdToken(token, true);
    } catch {
      return response
        .status(401)
        .json({ error: 'Invalid authentication token' });
    }
    if (identity.root === true || identity.admin === true)
      return response
        .status(403)
        .json({ error: 'Root controls are separate from spectator credits' });
    const userId = identity.uid;

    try {
      if (
        (routes.topUp || routes.suggest) &&
        !(await wallet.allowRequest(
          userId,
          routes.topUp ? 'topup' : 'suggestion',
          clock.now().getTime(),
        ))
      )
        return response
          .status(429)
          .json({ error: 'Too many requests; retry in a minute' });
      if (routes.wallet) {
        const balance = await wallet.balance(userId);
        return response.json(
          WalletViewSchema.parse({
            balance,
            transactions: await ledger.history(userId, 50),
          }),
        );
      }

      if (topUpMatch) {
        const id = SuggestionPurchaseIdSchema.safeParse(topUpMatch[1]);
        const topUp = id.success ? await wallet.findTopUp(id.data) : undefined;
        if (!topUp || topUp.userId !== userId)
          return response.status(404).json({ error: 'Top-up not found' });
        return response.json(wallet.viewTopUp(topUp));
      }

      if (suggestionMatch) {
        const id = SuggestionPurchaseIdSchema.safeParse(suggestionMatch[1]);
        const found = id.success
          ? await wallet.findSuggestion(id.data)
          : undefined;
        if (!found || found.userId !== userId)
          return response.status(404).json({ error: 'Suggestion not found' });
        return response.json(
          await suggestionView(
            await wallet.settleSuggestion(found, clock.now()),
          ),
        );
      }

      if (routes.topUp) {
        if (config.topUpsEnabled === false)
          return response
            .status(503)
            .json({ error: 'Top-ups are temporarily disabled' });
        const parsed = WalletTopUpRequestSchema.safeParse(request.body);
        const pack = parsed.success
          ? config.packs.find(
              (candidate) => candidate.id === parsed.data.packId,
            )
          : undefined;
        if (!parsed.success || !pack)
          return response.status(400).json({ error: 'Invalid top-up' });
        const id = walletTopUpId(userId, parsed.data.idempotencyKey);
        let topUp = await wallet.reserveTopUp(
          userId,
          parsed.data,
          pack,
          config.currency,
          clock.now().getTime(),
        );
        if (topUp.status === 'pending') {
          const now = clock.now().getTime();
          if (
            now >= topUp.createdAt + CHECKOUT_LIFETIME_MS ||
            (!topUp.sessionId &&
              now >= topUp.createdAt + SESSION_CREATION_WINDOW_MS)
          )
            return response.status(409).json({
              error:
                'Checkout expired; check top-up status before starting a new one',
            });
          if (!topUp.sessionId) {
            const session = await stripe.create(topUp);
            topUp = await wallet.bindTopUpSession(id, session.id, session.url);
          }
        }
        return response.json(wallet.viewTopUp(topUp));
      }

      const parsed = SuggestionCheckoutRequestSchema.safeParse(request.body);
      if (config.suggestionsEnabled === false)
        return response
          .status(503)
          .json({ error: 'New suggestions are temporarily disabled' });
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid suggestion' });
      const command = parsed.data;
      let suggestion = await wallet.findSuggestion(
        walletSuggestionId(userId, command.idempotencyKey),
      );
      if (suggestion && suggestion.text !== command.text)
        throw new WalletConflict();
      if (!suggestion) {
        const balance = await wallet.balance(userId);
        if (
          balance.availableCredits < config.suggestionCost ||
          (balance.creditDeficit ?? 0) > 0
        )
          return response
            .status(402)
            .json({ error: 'Insufficient credits; top up your wallet' });
        let allowed: boolean;
        try {
          allowed = await moderate(command.text);
        } catch {
          console.error(
            'Suggestion moderation unavailable; credits untouched.',
          );
          return response
            .status(503)
            .json({ error: 'Moderation unavailable; no credits were held' });
        }
        if (allowed !== true)
          return response.status(422).json({
            error: 'Suggestion rejected by moderation; no credits were held',
          });
        suggestion = await wallet.submitSuggestion(
          userId,
          command,
          config.suggestionCost,
          clock.now().getTime(),
        );
      }
      return response.json(
        await suggestionView(
          await wallet.settleSuggestion(suggestion, clock.now()),
        ),
      );
    } catch (error) {
      if (error instanceof WalletConflict)
        return response.status(409).json({ error: error.message });
      if (
        error instanceof CreditLedgerError &&
        error.code === 'insufficient-credits'
      )
        return response
          .status(402)
          .json({ error: 'Insufficient credits; top up your wallet' });
      if (error instanceof InterventionQueueError)
        return response
          .status(503)
          .json({ error: 'Suggestion queue is full; no credits were held' });
      console.error('Wallet service unavailable.');
      return response
        .status(503)
        .json({ error: 'Wallet unavailable; retry with the same request' });
    }

    async function suggestionView(
      suggestion: NonNullable<
        Awaited<ReturnType<WalletStore['findSuggestion']>>
      >,
    ) {
      return WalletSuggestionViewSchema.parse({
        id: suggestion.id,
        status:
          suggestion.outcome === 'applied'
            ? 'applied'
            : suggestion.outcome === 'released'
              ? 'released'
              : 'queued',
        cost: suggestion.cost,
        sequence: suggestion.sequence,
        balance: await wallet.balance(suggestion.userId),
      });
    }
  };
}
