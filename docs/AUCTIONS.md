# Audience interaction

The local live room has a public FIFO suggestion queue. A verified local root
can submit AI-moderated text. An opt-in **Stripe test-only** path lets verified
non-root spectators submit AI-moderated text with one individual test payment;
see [local setup and policy](STRIPE_TEST_SUGGESTIONS.md). Any viewer can read
pending text and its order. Both paths are local-emulator-only. Use fictional test data.
Applied text is removed from the queue. Newly applied queued text remains in
public event history; earlier applied text remains private.

The fenced worker applies pending suggestions at least 30 seconds apart,
persisting the cursor and application time atomically with the intervention
event. A busy or unavailable worker can take longer. Suggestions are
untrusted observations, not commands; normal world validation and replay
still apply. An explicit episode restart discards pending items and unfinished
follow-through; unintroduced credit reservations are released, while already
introduced suggestions remain spent. The optional initial restart suggestion
remains private and is applied immediately outside the queue. Webhook replay
does not grant duplicate paid test suggestions. See [ADR 0016](adr/0016-public-local-suggestion-queue.md),
[ADR 0022](adr/0022-stripe-test-suggestions.md) and
[ADR 0025](adr/0025-suggestion-follow-through.md), as superseded for explicit
restarts by [ADR 0038](adr/0038-restart-isolation-and-public-cast.md).

The existing free, non-transferable test-credit ledger is independent of this
queue. No auctions or live payments are implemented. Test pricing is
explicitly configured; nothing sells credit packages. Audience submissions
use a fail-closed AI gate, as do new root suggestions. A separate production design
is still required. Any future
real-money feature requires explicit product approval, payment and legal
review, consumer disclosures, tax and refund handling.
