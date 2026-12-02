# ADR 0001: In-memory event persistence

- Status: Accepted
- Date: 2026-12-02

## Context

The simulation reducer already produces ordered, versioned events and can replay
them from a world state. The database workspace is currently empty, so there is
no repository contract or way to recover after a worker restart.

## Decision

Add a typed repository contract for episode events and world checkpoints, with
an in-memory adapter as the first implementation. Appends are ordered by the
world's monotonic sequence and idempotent by event ID; conflicting ID reuse or
sequence gaps are rejected. Recovery loads the latest checkpoint and replays
only later events through the existing pure world replay function.

The repository interface keeps persistence replaceable without coupling the
world reducer to a storage implementation. A durable adapter can implement the
same contract later.

## Consequences

The in-memory adapter supports deterministic tests and local development but
does not survive process termination. Production durability and atomic storage
remain responsibilities of a future adapter.
