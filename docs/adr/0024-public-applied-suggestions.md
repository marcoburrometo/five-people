# ADR 0024: Public applied suggestion text

## Status

Accepted for local emulator testing

The original root moderation exception is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Context

The local queue already displays pending suggestion text publicly, but the
event history hides the text once an entry is applied. Viewers need to see
what was suggested and distinguish it from character and scene events.

## Decision

For newly committed queued interventions, include only their validated text in
the public event, atomically with the private event and queue cursor. Both
root and approved spectator test suggestions use the same queue. Render the
text as untrusted text, not markup; do not expose submitter IDs, idempotency
keys, private memories or prompts.

Do not backfill older events: their text was not published in the event stream
and may have been submitted before the queue became public. Existing events
without text remain valid. Initial episode restart suggestions remain private.
Snapshots and recorded replay retain their existing semantics; the replay can
display the new public event text without calling a model.

## Consequences

This supersedes ADR 0016's restriction on applied queued text for new events
only. This remains a local-only feature; unmoderated root text must not be used
in a public deployment. The interface must warn that queued text remains
visible after application.
