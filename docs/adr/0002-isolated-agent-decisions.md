# ADR 0002: Isolated agent decisions

- Status: Accepted
- Date: 2026-12-02

## Context

The simulation runs synchronously with scripted decisions and owns the complete
world, including private agent state. Remote providers are asynchronous and
must never receive another agent's private state.

## Decision

Keep the world authoritative. Build an explicit, bounded perception for one
agent from its own private state and nearby public state. Record only actions
that agent can perceive as personal memories; whisper content is available
only to its sender and recipient. Derive observations during the reducer so
replay reproduces memories without calling a provider. New asynchronous events
mark observation recording explicitly; older events retain their original
replay semantics.

Use an injected provider with deterministic fake and configurable
OpenAI-compatible HTTP implementations. Treat provider results as untrusted:
validate their structure and apply the existing world rules before accepting
them. A bounded WAIT is used on provider, timeout, budget, or validation failure.
Reserve a configured maximum cost before each call, then account for reported
usage; retain the reservation if usage is unavailable or the call times out.
The budget is process-local and injected; durable, multi-worker accounting is
required before a production deployment.

## Consequences

Perception uses a fixed five-tile Manhattan distance rather than line of sight.
Changing observation rules later requires event-versioned replay. Provider
credentials and agent contexts remain server-side. This does not implement a
production worker, moderation, or distributed budget enforcement.
