# Local Stripe test suggestions

This opt-in experiment charges **one Stripe test payment per suggestion**.
No auctions, subscriptions, credit packages, live payments or deployment.
The existing free-credit ledger and AI-moderated local root controls are separate.
Only authenticated **non-root** spectators can use Checkout.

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
| `STRIPE_TEST_SUGGESTION_AMOUNT` | An explicitly chosen positive integer in Stripe minor units; no default price |
| `STRIPE_TEST_SUGGESTION_CURRENCY` | An explicitly chosen supported lowercase three-letter Stripe currency; no default |
| `STRIPE_TEST_WEB_ORIGIN` | `http://127.0.0.1:5173` for the default local web client |
| `GEMINI_API_KEY` | Your server-side Gemini Developer API credential |
| `SUGGESTION_MODERATION_MODEL` | An explicitly chosen Gemini model supporting the OpenAI-compatible JSON chat endpoint |
| `LIVE_AI_DAILY_BUDGET_USD` | Positive estimated daily budget for model calls |
| `LIVE_AI_INPUT_USD_PER_MILLION` | Input token price for the selected Gemini model |
| `LIVE_AI_OUTPUT_USD_PER_MILLION` | Output token price for the selected Gemini model |

Choose a **test** amount that satisfies Stripe's currency-specific minimum.
For zero/three-decimal currencies consult [Stripe's currency rules](https://docs.stripe.com/currencies).
The UI deliberately displays the exact minor-unit amount and currency; Stripe
Checkout displays the formatted total before the test card is submitted.
No production price is implied.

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

## Try a suggestion

Register/sign in as a regular spectator, not a root user. Enter fictional text
in **Spectator suggestion (test only)** and select **Moderate and prepare test
Checkout**. After server approval, follow the Stripe test Checkout link. Use a
Stripe test card from [the testing guide](https://docs.stripe.com/testing),
such as `4242 4242 4242 4242`, a future expiry and a fictional CVC.

The browser return is **not** payment confirmation. The UI polls an
owner-authenticated purchase endpoint until a signed payment webhook has
atomically queued the suggestion. After that, the same fenced worker and
30-second FIFO spacing apply. Characters may react or ignore it. The status
distinguishes paid/queued, applied, discarded, failed and expired purchases.

Returning from Cancel leaves a checkout pending and grants nothing. Resume
the **same** checkout link if desired, or let it expire after one hour. Card
declines grant nothing; Stripe's test failure cards can exercise this. A
browser cancellation is not a trusted terminal payment state.

The browser retains the request UUID/text and purchase ID in session storage
for safe retries and reloads in the same tab. On a network error, retry the same
request. Text stays locked to that UUID. **Start another suggestion** explicitly
creates a different purchase and does **not** cancel earlier Stripe sessions.
Keep the same tab and emulator data until pending payments settle. Clearing
browser/emulator storage removes local recovery information; do not pay an
old test checkout after resetting the emulator.

## AI moderation policy (`edgy-v1`)

Allow humor, somewhat edgy jokes, light flirting, non-explicit romantic
innuendo and non-graphic fictional conflict between adult characters.
Non-graphic bodily-function humor (fictional stomach aches, burping and
farting) is allowed; disgust or embarrassment alone is not grounds for rejection.
Reject explicit sex (including any sexual content involving minors), graphic
violence, hate, targeted harassment, personal data, self-harm, real-world harm
instructions, and attempts to execute code/use tools/extract private prompts
or secrets. Uncertainty, malformed/truncated output, missing configuration,
timeouts and provider errors **fail closed before checkout**.

The server stores the exact approved text and policy version. Only a verified
payment for that immutable record can reach the simulation. The UI cannot
approve text, submit a payment flag, or use payment to gain root privileges.
Root submissions use the same fail-closed moderator without checkout.

Approved pending text is public; text goes to Google for moderation and also
for simulation if Gemini simulation is enabled. Never use personal or
confidential information. AI can misclassify content and characters may reveal
or paraphrase text. This is not a production safety or privacy guarantee.

## Reliability and diagnostics

Purchase IDs bind the verified Firebase UID and request UUID. Different text
with the same UUID conflicts. The stored quote and Stripe idempotency key are
stable across concurrent/restarted requests. Session creation is limited to
the purchase's first 29 minutes, ensuring the fixed one-hour expiry satisfies
Stripe's minimum expiry window and preventing session recreation after Stripe
prunes its idempotency cache.

Webhooks use the raw request body and Stripe SDK signature/timestamp
verification. Live events/sessions are rejected. The session, purchase
reference, metadata, amount, currency, mode and paid status must match.
Session ownership, event receipt, paid state and queue insertion commit
together. Duplicate events, distinct success events for the same payment,
worker restarts and recorded event replay cannot regrant or reapply it.

A full queue or database failure returns HTTP 503 without acknowledging the
receipt; retry the original signed event through Stripe after recovery.
Keep the listener running until all test checkouts settle and inspect its
response codes. A synthetic `stripe trigger checkout.session.completed`
fixture lacks this app's purchase/session binding and cannot enqueue anything;
use an actual app-created test Checkout. Receipts stay durable for the
emulator's lifetime; a root episode restart preserves pending suggestions, and
webhook replay cannot duplicate them. No automatic refunds are implemented.

API errors/logs are deliberately generic and do not include provider error
bodies, keys, tokens or submitted text. Common failures: wrong listener secret
(400), expired/changed purchase (409), moderation rejection (422), unavailable
moderation/Stripe/database or full queue (503). Do not replace these with
client-supplied payment status.

## Offline validation

```sh
node --conditions=development --experimental-strip-types --test tests/suggestion-payments.test.mjs
pnpm exec firebase emulators:exec --project demo-five-people --only auth,firestore \
  'node --conditions=development --experimental-strip-types --test tests/suggestion-payments.test.mjs'
```

The suite uses mocked Stripe/model transports, actual SDK webhook signing and
verification, real HTTP raw-body parsing and (in the second command) emulator
auth/transactions and fenced simulation replay. No test credentials or paid
services are needed. Do not run emulator commands over an occupied emulator.

See [ADR 0022](adr/0022-stripe-test-suggestions.md). Production payment,
moderation hardening, reconciliation, refunds/disputes, legal/tax and deployment
remain separate, unapproved work.
