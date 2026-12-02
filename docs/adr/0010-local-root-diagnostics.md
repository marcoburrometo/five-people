# ADR 0010: Local root diagnostics

## Status

Accepted for local emulator testing only

## Context

Local root users need to see whether suggestions were queued and applied and
what subsequent agent decisions actually did. A model's response cannot prove
that a suggestion caused an action.

## Decision

Keep a bounded, process-local history of structured diagnostic observations.
Expose it through a polling endpoint protected by the same local-only guard
and verified root claim as intervention submission. The root UI displays queue
and commit identifiers, provider and selected-agent observations, validation
or fallback outcomes and committed action types. Provider usage is included
only when returned and validated. No suggestion text, prompts, credentials,
model reasoning, provider response text or private agent context is recorded.

The worker's ordinary fenced event and checkpoint writes remain authoritative.
Diagnostics are not replayed or used to make decisions, and do not assert
causation. A provider observation reports only how many root suggestions were
present in that actual request, not which suggestion influenced its response.
The history is limited to the current process and disappears on restart; old
and other workers' diagnostic details are unavailable, not inferred.

## Consequences

Polling provides live updates while root is signed in, without exposing a public
diagnostic stream. The diagnostic history is bounded and intentionally not a
durable audit log. Local unmoderated suggestions remain unsuitable for production.
