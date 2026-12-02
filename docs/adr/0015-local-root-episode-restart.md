# ADR 0015: Local root episode restart

## Status

Accepted for local emulator testing

The pending-queue discard decision is superseded by
[ADR 0025](0025-suggestion-follow-through.md).

## Context

Root users need to restart the current story, optionally with an initial
suggestion. Resetting an event stream in place would break replay, fencing and
connected clients.

## Decision

A verified local root can create a new Office episode for the remainder of the
current UTC day. Preserve the previous episode's records and give the new
episode a unique ID. Use an idempotent request tied to the episode the root
saw; reject a request for an episode that is no longer current.

Persist the new initial state, optional private suggestion event, operation
record and current-episode pointer atomically. Discard pending suggestions from
the previous story, while retaining their records and identifying discarded
retries. Fence the old episode's lease in
the same transaction. Live worker lease and commit transactions check that the
episode is still current, so an in-flight decision cannot alter the archived
story after the switch. On midnight, the normal daily episode becomes current.
The WebSocket closes old streams and viewers reload the current snapshot.

The optional text is treated as an untrusted root suggestion, using the existing
private intervention and replay semantics; it is not an executable world
command. The feature remains restricted to the local emulator environment.

## Consequences

Existing episodes remain in emulator storage but are not exposed through a new
archive browser. Emulator data remains ephemeral. Concurrent resets and retries
are fenced and idempotent. Running older, unguarded worker versions alongside
the new version is unsupported.
