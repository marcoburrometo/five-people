import { SuggestionPurchaseIdSchema } from '@five-people/contracts';
import {
  CHECKOUT_LIFETIME_MS,
  type SuggestionPurchase,
  type VerifiedSuggestionPayment,
} from '@five-people/database';
import Stripe from 'stripe';
import { z } from 'zod';

export interface StripeSuggestionSettings {
  secretKey: string;
  webhookSecret: string;
  amount: number;
  currency: string;
  webOrigin: string;
  moderationApiKey: string;
  moderationModel: string;
}

export function stripeSuggestionSettings(
  env: NodeJS.ProcessEnv,
): StripeSuggestionSettings | undefined {
  if (
    env.STRIPE_TEST_ENABLED === undefined ||
    env.STRIPE_TEST_ENABLED === 'false'
  )
    return undefined;
  if (env.STRIPE_TEST_ENABLED !== 'true')
    throw new Error('STRIPE_TEST_ENABLED must be true or false');
  const amount = Number(env.STRIPE_TEST_SUGGESTION_AMOUNT);
  const currency = env.STRIPE_TEST_SUGGESTION_CURRENCY ?? '';
  const secretKey = env.STRIPE_TEST_SECRET_KEY ?? '';
  const webhookSecret = env.STRIPE_TEST_WEBHOOK_SECRET ?? '';
  const moderationApiKey = env.GEMINI_API_KEY ?? '';
  const moderationModel = env.SUGGESTION_MODERATION_MODEL ?? '';
  if (
    !/^sk_test_[A-Za-z0-9]+$/.test(secretKey) ||
    !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret) ||
    !/^[1-9][0-9]*$/.test(env.STRIPE_TEST_SUGGESTION_AMOUNT ?? '') ||
    !Number.isSafeInteger(amount) ||
    amount > 99_999_999 ||
    !/^[a-z]{3}$/.test(currency) ||
    !moderationApiKey.trim() ||
    !moderationModel.trim()
  )
    throw new Error(
      'Incomplete or invalid Stripe test suggestion configuration',
    );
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
    amount,
    currency,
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
  metadata: z.object({ purchaseId: SuggestionPurchaseIdSchema }),
  amount_total: z.number().int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  status: z.enum(['open', 'complete', 'expired']),
});

export interface SuggestionCheckoutProvider {
  create(purchase: SuggestionPurchase): Promise<{ id: string; url: string }>;
  verify(
    body: Buffer,
    signature: string,
  ): VerifiedSuggestionPayment | undefined;
}

export function createStripeSuggestionProvider(
  settings: StripeSuggestionSettings,
  stripe = new Stripe(settings.secretKey, {
    timeout: 10_000,
    maxNetworkRetries: 1,
  }),
): SuggestionCheckoutProvider {
  return {
    async create(purchase) {
      const returnUrl = `${settings.webOrigin}/?suggestion_purchase=${purchase.id}`;
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          allowed_payment_method_types: ['card'],
          client_reference_id: purchase.id,
          metadata: { purchaseId: purchase.id },
          line_items: [
            {
              quantity: 1,
              price_data: {
                unit_amount: purchase.amount,
                currency: purchase.currency,
                product_data: { name: 'One moderated story suggestion (TEST)' },
              },
            },
          ],
          expires_at: Math.floor(
            (purchase.createdAt + CHECKOUT_LIFETIME_MS) / 1000,
          ),
          success_url: `${returnUrl}&checkout=returned`,
          cancel_url: `${returnUrl}&checkout=cancelled`,
        },
        { idempotencyKey: `suggestion-${purchase.id}` },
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
      if (session.metadata.purchaseId !== session.client_reference_id)
        throw new Error('Checkout purchase mismatch');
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
        purchaseId: session.client_reference_id,
        sessionId: session.id,
        amount: session.amount_total,
        currency: session.currency,
        outcome,
      };
    },
  };
}
