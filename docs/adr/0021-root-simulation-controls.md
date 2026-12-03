# ADR 0021: Local root simulation controls

## Status

Accepted for local emulator testing.

## Decision

A verified local root can pause and resume the worker without resetting the
story or discarding queued suggestions. The public can read whether the
simulation is running. The initial state is running, and the control state
persists in Firestore across API restarts and UTC episode changes.

The pause transaction fences the current worker lease. Live worker lease
acquisition, renewal, event commits, director completion, and checkpoints
check the control state transactionally, so a response from work started before
a pause cannot commit after pause, even if the worker has resumed in the
meantime. In-flight model requests may still finish and incur cost; their
results are discarded. The worker does not start new decisions or director
jobs while paused. Viewers retain read access and queued suggestions wait for
resume. A separate explicit episode restart continues to have its existing
semantics, even while paused.

## Consequences

Pause stops simulation work, not the API or elapsed wall clock. UTC episode
rollover still applies; a long pause may therefore resume in a new daily
episode. The statistics bar now reports elapsed episode wall-clock time,
including pauses, rather than active simulation time or process uptime.
The controls are local-only and require the existing verified root claim.
Older worker versions that do not honor this control cannot safely run
alongside the new worker.
