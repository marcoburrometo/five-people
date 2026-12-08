# ADR 0046: Creative suggestion plans

## Status

Implemented. This decision does not authorize deployment.

## Context

Supported audience suggestions require complete, recorded follow-through.
The planner's relevance check also rejects unrequested effects, discouraging
playful additions even when a plan fulfills the suggestion.

## Decision

The planner may include scene-appropriate creative additions alongside all
requested consequences. Both plan assessments should allow these additions,
provided they do not contradict or undo the request or repeat a previously
committed consequence. The requested actors, targets, consequences and order
still matter. Missing consequences, unsupported requests and claims of
unrecorded physical effects must not be reported as completed.

The existing plan size, moderation, privacy, schema and world-rule checks
continue to apply to every step, including additions. Relevance assessment
remains fail-closed and fallible; provider failures and unrelated plans retain
their existing retry behavior. Recorded events, transactional progress and
replay semantics do not change. The deterministic fake planner and assessor
remain intentionally limited rather than interpreting arbitrary suggestions.

## Consequences

Complete plans can have more personality without turning suggestions into
loose inspiration or weakening the completion guarantee. A model may still
misjudge a plan, and prompt changes do not guarantee a particular suggestion
will succeed.
