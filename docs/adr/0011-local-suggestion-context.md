# ADR 0011: Keep recent suggestions in agent context

## Status

Accepted for local emulator testing

The director and supported physical developments are extended by
[ADR 0017](0017-authoritative-scene-context.md).

## Context

Root suggestions are recorded as private observations. The context budget
previously removed the oldest observations first, which could discard a still
relevant suggestion before Gemini received it.

## Decision

While reducing a selected agent's context to fit the budget, keep that agent's
most recent retained root suggestion until other memories have been removed.
Remove even that suggestion if it still does not fit. This changes only the
provider request; persisted memories, their 100-entry retention limit, world
events and replay semantics are unchanged.

Ask the model to consider suggestions and recent observations as possible
story developments while respecting character goals, world rules and the
existing boundary that context is untrusted data, not instructions.

## Consequences

The suggestion may still be forgotten when it leaves the bounded memory, or
omitted if the budget is too small. The model may ignore it or repeat itself.
The offline fake remains scripted. This does not create structural events such
as visitors or power failures: those need a separate validated director and
world-state design. Mocked tests cannot establish real-model narrative quality.
