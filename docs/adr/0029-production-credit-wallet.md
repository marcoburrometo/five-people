# ADR 0029: Production credit wallet

## Status

Proposed for discussion. This ADR does not approve real-money functionality,
deployment, Stripe configuration changes, or any production transaction.
Implementation depends on the decisions and approvals listed below.

## Context

The existing wallet sells credit packs in Stripe test mode, only against local
Firebase emulators. Its ledger holds credits for moderated suggestions,
captures them when applied, and releases them if undeliverable. It does not
support live payments, refunds, or disputes. See
[ADR 0027](0027-spectator-credit-wallet.md) and
[the test-mode guide](../STRIPE_TEST_SUGGESTIONS.md).

The proposed product sells packs directly to spectators, denominated in USD,
with taxes included where applicable. Credits are non-transferable and do not
expire. The seller is based in Italy and would like to sell internationally.
Prices, credits per pack, cost per suggestion, eligible markets, refund and
dispute rules, and the legal and tax treatment of prepaid credits remain open.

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
reconciled with the wallet's immutable USD quote before adoption.

## Proposed safeguards, independent of the selected alternative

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
  no automatic credit reversal policy is assumed here.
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

## Decisions required before implementation

1. Select the seller model after confirming the account and prepaid-credit
   product are eligible for the selected Stripe offering.
2. Decide eligible launch markets, tax classification and timing, inclusive
   pricing, packs, suggestion costs, and customer disclosures.
3. Decide treatment of unused, reserved, and spent credits for partial and
   full refunds, disputes, and service failure, including operator authority.
4. Approve an implementation architecture covering webhook formats and
   versioning, ledger and data isolation, reconciliation, and rollback.

These decisions do not themselves authorize live payments or deployment;
those require separate explicit product approval and launch checks.

## References

- [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
- [Stripe webhooks](https://docs.stripe.com/webhooks)
- [Stripe Tax for Checkout](https://docs.stripe.com/tax/checkout)
- [Managed Payments eligibility](https://docs.stripe.com/payments/managed-payments/eligibility)
- [How Managed Payments works](https://docs.stripe.com/payments/managed-payments/how-it-works)
- [Stripe go-live checklist](https://docs.stripe.com/get-started/checklist/go-live)
