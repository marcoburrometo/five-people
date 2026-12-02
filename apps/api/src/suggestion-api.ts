import {
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
} from '@five-people/contracts';
import {
  CHECKOUT_LIFETIME_MS,
  type FirestoreSuggestionPayments,
  SuggestionPaymentConflict,
  suggestionPurchaseId,
} from '@five-people/database';
import type { TokenVerifier } from './account-api.ts';
import { assertLocalRootEnvironment } from './root-api.ts';
import type { SuggestionCheckoutProvider } from './stripe-suggestions.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';

export function createSuggestionApi(
  auth: TokenVerifier,
  store: Pick<
    FirestoreSuggestionPayments,
    'find' | 'reserve' | 'bindSession' | 'confirm' | 'view'
  >,
  stripe: SuggestionCheckoutProvider,
  moderate: SuggestionModerator,
  quote: { amount: number; currency: string },
  localSettings: Parameters<typeof assertLocalRootEnvironment>[0],
  clock = { now: () => new Date() },
) {
  assertLocalRootEnvironment(localSettings);
  const priceQuote = { amount: quote.amount, currency: quote.currency };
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
    const purchaseMatch = /^\/api\/suggestions\/purchases\/([^/]+)$/.exec(path);
    const webhook = path === '/api/stripe/webhook';
    const price = path === '/api/suggestions/price';
    if (
      !webhook &&
      !price &&
      !purchaseMatch &&
      path !== '/api/suggestions/checkout'
    ) {
      next();
      return;
    }
    response.setHeader?.('Cache-Control', 'no-store');
    if (
      request.method?.toUpperCase() !==
      (price || purchaseMatch ? 'GET' : 'POST')
    )
      return response.status(405).json({ error: 'Method not allowed' });
    if (price) return response.json({ enabled: true, ...priceQuote });
    if (webhook) {
      const signature = request.headers['stripe-signature'];
      let payment: ReturnType<SuggestionCheckoutProvider['verify']>;
      try {
        if (!Buffer.isBuffer(request.rawBody) || typeof signature !== 'string')
          throw new Error('Signed raw body required');
        payment = stripe.verify(request.rawBody, signature);
      } catch {
        console.error('Suggestion webhook verification rejected.');
        return response.status(400).json({ error: 'Invalid Stripe webhook' });
      }
      try {
        if (payment) await store.confirm(payment);
        return response.json({ received: true });
      } catch {
        console.error(
          'Suggestion payment could not be committed; webhook must retry.',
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
    if (identity.root === true)
      return response
        .status(403)
        .json({ error: 'Root controls are separate from paid suggestions' });
    try {
      if (purchaseMatch) {
        const id = SuggestionPurchaseIdSchema.safeParse(purchaseMatch[1]);
        const purchase = id.success ? await store.find(id.data) : undefined;
        if (!purchase || purchase.userId !== identity.uid)
          return response.status(404).json({ error: 'Purchase not found' });
        return response.json(await store.view(purchase));
      }
      const parsed = SuggestionCheckoutRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ error: 'Invalid suggestion' });
      const command = parsed.data;
      const id = suggestionPurchaseId(identity.uid, command.idempotencyKey);
      let purchase = await store.find(id);
      if (
        purchase &&
        (purchase.userId !== identity.uid || purchase.text !== command.text)
      )
        throw new SuggestionPaymentConflict();
      if (!purchase) {
        let allowed: boolean;
        try {
          allowed = await moderate(command.text);
        } catch {
          console.error('Suggestion moderation unavailable; checkout denied.');
          return response
            .status(503)
            .json({ error: 'Moderation unavailable; no checkout created' });
        }
        if (allowed !== true)
          return response.status(422).json({
            error: 'Suggestion rejected by moderation; no checkout created',
          });
        purchase = await store.reserve(
          identity.uid,
          command,
          priceQuote,
          clock.now().getTime(),
        );
      }
      if (purchase.status === 'pending') {
        const now = clock.now().getTime();
        if (
          now >= purchase.createdAt + CHECKOUT_LIFETIME_MS ||
          (!purchase.sessionId && now >= purchase.createdAt + 29 * 60_000)
        )
          return response.status(409).json({
            error:
              'Checkout expired; check purchase status before starting a new suggestion',
          });
        if (!purchase.sessionId) {
          const session = await stripe.create(purchase);
          purchase = await store.bindSession(id, session.id, session.url);
        }
      }
      return response.json(await store.view(purchase));
    } catch (error) {
      if (error instanceof SuggestionPaymentConflict)
        return response.status(409).json({ error: error.message });
      console.error('Suggestion purchase service unavailable.');
      return response.status(503).json({
        error: 'Suggestion purchase unavailable; retry with the same request',
      });
    }
  };
}
