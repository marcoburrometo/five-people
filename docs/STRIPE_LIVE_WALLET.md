# Production spectator wallet

**Live credit purchases and spectator suggestions are enabled.** Go-live
configuration was verified on Cloud Run revision `five-people-api-00015-zkh`:
public wallet configuration returns live mode, both purchase/submission flags
on, EUR 1 per credit inclusive of applicable taxes, and one credit per
suggestion. Room health returns `200`; unauthenticated purchase/submission
requests return `401`. No error entries were observed in the initial revision
log check.

Revision `five-people-api-00016-9sq` subsequently enabled all four approved
packs: 1, 2, 5 and 10 credits for EUR 1, 2, 5 and 10, respectively. The public
configuration was checked for the exact quantities/prices and both enabled
flags. The balance/CTA interface changes require a separate `pnpm deploy`;
updating the runtime packs does not publish the web build.

On 2026-12-03, the owner approved changing the price to EUR 2 per credit.
The current packs are 1, 2, 5 and 10 credits for EUR 2, 4, 9 and 16,
respectively. This gives 10% off the five-credit pack and 20% off the
ten-credit pack versus the base price. The suggestion still costs one credit.
Existing purchases and already-created Checkout Sessions keep their original
immutable amount. Cloud Run revision `five-people-api-00017-7j2` now serves
100% of traffic. Its public wallet configuration was verified with the exact
pack amounts, live mode enabled, one-credit suggestion cost, and purchase and
suggestion flags on. The room health endpoint returned `200` with the expected
Hosting CORS origin. No purchase was made for this configuration check.

The public `/legal/` page now contains the configured operator contact and
the published terms/privacy/support anchors. The owner approved the service
descriptions and opening sales while explicitly deferring additional legal
identification details. The page retains disclosure gaps rather than claiming
a complete legal or privacy notice.
The owner reports configured Stripe Tax, an active Italian
registration, purchase-time taxation and validated product tax code
`txcd_10103001`. The code and matching Gemini moderation model are configured
in Cloud Run. Tax calculation has not been independently verified: CLI
documentation/catalog access was denied. Coverage for other markets remains
unconfirmed. Both live secrets are installed in Secret Manager and bound to
Cloud Run with secret-scoped runtime access: `stripe-live-secret-key:1` and
`stripe-live-webhook-secret:1`. All three live payment flags and the
owner-attested commercial-readiness flag are `true`. The owner confirmed
enabling the live webhook destination and saving the terms URL in Stripe's
public business details. The unsigned-webhook probe was rejected with `400`.
The operator confirmed successful live Checkout, credit receipt, signed webhook
HTTP 200 and the subsequent suggestion check. Refund/dispute edge cases remain
covered by isolated automated tests, not manufactured real transactions. No
real payment was made by the agent. Technical activation does not establish
complete legal disclosures, Stripe API permissions, signing-secret correctness
or actual tax calculation.

### Public operator contact

Set `PUBLIC_LEGAL_OPERATOR_NAME` and `PUBLIC_LEGAL_CONTACT_EMAIL` in the
gitignored root `.env.local`. Both values are deliberately public: the latter
is used for support, complaints and privacy requests. Never put passwords,
credentials or private contact information in these variables.
`pnpm deploy` validates them before running commands and explicitly passes
only these public contact fields to the web build, alongside its existing
public Firebase configuration. Vite HTML-escapes the values into `/legal/`,
so the contact works without JavaScript or the wallet API.
Ordinary development/CI builds without these values show a visible missing
contact warning; partial or invalid configuration is an error.
Do not hardcode personal details in versioned sources or commit `.env.local`.
The presence of a name and contact does not fill the remaining legal/privacy
disclosures or establish regulatory compliance.

See [ADR 0029](adr/0029-production-credit-wallet.md) for the approved product
policy and the [local test guide](STRIPE_TEST_SUGGESTIONS.md) for sandbox use.
Never enable live mode against an emulator or use real cards in sandbox mode.
Automated tests use fake Stripe clients, including the live-shaped fixtures.

## What is delivered

- An eligible spectator sees available credits and a direct **Add credits**
  action beside the main suggestion CTA. The wallet distinguishes available
  and reserved credits; account balances refresh after payment and suggestion
  updates. Loading failures show an unavailable balance, never a fake zero.
- Suggestion composition and wallet management have independent native
  drawers. Selecting an offer immediately navigates to the validated
  Stripe-hosted Checkout URL in the same tab; there is no second Checkout
  button. An unsent suggestion draft is retained in per-account, per-mode
  session storage. Checkout returns open the wallet and resume authoritative
  payment-status checks; navigation itself never grants credits.
- Offer buttons render only the server-configured quantities and prices.
  The approved offer is 1, 2, 5 or 10 credits for EUR 2, 4, 9 or 16,
  respectively. Runtime pack configuration is updated separately from
  deploying the UI; the initial go-live revision quoted only the one-credit
  offer. Existing `one` IDs and purchased quotes remain valid.
- Hosted Checkout, inclusive EUR quotes, signed raw-body webhooks, immutable
  user/offer/amount/currency binding and once-only fulfillment.
- Two free credits for eligible newly created credit accounts; email addresses
  with `+` before `@` are not eligible. Separate `liveWallet*`
  collections. Existing live credit accounts are unchanged; existing Firebase
  users without a live credit account receive the grant on first use if eligible. Existing
  `accounts` and test payment records are never migrated implicitly.
  See [ADR 0030](adr/0030-registration-credit-grant.md).
- Authenticated spectator suggestions: moderation before reservation, spend
  on introduction, release if cancelled or undeliverable. No expiry of waiting
  suggestions, no promise of a character response or a visual outcome.
- Production generic credit hold/release/capture routes return `403`.
  Root and administrator accounts cannot use spectator-wallet routes.
- Durable per-user limits of ten top-up requests and ten suggestion requests
  per minute. This is a basic authenticated abuse control, not a global WAF.
- Signed financial notifications trigger authoritative Stripe reconciliation.
  Successful refunds and lost disputes reverse cumulative principal, excluding
  fees and capped at the original purchased credits. Partial reversals round
  up using exact integer arithmetic. Repeated notifications do not reverse
  twice; a financial correction produces compensating ledger entries.
- Spendable credits are deducted first. If insufficient, cancel the necessary
  waiting suggestions newest first, atomically with reservation release.
  Applied suggestions are never cancelled retroactively. A remaining deficit
  blocks new suggestions. Future voluntary purchases and released holds clear
  it first; no automatic payment-method debit is made. Cancelled suggestions
  are not recreated by later compensation.
- Open disputes do not freeze spending by explicit product choice; won
  disputes do not reverse credits. The operator accepts the associated risk.
- Five-second settlement loop; paginated financial recovery every thirty
  seconds even without viewers. Each scan handles up to ten purchases and
  persists its cursor; a full pass takes multiple scans. Paid sessions missing
  a webhook, including sessions created before a crash prevented local
  binding, can be recovered. Internal receipts use a `reconciliation_` prefix,
  not fabricated Stripe event IDs. Failed items are logged and retried on
  subsequent passes, without starving later purchases.

Reconciliation leases are acquired before fetching mutable refund/dispute state.
The final transaction checks the owner and lease; an expired worker cannot
overwrite a replacement. Queue cancellations conflict with worker commits and
are skipped by the queue cursor. A full 100-entry reversal uses at most 406
writes. Per-suggestion financial-release idempotency is anchored in the settled
suggestion and its ledger entry, rather than a second operations document.

## Before enabling live payments

1. Complete the draft terms, privacy and support page with real seller and
   controller identification, working contacts, applicable consumer rights,
   retention, lawful bases, processor/transfer information and effective dates.
   Have them reviewed for the actual service and intended markets. Stripe's
   required terms checkbox does not by itself implement any additional
   consumer-law consent. Do not waive statutory rights or invent legal facts.
2. Obtain qualified advice on whether these prepaid credits are taxed at
   purchase or redemption, the correct product tax code, registrations and
   permitted launch markets. Do not choose an arbitrary tax code to proceed.
3. Check live Stripe account payment readiness and existing Tax Settings.
   For purchase-time taxation, verify the approved code and applicable active
   registrations, then verify tax behavior in a sandbox or a live invoice
   preview (not a paid live tax calculation). Inspect `taxability_reason`:
   `not_collecting` is not successful tax setup. Automatic tax does not register
   the seller, file every return or make worldwide sales compliant. If the
   advisor requires redemption-time taxation or a country restriction, stop:
   the current purchase-time Checkout flow needs a corresponding change.
4. Configure Dashboard business, receipt, terms, privacy and support information.
   Review enabled payment methods and delayed-payment behavior. The API does
   not force a card-only payment-method list.
5. Create a restricted live API key privately. Grant Checkout Sessions write/read,
   Products/Prices as required by inline Checkout pricing, PaymentIntents,
   Charges, Refunds and Disputes read access. Verify the exact Dashboard
   permission dependencies in a sandbox; do not broaden to full access merely
   to suppress an error. Reconciliation never initiates cash refunds.
6. Create a live webhook endpoint for
   `https://five-people-api-thxnos6fcq-ew.a.run.app/api/stripe/webhook`,
   using API version `2026-11-18.endive`. Subscribe to:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`,
   `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
   `charge.dispute.funds_reinstated`, `charge.dispute.funds_withdrawn`.
   The endpoint must be reachable publicly, not protected by a browser sign-in.
7. Store the restricted live key and **that endpoint's** signing secret in
   Google Secret Manager. Give the runtime service account access only to
   those secrets; bind them as the server variables below. Never paste values
   into chat, commit them or give them a `VITE_`/`NEXT_PUBLIC_` prefix. Do not
   use the CLI listener's signing secret for the published endpoint.

## Explicit Cloud Run configuration

The local `.env.local` is not synchronized to Cloud Run by `pnpm deploy`.
Configure the existing service deliberately, with purchase/submission flags
off initially. Startup rejects incomplete live configuration; leave
`STRIPE_LIVE_ENABLED=false` until commercial/fiscal review is actually complete.

| Variable | Value / requirement |
| --- | --- |
| `NODE_ENV` | `production` |
| `STRIPE_TEST_ENABLED` | `false` |
| `STRIPE_LIVE_ENABLED` | `true` only for deliberate activation |
| `STRIPE_LIVE_COMMERCIAL_READY` | `true` only after all commercial/fiscal prerequisites are satisfied; not a substitute for review |
| `STRIPE_LIVE_TOPUPS_ENABLED` | Explicit `false`/`true`; controls new Checkout creation |
| `STRIPE_LIVE_SUGGESTIONS_ENABLED` | Explicit `false`/`true`; controls new submissions |
| `STRIPE_LIVE_SECRET_KEY` | Secret Manager binding to `rk_live_...` |
| `STRIPE_LIVE_WEBHOOK_SECRET` | Secret Manager binding to `whsec_...` |
| `STRIPE_LIVE_TOPUP_CURRENCY` | `eur` |
| `STRIPE_LIVE_TOPUP_PACKS` | `[{"id":"one","credits":1,"amount":200},{"id":"two","credits":2,"amount":400},{"id":"five","credits":5,"amount":900},{"id":"ten","credits":10,"amount":1600}]` |
| `SUGGESTION_CREDIT_COST` | Cost per suggestion: `1` credit |
| `STRIPE_LIVE_TAX_CODE` | Advisor-approved Stripe product tax code, not a guessed value |
| `LIVE_WEB_ORIGIN` | `https://five-people.live` |
| `LIVE_TERMS_URL`, `LIVE_PRIVACY_URL`, `LIVE_SUPPORT_URL` | Published final HTTPS documents/contact page, never the incomplete drafts |
| `SUGGESTION_MODERATION_MODEL` | Explicit production Gemini moderation model matching the configured simulation model |

Keep all Firebase emulator variables absent in production.
The existing production runtime, Gemini secrets, model budget, IAM and
single-instance fencing configuration remain required.

## Release and verification

Only after the prerequisites are met:

1. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, emulator tests and
   `pnpm build` locally. No automated test makes a real Stripe payment.
2. Publish and inspect the completed documents. Install/verify the live webhook
   and Secret Manager bindings. Deploy with new purchases/submissions disabled.
3. `pnpm deploy` preserves explicit runtime configuration. When live is already
   configured, it requires Secret Manager bindings and publishes Firestore
   query indexes before the API; wait for index readiness before opening sales.
   It never changes rules, inserts secrets or enables payment flags itself.
4. Confirm HTTP/CORS health, webhook signature verification, logs, no emulator
   connections, correct zero live balance, visible mode/prices/policy links and
   operator-only controls. Existing test balances must remain invisible.
5. Deliberately enable new top-ups and suggestions. The owner performs one
   genuine EUR 2 purchase using their own browser and payment method. The agent
   must not impersonate a buyer or use a Stripe test card against live mode.
6. Confirm exactly one credit, one moderated submission, reservation then
   capture on introduction, and no duplicate credit after webhook retry.
   Verify recovery and delayed methods in an isolated sandbox, not by manufacturing
   transactions in the real ledger.

## Operations and rollback

Monitor Stripe webhook delivery and API logs. Reconciliation errors are visible
as `Live wallet reconciliation failed...` / `Live wallet settlement failed...`.
Because recovery is paginated, a larger purchase history increases a full-scan
cycle; monitor scan duration and recovery delay before raising volume.

For an incident set `STRIPE_LIVE_TOPUPS_ENABLED=false` and, if necessary,
`STRIPE_LIVE_SUGGESTIONS_ENABLED=false`. Keep `STRIPE_LIVE_ENABLED=true`, the live
secrets and the live-compatible API running so webhooks, settlement and recovery
continue. Do not roll back to the old test-only API while live payments are in
flight, and do not resolve a deficit by manually minting credits. Inspect
Stripe's current payment/refund/dispute and the private ledger; correct the
source state or retry reconciliation. Cancellations are not undone automatically.

This work does not implement GitHub automatic deploys, monetary refunds in the
app, subscriptions, auctions or unrestricted worldwide selling.
