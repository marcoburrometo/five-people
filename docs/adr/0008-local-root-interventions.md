# ADR 0008: Local root interventions

The original unmoderated submission decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Status

Accepted for local emulator testing only

The pending queue visibility and timing are superseded by
[ADR 0016](0016-public-local-suggestion-queue.md).
Newly applied queued text is public as described in
[ADR 0024](0024-public-applied-suggestions.md); initial restart text remains private.

## Context

Root spectators need to introduce free-text story suggestions. No prompt
moderation or safe production translation system exists yet. The local room
uses an offline fake provider, Firebase emulators and a fenced worker.

## Decision

Enable the feature only in the local live-room entry point after checking the
demo project, loopback emulator hosts and ports, loopback binding and non-production
environment. Verify Firebase ID tokens and require the server-controlled
`root: true` custom claim for every submission. The UI role is only a display
hint. The Auth emulator's admin SDK is the only supported local provisioning
path; clients cannot assign claims.

Accept bounded text as untrusted fictional story data, not executable commands,
and keep it out of the public event stream. This is not content moderation.
Maintain a server-only, globally ordered, bounded queue with idempotent client
request IDs. The fenced worker consumes its next entry by committing an
intervention event, private observations and the queue cursor atomically.
The reducer records the suggestion as a bounded observation for each agent.
Replay consumes recorded events without a model call; subsequent decisions may
respond to the observation, not obey it as a system instruction. Pending entries
survive restarts and episode rollover.
Root episode restart preserves pending suggestions; see
[ADR 0025](0025-suggestion-follow-through.md).

## Consequences

The local feature is intentionally unmoderated and must never be enabled for
public use or production. A production design requires substantive moderation,
authorization, operational controls and security review. The fake provider
reacts generically to a new suggestion without interpreting its wording.
Gemini mode can use these observations for local testing; see
[ADR 0009](0009-local-gemini-root-suggestions.md) for disclosure and output
limitations. Generated action output still passes normal world validation.
Public history shows only that an intervention occurred.
