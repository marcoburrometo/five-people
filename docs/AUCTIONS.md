# Audience interaction

The local live room has a public FIFO suggestion queue. Only a verified local
root can submit text; any viewer can read pending text and its order. It is
unmoderated and restricted to the local emulator. Use fictional test data.
Applied text is removed from the queue and remains absent from public event
history, although model-generated dialogue may reveal it.

The fenced worker applies pending suggestions at least 30 seconds apart,
persisting the cursor and application time atomically with the intervention
event. A busy or unavailable worker can take longer. Suggestions are
untrusted observations, not commands; normal world validation and replay
still apply. An explicit episode restart discards pending items; the optional
initial restart suggestion remains private and is applied immediately outside
the queue. See [ADR 0016](adr/0016-public-local-suggestion-queue.md).

The existing free, non-transferable test-credit ledger is independent of this
queue. No auctions, purchases, pricing or payments are implemented. Audience
submissions require moderation and a separate production design. Any future
real-money feature requires explicit product approval, payment and legal
review, consumer disclosures, tax and refund handling.
