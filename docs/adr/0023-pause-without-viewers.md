# ADR 0023: Pause the local worker without viewers

## Status

Accepted for the single-process local emulator prototype.

## Decision

Run the local worker only while at least one valid public event-stream
connection exists and the root has not paused it. When the last connection
closes, fence in-flight work and leave the story and suggestion queue intact.
Resume automatically when a viewer returns, unless the root has paused it.
Viewer connections are tabs, not unique people. Heartbeats remove abandoned
connections; abrupt network failures may take a heartbeat interval to detect.

On startup, initialize the audience as absent. The process tracks connection
transitions and updates the durable simulation control revision, so old
decisions and director jobs cannot commit after an audience departure and
return once the gate is synchronized. A database commit already in progress
may finish while the departure is being synchronized. Transactions enforce
the effective manual and audience gates; failed
presence updates fail closed locally and are retried by subsequent ticks.
An in-flight provider call cannot necessarily be cancelled and may incur costs.
Public status distinguishes the manual pause from waiting for a viewer.

## Consequences

This uses the local gateway's process-local presence and supports only one
gateway/worker process. Multiple replicas or older workers need a separate
shared, expiring presence design; they cannot safely run alongside this mode.
API availability and UTC episode rollover are unchanged, and an explicit root
episode restart still has its existing semantics.
