import {
  SuggestionPurchaseIdSchema,
  type WalletConfig,
  WalletPackSchema,
} from '@five-people/contracts';
import {
  CHECKOUT_LIFETIME_MS,
  type VerifiedTopUpPayment,
  type WalletTopUp,
} from '@five-people/database';
import Stripe from 'stripe';
import { z } from 'zod';

export interface StripeWalletSettings {
  secretKey: string;
  webhookSecret: string;
  currency: string;
  packs: WalletConfig['packs'];
  suggestionCost: number;
  webOrigin: string;
  moderationApiKey: string;
  moderationModel: string;
}

function parsePacks(raw: string | undefined): WalletConfig['packs'] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? '');
  } catch {
    throw new Error('STRIPE_TEST_TOPUP_PACKS must be a JSON array');
  }
  const packs = z.array(WalletPackSchema).min(1).max(10).parse(value);
  if (new Set(packs.map((pack) => pack.id)).size !== packs.length)
    throw new Error('Top-up pack IDs must be unique');
  return packs;
}

export function stripeWalletSettings(
  env: NodeJS.ProcessEnv,
): StripeWalletSettings | undefined {
  if (
    env.STRIPE_TEST_ENABLED === undefined ||
    env.STRIPE_TEST_ENABLED === 'false'
  )
    return undefined;
  if (env.STRIPE_TEST_ENABLED !== 'true')
    throw new Error('STRIPE_TEST_ENABLED must be true or false');
  const currency = env.STRIPE_TEST_TOPUP_CURRENCY ?? '';
  const suggestionCost = Number(env.SUGGESTION_CREDIT_COST);
  const secretKey = env.STRIPE_TEST_SECRET_KEY ?? '';
  const webhookSecret = env.STRIPE_TEST_WEBHOOK_SECRET ?? '';
  const moderationApiKey = env.GEMINI_API_KEY ?? '';
  const moderationModel = env.SUGGESTION_MODERATION_MODEL ?? '';
  if (
    !/^sk_test_[A-Za-z0-9]+$/.test(secretKey) ||
    !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret) ||
    !/^[1-9][0-9]{0,8}$/.test(env.SUGGESTION_CREDIT_COST ?? '') ||
    !Number.isSafeInteger(suggestionCost) ||
    !/^[a-z]{3}$/.test(currency) ||
    !moderationApiKey.trim() ||
    !moderationModel.trim()
  )
    throw new Error('Incomplete or invalid Stripe test wallet configuration');
  const origin = new URL(env.STRIPE_TEST_WEB_ORIGIN ?? '');
  if (
    origin.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('Stripe test return origin must be a loopback HTTP origin');
  return {
    secretKey,
    webhookSecret,
    currency,
    packs: parsePacks(env.STRIPE_TEST_TOPUP_PACKS),
    suggestionCost,
    webOrigin: origin.origin,
    moderationApiKey,
    moderationModel,
  };
}

const SessionSchema = z.object({
  id: z.string().regex(/^cs_test_[A-Za-z0-9_]+$/),
  livemode: z.literal(false),
  mode: z.literal('payment'),
  client_reference_id: SuggestionPurchaseIdSchema,
  metadata: z.object({ topUpId: SuggestionPurchaseIdSchema }),
  amount_total: z.number().int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  status: z.enum(['open', 'complete', 'expired']),
});

export interface WalletCheckoutProvider {
  create(topUp: WalletTopUp): Promise<{ id: string; url: string }>;
  verify(
    body: Buffer,
    signature: string,
  ): VerifiedTopUpPayment | FinancialWebhook | undefined;
  reconcile?(event: FinancialWebhook): Promise<void>;
  recover?(): Promise<void>;
}

export interface FinancialWebhook {
  kind: 'financial';
  eventId: string;
  chargeId: string;
}

export function createStripeWalletProvider(
  settings: StripeWalletSettings,
  stripe = new Stripe(settings.secretKey, {
    timeout: 10_000,
    maxNetworkRetries: 1,
  }),
): WalletCheckoutProvider {
  return {
    async create(topUp) {
      const returnUrl = `${settings.webOrigin}/?wallet_topup=${topUp.id}`;
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          allowed_payment_method_types: ['card'],
          client_reference_id: topUp.id,
          metadata: { topUpId: topUp.id },
          line_items: [
            {
              quantity: 1,
              price_data: {
                unit_amount: topUp.amount,
                currency: topUp.currency,
                product_data: {
                  name: `${topUp.credits} spectator credits (TEST)`,
                },
              },
            },
          ],
          expires_at: Math.floor(
            (topUp.createdAt + CHECKOUT_LIFETIME_MS) / 1000,
          ),
          success_url: `${returnUrl}&checkout=returned`,
          cancel_url: `${returnUrl}&checkout=cancelled`,
        },
        { idempotencyKey: `wallet-topup-${topUp.id}` },
      );
      if (
        session.livemode ||
        !session.id.startsWith('cs_test_') ||
        !session.url
      )
        throw new Error('Invalid test checkout session');
      const url = new URL(session.url);
      if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com')
        throw new Error('Invalid Stripe Checkout URL');
      return { id: session.id, url: session.url };
    },
    verify(body, signature) {
      const event = stripe.webhooks.constructEvent(
        body,
        signature,
        settings.webhookSecret,
        300,
      );
      if (event.livemode !== false)
        throw new Error('Live events are forbidden');
      const outcome =
        event.type === 'checkout.session.completed' ||
        event.type === 'checkout.session.async_payment_succeeded'
          ? 'paid'
          : event.type === 'checkout.session.expired'
            ? 'expired'
            : event.type === 'checkout.session.async_payment_failed'
              ? 'failed'
              : undefined;
      if (!outcome) return undefined;
      const session = SessionSchema.parse(event.data.object);
      if (session.metadata.topUpId !== session.client_reference_id)
        throw new Error('Checkout top-up mismatch');
      if (
        outcome === 'paid' &&
        (session.payment_status !== 'paid' || session.status !== 'complete')
      )
        return undefined;
      if (outcome === 'expired' && session.status !== 'expired')
        throw new Error('Invalid checkout expiry');
      if (outcome !== 'paid' && session.payment_status === 'paid')
        throw new Error('Invalid checkout failure');
      return {
        eventId: event.id,
        topUpId: session.client_reference_id,
        sessionId: session.id,
        amount: session.amount_total,
        currency: session.currency,
        outcome,
      };
    },
  };
}
