# ADR 0004: Local live room and episode worker

## Status

Accepted

## Context

The renderer consumes public snapshots and ordered events, while the existing
Firestore adapter provides fenced commits and replayable checkpoints. A local
end-to-end room needs an authoritative worker and a reconnectable transport.
Only the office scenario is currently authored.

## Decision

Run a NestJS API and a single logical simulation worker against the Firestore
emulator. Episodes use UTC calendar-day boundaries and a deterministic
selection from the authored scenario catalogue (currently office only). The
worker acquires and renews the existing episode lease, restores a checkpoint and
replays subsequent events, and commits before publication. It uses an injected
clock and deterministic fake provider locally. Checkpoints and private events
remain server-only.

Expose a public current snapshot and an ordered cursor-based WebSocket stream.
Clients reconnect from their last applied sequence and recover gaps from the
durable public event log; an episode change requires a fresh snapshot. The
gateway reads committed events, so the stream does not depend on process-local
notifications. The browser mounts the existing Phaser renderer and cannot
submit simulation commands.

The local entry point requires a loopback Firestore emulator and never falls
back to production credentials. Vite serves the browser locally. The emulator
is a development adapter, not production deployment configuration.

## Consequences

Two viewers observe the same ordered public stream and worker restarts can
recover without replaying model calls. The office remains the only scenario
until additional authored templates exist. This local setup is not a
production-ready distributed scheduler or WebSocket scaling strategy.
