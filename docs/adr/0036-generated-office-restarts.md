# ADR 0036: Generated office restart setups

## Status

Implemented. This ADR does not authorize deployment.

## Context

Every administrative restart currently initializes the same authored launch
conflict and cast. The optional initial suggestion is processed separately and
cannot replace that initial setup, so characters may continue discussing an
unrelated software launch.

## Decision

- On each root or administrator restart, generate a fresh five-adult office
  setup: names, roles, goals, secrets, personalities and the shared story.
  Treat the optional initial text as the story premise and also retain its
  existing separate suggestion follow-through. Honor explicitly requested
  names where possible. Blank text requests a fresh office premise. Keep the
  existing room and supported world rules.
- Use an injected, budgeted, bounded scenario generator and a deterministic
  fake for tests. Treat input and output as untrusted. Validate the entire
  generated setup, including exactly five distinct valid identities, before
  creating a world. Do not execute code or grant tools. Public data must not
  contain the original private restart text, agent secrets or credentials;
  each character's private state remains isolated.
- Persist the validated initial world and optional intervention atomically
  with the existing fenced, idempotent restart transaction. Retries reuse the
  committed result; restoring and replaying an episode never regenerate it.
  Existing episodes and the ordinary daily initialization remain unchanged.
- If generation is unavailable, times out or returns invalid data, restart
  with the existing office setup as requested, and explicitly warn the
  administrator that the requested story and shuffle were not applied.
  Preserve moderation's fail-closed behavior. Never log the prompt or private
  generated context. The fallback warning must survive idempotent retries.
- The root/admin initial-setup view described in
  [ADR 0035](0035-guaranteed-suggestion-follow-through.md) must show the
  actual stored setup, including a fallback, rather than regenerate it.

## Consequences

Model generation and semantic coherence are fallible; structural validation
cannot prove that a story matches every nuance of a prompt. An intervention
remains separate from the setup, and its guarantee depends on the still
unimplemented execution design in ADR 0035. Generation incurs model cost and
the current process-local budget is not a distributed spending cap.
