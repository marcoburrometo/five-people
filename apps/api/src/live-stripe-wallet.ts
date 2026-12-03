import { createHash, randomUUID } from 'node:crypto';
import {
  SuggestionPurchaseIdSchema,
  type WalletConfig,
  WalletPackSchema,
} from '@five-people/contracts';
import type { FirestoreWallet } from '@five-people/database';
import Stripe from 'stripe';
import { z } from 'zod';
import type { WalletCheckoutProvider } from './stripe-wallet.ts';

const integration = 'five-people-wallet-live';
export interface LiveWalletSettings {
  secretKey: string;
  webhookSecret: string;
  webOrigin: string;
  taxCode: string;
  config: WalletConfig;
}

export function liveWalletSettings(
  env: NodeJS.ProcessEnv,
): LiveWalletSettings | undefined {
  if (
    env.STRIPE_LIVE_ENABLED === undefined ||
    env.STRIPE_LIVE_ENABLED === 'false'
  )
    return undefined;
  if (
    env.STRIPE_LIVE_ENABLED !== 'true' ||
    env.NODE_ENV !== 'production' ||
    env.STRIPE_TEST_ENABLED === 'true' ||
    env.FIRESTORE_EMULATOR_HOST ||
    env.FIREBASE_AUTH_EMULATOR_HOST
  )
    throw new Error('Invalid live wallet environment');
  const required = (name: string) => {
    const value = env[name];
    if (!value || value !== value.trim())
      throw new Error(`${name} is required`);
    return value;
  };
  const flag = (name: string) => {
    if (!['true', 'false'].includes(required(name)))
      throw new Error(`${name} must be true or false`);
    return env[name] === 'true';
  };
  const webOrigin = new URL(required('LIVE_WEB_ORIGIN'));
  if (
    webOrigin.protocol !== 'https:' ||
    webOrigin.username ||
    webOrigin.password ||
    webOrigin.pathname !== '/' ||
    webOrigin.search ||
    webOrigin.hash
  )
    throw new Error('Live wallet requires an HTTPS web origin');
  const policyUrl = (name: string) => {
    const url = new URL(required(name));
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error(`${name} must be HTTPS`);
    return url.href;
  };
  const secretKey = required('STRIPE_LIVE_SECRET_KEY');
  const webhookSecret = required('STRIPE_LIVE_WEBHOOK_SECRET');
  if (
    !/^rk_live_[A-Za-z0-9]+$/.test(secretKey) ||
    !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret)
  )
    throw new Error(
      'Live wallet requires a restricted live key and webhook secret',
    );
  const packs = z
    .array(WalletPackSchema)
    .min(1)
    .max(10)
    .parse(JSON.parse(required('STRIPE_LIVE_TOPUP_PACKS')));
  if (new Set(packs.map((pack) => pack.id)).size !== packs.length)
    throw new Error('Live pack IDs must be unique');
  const suggestionCost = Number(required('SUGGESTION_CREDIT_COST'));
  if (
    !Number.isSafeInteger(suggestionCost) ||
    suggestionCost <= 0 ||
    suggestionCost > 1e9
  )
    throw new Error('Invalid suggestion credit cost');
  const currency = required('STRIPE_LIVE_TOPUP_CURRENCY');
  if (currency !== 'eur')
    throw new Error('Initial live wallet supports EUR only');
  if (env.STRIPE_LIVE_COMMERCIAL_READY !== 'true')
    throw new Error('Live commercial and fiscal review must be confirmed');
  const taxCode = required('STRIPE_LIVE_TAX_CODE');
  if (!/^txcd_\d+$/.test(taxCode))
    throw new Error('A verified Stripe tax code is required');
  return {
    secretKey,
    webhookSecret,
    webOrigin: webOrigin.origin,
    taxCode,
    config: {
      enabled: true,
      mode: 'live',
      currency,
      packs,
      suggestionCost,
      topUpsEnabled: flag('STRIPE_LIVE_TOPUPS_ENABLED'),
      suggestionsEnabled: flag('STRIPE_LIVE_SUGGESTIONS_ENABLED'),
      termsUrl: policyUrl('LIVE_TERMS_URL'),
      privacyUrl: policyUrl('LIVE_PRIVACY_URL'),
      supportUrl: policyUrl('LIVE_SUPPORT_URL'),
    },
  };
}

const SessionSchema = z.object({
  id: z.string().regex(/^cs_live_[A-Za-z0-9_]+$/),
  livemode: z.literal(true),
  mode: z.literal('payment'),
  client_reference_id: SuggestionPurchaseIdSchema,
  metadata: z.object({ topUpId: SuggestionPurchaseIdSchema }),
  amount_total: z.number().int().positive(),
  currency: z.literal('eur'),
  payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  status: z.enum(['open', 'complete', 'expired']),
});

export function createLiveStripeWalletProvider(
  settings: LiveWalletSettings,
  wallet: FirestoreWallet,
  stripe = new Stripe(settings.secretKey, {
    apiVersion: '2026-11-18.endive',
    timeout: 10_000,
    maxNetworkRetries: 1,
  }),
  clock = { now: () => new Date() },
): WalletCheckoutProvider {
  const paymentFromSession = (
    object: unknown,
    eventId: string,
    outcome?: 'paid' | 'failed' | 'expired',
  ) => {
    const metadata = z
      .object({
        metadata: z.record(z.string(), z.string()).nullable().optional(),
      })
      .parse(object).metadata;
    if (metadata?.integration !== integration) return undefined;
    const session = SessionSchema.parse(object);
    if (session.metadata.topUpId !== session.client_reference_id)
      throw new Error('Top-up mismatch');
    const state =
      outcome ??
      (session.payment_status === 'paid'
        ? 'paid'
        : session.status === 'expired'
          ? 'expired'
          : undefined);
    if (!state) return undefined;
    if (
      state === 'paid' &&
      (session.payment_status !== 'paid' || session.status !== 'complete')
    )
      return undefined;
    if (state === 'expired' && session.status !== 'expired')
      throw new Error('Invalid checkout expiry');
    if (state !== 'paid' && session.payment_status === 'paid')
      throw new Error('Paid session cannot fail');
    return {
      eventId,
      topUpId: session.client_reference_id,
      sessionId: session.id,
      amount: session.amount_total,
      currency: session.currency,
      outcome: state,
      mode: 'live' as const,
    };
  };
  const reconcileCharge = async (chargeId: string) => {
    const charge = await stripe.charges.retrieve(chargeId);
    if (!charge.livemode) throw new Error('Invalid live charge');
    if (!charge.payment_intent) return;
    const intent =
      typeof charge.payment_intent === 'string'
        ? await stripe.paymentIntents.retrieve(charge.payment_intent)
        : charge.payment_intent;
    if (intent.metadata.integration !== integration) return;
    if (
      !intent.livemode ||
      intent.status !== 'succeeded' ||
      (typeof intent.latest_charge === 'string'
        ? intent.latest_charge
        : intent.latest_charge?.id) !== chargeId
    )
      throw new Error('Charge does not match the successful live payment');
    const id = SuggestionPurchaseIdSchema.parse(intent.metadata.topUpId);
    const known = await wallet.findTopUp(id);
    if (
      !known ||
      !known.sessionId ||
      known.amount !== charge.amount ||
      known.currency !== charge.currency
    )
      throw new Error('Financial event does not match the purchase');
    const checkout = await stripe.checkout.sessions.retrieve(known.sessionId);
    const boundIntent =
      typeof checkout.payment_intent === 'string'
        ? checkout.payment_intent
        : checkout.payment_intent?.id;
    if (
      !checkout.livemode ||
      checkout.metadata?.integration !== integration ||
      checkout.metadata.topUpId !== id ||
      checkout.client_reference_id !== id ||
      boundIntent !== intent.id
    )
      throw new Error(
        'Financial event does not match the bound Checkout payment',
      );
    const owner = randomUUID();
    await wallet.claimReconciliation(id, owner, clock.now().getTime());
    try {
      let refunded = 0;
      for await (const refund of stripe.refunds.list({
        charge: charge.id,
        limit: 100,
      })) {
        if (refund.currency !== known.currency)
          throw new Error('Refund currency mismatch');
        if (refund.status === 'succeeded') refunded += refund.amount;
      }
      let lost = 0;
      for await (const dispute of stripe.disputes.list({
        charge: charge.id,
        limit: 100,
      })) {
        if (dispute.currency !== known.currency)
          throw new Error('Dispute currency mismatch');
        if (dispute.status === 'lost') lost += dispute.amount;
      }
      await wallet.reconcile(id, owner, { refunded, lost }, clock.now());
    } finally {
      await wallet.releaseReconciliation(id, owner);
    }
  };
  return {
    async create(topUp) {
      const suffix = Array.from(
        createHash('sha256').update(topUp.id).digest().subarray(0, 8),
        (value) => String.fromCharCode(97 + (value % 26)),
      ).join('');
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          integration_identifier: `five-people-${suffix}`,
          client_reference_id: topUp.id,
          metadata: { topUpId: topUp.id, integration },
          payment_intent_data: { metadata: { topUpId: topUp.id, integration } },
          automatic_tax: { enabled: true },
          adaptive_pricing: { enabled: false },
          consent_collection: { terms_of_service: 'required' },
          line_items: [
            {
              quantity: 1,
              price_data: {
                unit_amount: topUp.amount,
                currency: topUp.currency,
                tax_behavior: 'inclusive',
                product_data: {
                  name: `${topUp.credits} spectator credits`,
                  tax_code: settings.taxCode,
                },
              },
            },
          ],
          success_url: `${settings.webOrigin}/?wallet_topup=${topUp.id}&checkout=returned`,
          cancel_url: `${settings.webOrigin}/?wallet_topup=${topUp.id}&checkout=cancelled`,
          expires_at: Math.floor((topUp.createdAt + 3_600_000) / 1000),
        },
        { idempotencyKey: `live-wallet-topup-${topUp.id}` },
      );
      if (
        !session.livemode ||
        !session.id.startsWith('cs_live_') ||
        !session.url
      )
        throw new Error('Invalid live checkout session');
      const url = new URL(session.url);
      if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com')
        throw new Error('Invalid live checkout URL');
      return { id: session.id, url: session.url };
    },
    verify(body, signature) {
      const event = stripe.webhooks.constructEvent(
        body,
        signature,
        settings.webhookSecret,
        300,
      );
      if (!event.livemode)
        throw new Error('Test events are forbidden in the live wallet');
      if (
        [
          'charge.refunded',
          'refund.updated',
          'refund.created',
          'refund.failed',
          'charge.dispute.created',
          'charge.dispute.updated',
          'charge.dispute.closed',
          'charge.dispute.funds_reinstated',
          'charge.dispute.funds_withdrawn',
        ].includes(event.type)
      ) {
        const object = z
          .object({
            id: z.string(),
            charge: z
              .union([z.string(), z.object({ id: z.string() })])
              .nullable()
              .optional(),
          })
          .parse(event.data.object);
        const chargeId =
          event.type === 'charge.refunded'
            ? object.id
            : typeof object.charge === 'string'
              ? object.charge
              : object.charge?.id;
        if (!chargeId || !/^ch_[A-Za-z0-9]+$/.test(chargeId))
          throw new Error('Missing Stripe charge');
        return { kind: 'financial', eventId: event.id, chargeId };
      }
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
      return paymentFromSession(event.data.object, event.id, outcome);
    },
    async reconcile(event) {
      await reconcileCharge(event.chargeId);
    },
    async recover() {
      const batch = await wallet.reconciliationBatch();
      let failures = 0;
      for (const topUp of batch) {
        try {
          let sessionId = topUp.sessionId;
          if (!sessionId) {
            for await (const session of stripe.checkout.sessions.list({
              created: {
                gte: Math.floor(topUp.createdAt / 1000),
                lte: Math.ceil((topUp.createdAt + 3_600_000) / 1000),
              },
              limit: 100,
            })) {
              if (
                session.metadata?.integration === integration &&
                session.metadata.topUpId === topUp.id
              ) {
                if (sessionId)
                  throw new Error(
                    'Multiple checkout sessions for one purchase',
                  );
                sessionId = session.id;
              }
            }
          }
          if (!sessionId) {
            await wallet.expireUnboundTopUp(topUp.id, clock.now().getTime());
            continue;
          }
          const session = await stripe.checkout.sessions.retrieve(sessionId);
          const outcome = paymentFromSession(
            session,
            `reconciliation_${session.id}_${session.payment_status}_${session.status}`,
          );
          if (!outcome || outcome.topUpId !== topUp.id) {
            if (
              session.metadata?.integration !== integration ||
              session.metadata.topUpId !== topUp.id
            )
              throw new Error('Recovery checkout mismatch');
            continue;
          }
          await wallet.confirmTopUp(outcome, clock.now());
          if (outcome.outcome === 'paid') {
            const intentId =
              typeof session.payment_intent === 'string'
                ? session.payment_intent
                : session.payment_intent?.id;
            if (!intentId) throw new Error('Missing payment intent');
            const intent = await stripe.paymentIntents.retrieve(intentId);
            const chargeId =
              typeof intent.latest_charge === 'string'
                ? intent.latest_charge
                : intent.latest_charge?.id;
            if (!chargeId) throw new Error('Missing paid charge');
            await reconcileCharge(chargeId);
          }
        } catch {
          failures++;
          console.error(
            'Live wallet reconciliation failed for a purchase; will retry on the next scan.',
          );
        }
      }
      await wallet.advanceReconciliation(batch.at(-1)?.id);
      if (failures)
        throw new Error(`${failures} wallet reconciliations require retry`);
    },
  };
}
