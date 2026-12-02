# ADR 0016: Public local suggestion queue

## Status

Accepted for local emulator testing

The applied-event visibility decision is superseded for new events by
[ADR 0024](0024-public-applied-suggestions.md).
The original unmoderated submission decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).
The restart discard decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Context

Spectators need to see the order of upcoming root suggestions. The existing
queue is durable, bounded, FIFO and private; it is not an auction or a payment
system. Suggestions are unmoderated and may contain sensitive text.

## Decision

Only a verified root may enqueue suggestions. Expose pending entries, including
their text and queue sequence, to anonymous viewers through a no-store,
local-emulator-only API. Do not expose user IDs, idempotency keys, discarded
entries or agent state. Existing pending entries also become visible. The UI
must clearly warn the root that submitted text is visible and unmoderated;
initial restart text remains private and bypasses the queue.

The worker commits the first pending item as soon as possible and subsequent
items at least 30 seconds after the last queued intervention. Persist the last
commit time with the queue cursor in the fenced event transaction and check
the interval again in that transaction. The interval survives worker and
episode restarts. A root episode restart still discards pending items and its
optional initial suggestion is immediate, outside this queue's rate limit.
The worker continues normal character decisions while the queue is waiting.

The queue view is a bounded polling projection, not the public event history;
applied text remains absent from snapshots and intervention events. Existing
replay, ordering and idempotency semantics remain unchanged.

## Consequences

This supersedes the pending-queue privacy decision in ADR 0008 for the local
feature only. No moderation, audience submissions, purchases, pricing or
refunds are implemented. Never expose this unmoderated local API as a public
deployment. Production audience participation requires a separate design,
moderation, authorization, security review and explicit product approval for
any real-money functionality.
