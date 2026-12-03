# Local spectator credit wallet (Stripe test mode)

This opt-in experiment lets signed-in **non-root** spectators top up a
non-transferable credit wallet through **Stripe test-mode** Checkout and spend
credits on AI-moderated suggestions. The existing Firestore credit ledger is
the only balance source of truth. No auctions, subscriptions, live payments,
real money or deployment. Root permissions and root local suggestions are
entirely separate: root users get `403` on every wallet endpoint. See
[ADR 0027](adr/0027-spectator-credit-wallet.md) for the policy decisions.

## Setup

Use Node 22.12+, pnpm, Java 21+, a Stripe account in **test mode / sandbox**,
and the [Stripe CLI](https://docs.stripe.com/stripe-cli). Do not use live keys
or real card details. No publishable Stripe key is needed: the browser follows
a server-created hosted Checkout link.

Start `pnpm live:emulator` and `pnpm live:web` in separate terminals as in
the README. Log the Stripe CLI into your test account:

```sh
stripe login
stripe listen \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired \
  --forward-to http://127.0.0.1:3001/api/stripe/webhook
```

Keep the listener running. Privately put the following **server-only** values
in the gitignored root `.env.local` (never paste credentials into chat):

| Variable | Required value |
| --- | --- |
| `STRIPE_TEST_ENABLED` | `true` (defaults to disabled) |
| `STRIPE_TEST_SECRET_KEY` | Your sandbox/test secret key, starting `sk_test_` |
| `STRIPE_TEST_WEBHOOK_SECRET` | The current listener's signing secret, starting `whsec_`; not an unrelated dashboard endpoint's secret |
| `STRIPE_TEST_TOPUP_CURRENCY` | An explicitly chosen supported lowercase three-letter Stripe currency; no default |
| `STRIPE_TEST_TOPUP_PACKS` | JSON array of 1-10 packs `[{"id":"small","credits":5,"amount":500}]` (`amount` in Stripe minor units, unique `id`); no default and no production price implied |
| `SUGGESTION_CREDIT_COST` | Explicit positive integer credits held per suggestion; no default |
| `STRIPE_TEST_WEB_ORIGIN` | `http://127.0.0.1:5173` for the default local web client |
| `GEMINI_API_KEY` | Your server-side Gemini Developer API credential |
| `SUGGESTION_MODERATION_MODEL` | An explicitly chosen Gemini model supporting the OpenAI-compatible JSON chat endpoint |
| `LIVE_AI_DAILY_BUDGET_USD` | Positive estimated daily budget for model calls |
| `LIVE_AI_INPUT_USD_PER_MILLION` | Input token price for the selected Gemini model |
| `LIVE_AI_OUTPUT_USD_PER_MILLION` | Output token price for the selected Gemini model |

Choose **test** pack amounts that satisfy Stripe's currency-specific minimum.
For zero/three-decimal currencies consult [Stripe's currency rules](https://docs.stripe.com/currencies).
The test UI displays each pack's exact minor-unit amount and currency; Stripe
Checkout displays the formatted total before the test card is submitted.

Production uses a separate, explicitly enabled integration and isolated
balances; see the [live-wallet runbook](STRIPE_LIVE_WALLET.md). Nothing in this
local guide authorizes or enables real payments.

Starting `pnpm live:api` with this configuration explicitly enables Gemini
moderation requests when a spectator submits text; those requests may incur
model-provider charges. Use provider billing controls/quotas. Moderation shares
the process-local estimated live budget, has a 10-second timeout and bounded
output, not a guaranteed spend cap. When Gemini simulation is enabled, its
model must match `SUGGESTION_MODERATION_MODEL`. Leave
`LIVE_AI_PROVIDER=fake` to keep **simulation decisions** offline; moderation
still uses the configured Gemini model. No real model or Stripe calls are made
by the automated tests.

Startup rejects incomplete configuration, live keys, non-loopback origins,
non-demo Firebase projects and production mode. Keys must never use `VITE_*`
or `NEXT_PUBLIC_*` names, appear in browser bundles, or be committed. A changed
listener signing secret requires an API restart.

## Try the wallet

Register/sign in as a regular spectator, not a root user. New accounts start
with **0 credits**; there is no free grant. In **Spectator wallet (test only)**
choose a pack, follow the Stripe test Checkout link and pay with a Stripe test
card from [the testing guide](https://docs.stripe.com/testing), such as
`4242 4242 4242 4242`, a future expiry and a fictional CVC.

The browser return is **not** payment confirmation. Only a verified, signed
`checkout.session.completed` / `async_payment_succeeded` webhook for a
`paid`, non-live session whose amount and currency exactly match the stored
top-up credits the wallet, once, in the same Firestore transaction that marks
the top-up paid (receipts per Stripe event ID plus a deterministic ledger
operation key make replays and duplicate events no-ops). Expired, failed,
cancelled or mismatched sessions credit nothing. The raw body is verified with
the listener signing secret; stale timestamps and live-mode events are rejected.

## Spending credits

`POST /api/wallet/suggestions` with an idempotency key and text:

1. If the available balance is below `SUGGESTION_CREDIT_COST`, respond `402`
   without calling the moderation model.
2. Moderate with the fail-closed AI gate (`422` rejected, `503` unavailable);
   nothing is held in either case.
3. In one Firestore transaction, hold the cost (available -> reserved) and
   enqueue the suggestion. Concurrent submissions cannot overdraw; a full queue
   holds nothing. Retrying the same key and text returns the same suggestion;
   a different text is `409`.
4. When the fenced worker applies it, the hold is **captured** (spent). If the
   queue discards it, the hold is **released in full**. A 5-second API sweeper
   and the status endpoint settle these idempotently.

`GET /api/wallet` returns the balance and recent history
(`topup`, `suggestion-hold`, `suggestion-capture`, `suggestion-release`).
Credits are non-transferable, have no cash value and are not auctions.

## Limits

* Refunds, chargebacks and disputes of top-ups are **unsupported**: they do not
  adjust the ledger and need manual review (legal/tax/consumer-protection
  review is required before any real-money use).
* Cancelling Checkout leaves it pending and grants nothing; it expires after
  one hour. A paid event arriving for an already expired top-up is not
  credited automatically (the webhook returns an error for manual review).
* Test mode, local emulators and demo Firebase projects only.
