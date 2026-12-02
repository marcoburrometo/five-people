# ADR 0009: Local root suggestions with Gemini

## Status

Accepted for local emulator testing only

The original unmoderated submission decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Context

Root suggestions currently reach the offline fake provider but are withheld
from Gemini. Local testers want the model to incorporate the suggestion into
subsequent character decisions without altering the recorded past.

## Decision

Keep the existing demo-project, loopback, non-production and verified-root
guards regardless of provider. The fenced worker consumes suggestions using the
same durable event and replay path in either mode. Each selected agent receives
only its own observations, including the bounded suggestion as untrusted
fictional data, in the existing Gemini request context. No tools are available
to the model, and every response remains subject to action and world validation.
Reject a public speech action that repeats a recorded root suggestion verbatim.

The suggestion is sent to Google when Gemini is configured; it is not included
in public events or snapshots. The user must not enter personal or confidential
information. A model can still paraphrase or disclose fragments of a suggestion
in generated dialogue: exact-text matching is not moderation or a privacy
guarantee.

## Consequences

Suggestions remain unmoderated and the feature is not suitable for public or
production use. Responses are probabilistic; the model may ignore a suggestion
or produce invalid output that falls back to WAIT. Provider budgets and
timeouts continue to apply. Replay uses recorded events without model calls.
