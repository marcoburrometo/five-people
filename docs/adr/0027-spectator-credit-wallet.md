# ADR 0027: Spectator credit wallet on the existing ledger

## Status

Accepted for opt-in local, Stripe **test-mode** use only (issue #35). No live
payments, real money, auctions or deployment are approved. Supersedes
[ADR 0022](0022-stripe-test-suggestions.md).

## Decision

* The Firestore credit ledger (ADR 0006) stays the single balance source of
  truth. The wallet adds `topup` operations and per-suggestion holds with the
  reference `suggestion:<id>`; history is read from the ledger.
* Top-ups use hosted Stripe test Checkout. Credits are granted only by a
  signature-verified, non-live, paid webhook whose amount/currency match the
  stored top-up, idempotently (event receipt + deterministic operation key).
* Suggestions: balance check, then fail-closed AI moderation, then one
  transaction that holds credits and enqueues. Applied -> capture;
  discarded/undeliverable -> full release. Moderation rejection, outage or a
  full queue never holds credits.
* Product choices (explicit, not defaults): pack ids/credits/amounts, currency
  and per-suggestion cost come from environment configuration with no built-in
  values. **Initial free credits are removed** (new accounts start at 0; the
  ledger takes an `initialGrant` option that defaults to 0).
* Refunds, chargebacks and disputes are out of scope and need manual review.
* Root permissions and the root local suggestion path are untouched; root
  users are rejected from wallet endpoints.

## Consequences

Old `/api/suggestions/checkout` purchases are removed. Any real-money launch
needs separate product, legal and tax approval.
