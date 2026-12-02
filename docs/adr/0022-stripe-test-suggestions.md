# ADR 0022: Individually paid test-mode spectator suggestions

## Status

Superseded by [ADR 0027](0027-spectator-credit-wallet.md) (credit wallet
replaces per-suggestion checkout; this record is historical).

Accepted for opt-in local emulator testing only, implementing issue #31.
No live payments or production deployment are approved.

The original root moderation exception is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

The restart discard decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Context

Authenticated non-root spectators need moderated free-text suggestions, paid
individually rather than through auctions or credit packages. The root's
unmoderated local controls must remain separate. The existing durable FIFO
already commits an intervention and its cursor in one fenced transaction.

## Decision

Add a separate spectator API, enabled explicitly with server-only test Stripe
credentials, webhook secret, integer minor-unit price and currency. Require the
existing loopback/demo/non-production guards. Reject live Stripe keys, sessions
and events. Restrict Checkout to one card payment for one suggestion. Neither
browser redirects nor client payment claims authorize enqueueing.

Before creating a checkout, validate bounded text and require a successful
structured Gemini AI moderation approval under the versioned `edgy-v1` policy:
allow humor, light flirting, romantic innuendo and non-graphic fictional conflict;
reject explicit sex, graphic violence, hate, targeted harassment, personal data,
self-harm, real-world harm instructions and prompt/tool/secret-extraction attacks.
The moderation model and feature switch are an explicit opt-in; missing credentials,
timeouts, malformed responses and service errors deny submission. Send only
fictional suggestion text, never agent context, to moderation. This is a local
prototype moderation gate, not a production safety guarantee.

Persist immutable moderated text, owner, quote and request UUID before calling
Stripe. Scope the durable purchase ID to the verified user and request UUID.
Use that ID as Stripe's idempotency key and bind the returned session to it.
Checkout expires after one hour. Only attempt creation during the first 29
minutes, preserving Stripe's minimum 30-minute expiry window. Never create
another session for that purchase after this retry window, including after
Stripe's idempotency retention period.
Retries with different text conflict. A new request UUID is an explicit new
individual purchase.

Verify signed webhooks against the raw body with Stripe's SDK and timestamp
tolerance. Check test mode, session ID, purchase metadata, amount, currency,
payment mode and paid status. Commit payment receipt, event deduplication and
queue insertion in the same Firestore transaction. A full queue returns a
retryable failure; it must not acknowledge and lose a paid suggestion.
Never put text, user IDs, secrets or prompts in Stripe metadata or logs.

Share only queue persistence mechanics with root. Payment grants no root role
or root endpoint access. The internal `root.intervention` event name is a
legacy queue event, not an authorization claim. The worker's existing fenced
event/cursor transaction and recorded replay give effect-once consumption.
Keep durable receipts even after application or root restart, preventing
webhook replays from regranting a discarded suggestion. Root restart may
discard paid test suggestions just like other queued items; expose that state
to the owner. Free credits remain independent.

## Consequences

Local setup needs a Stripe test account and signed webhook forwarding, plus a
separately configured moderation provider. Automated tests inject both
providers and never use paid services. Approved pending text remains publicly
visible; generated dialogue can reveal it. Characters need not obey it.
Refunds, disputes, live pricing, tax/legal review, rate limits, production
moderation, reconciliation and deployment require separate work before any
real-money use.
