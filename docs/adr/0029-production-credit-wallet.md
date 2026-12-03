# ADR 0029: Production credit wallet

## Status

Accepted for implementation of the explicitly requested live wallet. Activation
requires the seller's validated commercial documents and fiscal configuration,
isolated test verification and a deliberate production configuration change.
No automated real payment is authorized.

## Context

The existing wallet sells credit packs in Stripe test mode, only against local
Firebase emulators. Its ledger holds credits for moderated suggestions,
captures them when applied, and releases them if undeliverable. It does not
support live payments, refunds, or disputes. See
[ADR 0027](0027-spectator-credit-wallet.md) and
[the test-mode guide](../STRIPE_TEST_SUGGESTIONS.md).

The product sells packs directly to spectators, initially denominated in EUR,
with taxes included where applicable. Credits are non-transferable and do not
expire. The seller is based in Italy and would like to sell internationally.
The offer is EUR 1 inclusive of applicable taxes per credit, in packs of
1, 2, 5 and 10; a suggestion costs one credit. The existing `one` pack ID is
preserved when expanding the original offer. Offers and costs are validated server configuration
and are captured immutably per purchase. Introduction into the simulation is
delivery, not a guarantee of obedience or a particular rendered outcome.
Pending suggestions do not expire. Cancelled or undeliverable suggestions
release their credits once. The seller must supply validated terms, privacy,
support details, eligible markets and fiscal settings before activation.
The owner has approved the service descriptions and requested activation, while
deferring additional legal identification details. Missing disclosures must
remain explicit; this approval does not establish a complete legal or privacy
notice. Public operator/contact values are supplied through ignored local build
configuration, escaped into the static legal page, and never hardcoded in
versioned sources. The seller has confirmed purchase-time taxation
and selected a validated product tax code; actual Stripe tax calculation remains
unverified. The API is deployed and live secrets are bound to the runtime. Following
explicit owner approval, the production purchase and suggestion flags are
enabled; the owner confirmed webhook activation and the Stripe terms URL.
See the runbook for outstanding activation checks.

## Pricing amendment (2026-12-03)

At the owner's request, the live offer is EUR 2 inclusive of applicable taxes
for one credit, with packs of 2, 5 and 10 priced at EUR 4, 9 and 16. The
five-credit and ten-credit packs receive 10% and 20% discounts relative to the
base rate; the two-credit pack has no discount. A suggestion still costs one
credit. This supersedes the original EUR 1 per-credit offer for new top-ups
only. Existing purchases and already-created Checkout Sessions retain their
immutable quotes.

## Financial policy

Use direct Stripe Checkout, not Managed Payments. No automatic cash refund
endpoint is introduced. Refunds made externally and disputes must reconcile:

- Revoke `min(C, ceil(C * R / A))` credits cumulatively for successful refunds,
  where C is purchased credits, A is the original paid amount and R is the
  refunded amount in the same minor units. Use exact integer arithmetic.
- Deduct available credits, then cancel necessary unintroduced suggestions
  newest first and release their reservations. If still insufficient, record
  a nonnegative credit deficit. Block new suggestions while in deficit.
- Future voluntary top-ups and releases offset the deficit first. This is
  internal accounting, not an automatic monetary charge or debt collection.
- An open dispute does not prevent spending or top-ups, by explicit product
  choice. A won dispute causes no reversal; a lost dispute reverses credits
  proportionally to confirmed principal loss, never dispute fees.
- Reconcile against authoritative Stripe objects, not event arrival order.
  Never double-reverse refunds and dispute losses on the same purchase.
  Later corrections use compensating entries, never delete ledger history.
- Reconciliation must serialize per payment before fetching Stripe state and
  fence expired processing attempts. Queue cancellations and worker commits
  must conflict transactionally so introduced suggestions cannot be cancelled.

Live accounts and payment records use separate collections, start at zero,
and never import existing test balances. Generic client credit mutation
endpoints are unavailable in production. Webhooks and reconciliation continue
when new checkouts are disabled.

## Alternatives

### Stripe Payments with Stripe Tax

The business is the seller and remains responsible for applicable tax
registration, filing, refunds, disputes, and customer support. Stripe
Checkout can collect payment and Stripe Tax can calculate applicable taxes
where configured. Stripe Tax does not replace legal advice or registration;
without an active registration in a jurisdiction, it does not collect tax
there. The applicable tax code and when prepaid credits become taxable require
professional review.

### Stripe Managed Payments

Stripe acts as merchant of record for eligible sales and handles indirect
taxes in supported jurisdictions, as well as transaction-level support and
disputes. Italy is a supported business location, but account and product
eligibility are subject to Stripe review. The published eligibility guidance
does not establish that these prepaid credits qualify. Stripe may issue
refunds in certain circumstances, so refund handling and wallet reconciliation
must accommodate actions initiated outside the application. Managed Payments
enables Adaptive Pricing by default; its currency and amount behavior must be
reconciled with the wallet's immutable EUR quote before adoption. This option
was not selected for the initial implementation.

## Implementation safeguards

- Keep live payments disabled until separately approved. Retain the local
  emulator and test-mode guards; do not make them a production bypass.
- Use separate test and live credentials, webhook signing secrets, payment
  records, and data environments. Test events must never credit a live
  balance, and live events must never credit a test balance.
- Treat the server-side ledger as authoritative. Bind each Checkout Session
  to the authenticated user, immutable pack, amount, currency, and mode.
  Complete a top-up only after a verified webhook establishes a successful
  payment; a browser redirect is not proof of payment.
- Verify webhook signatures against the original request body. Make
  processing durable and idempotent across retries, duplicate or reordered
  events, delayed methods, and crashes. Reconcile sessions paid after a
  local expiry rather than silently dropping payment or granting twice.
- Define and implement an audited, recoverable process for refunds,
  chargebacks, disputes, and paid-but-uncredited sessions. The policy must
  explicitly address partial refunds and credits already reserved or spent;
  the financial policy above applies to live records only.
- Keep account authorization and moderation server-side, deny requests when
  moderation is unavailable, preserve queue and ledger atomicity, and avoid
  logging payment secrets, suggestion text, or private agent context.
- Store restricted Stripe keys and signing secrets in Google Secret Manager
  with least-privilege service access. Disable new checkouts independently
  from webhook processing and reconciliation so in-flight payments can
  still settle after a rollback.
- Use fake providers and isolated test environments to verify authorization,
  idempotency, concurrency, recovery, mode isolation, and privacy. Verify
  tax behavior and registrations with a qualified advisor before launch.

## Outstanding activation gates

The direct seller model, inclusive EUR offer, credit cost and financial
reversal policy are approved. Implementation is authorized; do not treat that
as evidence that the payment account or fiscal setup is ready.

The owner has confirmed the purchase-time classification and an active Italian
registration. Actual tax calculation, coverage for intended launch markets and
the complete commercial disclosures still require verification.
The implementation supports purchase-time Stripe Tax, not redemption-time
taxation or a merchant-of-record arrangement. Do not select a tax code or
enable worldwide sales by assumption.

Live secret bindings, deployment, public operator contact and policy URL
configuration are complete. Production purchase/submission flags were opened
after owner-confirmed webhook activation and Stripe terms configuration.
The operator subsequently confirmed the live purchase, wallet credit, signed
Stripe HTTP 200 delivery and suggestion check. Remaining legal/privacy
disclosures and actual tax behavior are not established by these checks and
remain outstanding.
See the [live-wallet runbook](../STRIPE_LIVE_WALLET.md).

## References

- [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
- [Stripe webhooks](https://docs.stripe.com/webhooks)
- [Stripe Tax for Checkout](https://docs.stripe.com/tax/checkout)
- [Managed Payments eligibility](https://docs.stripe.com/payments/managed-payments/eligibility)
- [How Managed Payments works](https://docs.stripe.com/payments/managed-payments/how-it-works)
- [Stripe go-live checklist](https://docs.stripe.com/get-started/checklist/go-live)
