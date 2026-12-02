# ADR 0020: Local room statistics

## Status

Accepted for local emulator testing.

## Decision

Show a fixed public statistics bar with the elapsed time since the local API
and its simulation worker started, active event-stream WebSocket connections,
and distinct authenticated users who have submitted a root suggestion.
Connections count tabs rather than unique people, and the uptime and connection
count reset on API restart. The contributor count spans local history, including
accepted queued suggestions later discarded on restart and initial restart
suggestions, but excludes restarts without text.

Derive contributors from the existing private, durable queue and restart
operations, deduplicating user IDs server-side. Only the aggregate is public.
This also includes operations recorded before this feature. A no-store endpoint
returns validated aggregates; an unavailable database produces an error rather
than a fabricated count. The client polls it and shows unavailable values on
failure. WebSocket heartbeats remove abandoned connections.

## Consequences

The contributor scan is appropriate only for the local prototype, not an
unbounded production audience. The process-local viewer count is not shared
across API replicas, is not a unique-person count, and is not an analytics or
billing metric. A production presence and contributor system requires a
separate privacy, scalability and retention design.
