# Architecture

## Monorepo
- apps/web: Next.js, Phaser client, public room, audience UI
- apps/api: NestJS, authentication, snapshots, local suggestion queue, WebSocket gateway
- apps/simulation: durable worker and episode scheduler
- packages/contracts: Zod schemas, events, DTOs
- packages/world-engine: pure state reducer, actions, clock, rules
- packages/agent-engine: agent decision scheduler, memory and director
- packages/ai-provider: structured output abstraction and fake provider
- packages/scenarios: map metadata, cast templates, valid objects
- packages/database: Firestore repositories and transactional adapters
- packages/game-engine: Phaser renderer for validated public snapshots and ordered public events; generated pixel-art textures, presentation-only pathing, dialogue subtitles, and a resize-aware camera
- packages/ui: shared UI
- assets: original/licensed tilesets and sprites
- infrastructure: deployment definitions

## Flow
Worker acquires a renewable single-writer lease with fencing per episode. It loads a checkpoint, schedules decisions, validates proposed actions, commits event and state atomically, then publishes ordered public events. API serves a snapshot plus cursor and live updates; clients deduplicate and recover gaps. Private state and public projection are separate. Browser interpolates server-authorized movement, never decides outcomes.

The Phaser scene consumes only the public snapshot and contiguous public event
stream. It generates original pixel-art tiles, furniture and character sprites
at runtime; visual grid paths avoid visible objects and characters but never
change authoritative positions. `RoomScene.playReplay` renders recorded public
events through the same path as live updates without loading the simulation or
AI provider.

The local live-room API runs a fenced worker and a cursor-based WebSocket
gateway against a dedicated Firestore emulator. UTC-day episodes currently
select the sole authored office scenario. The gateway reads committed public
events; reconnecting clients resume by sequence or reload a snapshot after an
episode change. See [ADR 0004](adr/0004-local-live-room.md).

Authenticated account and credit commands verify Firebase ID tokens in the API.
Credit balances, reservations, operation idempotency, and the append-only
ledger are updated together in Firestore transactions; direct client access is
denied by the default security rules. The isolated local live-room setup uses
both Auth and Firestore emulators. See
[ADR 0006](adr/0006-authentication-and-credit-ledger.md).

The local root submits unmoderated suggestions to a durable FIFO queue. A
local-only anonymous projection exposes pending text, while the fenced worker
commits suggestions at least 30 seconds apart. The queue is separate from the
credit ledger and has no payment integration. See
[ADR 0016](adr/0016-public-local-suggestion-queue.md).

## Deployment
Local development uses in-memory adapters and Firebase emulator. Production candidates: Firebase Auth/Firestore, Cloud Run API and a continuously allocated worker with explicit restart/lease recovery, Firebase Hosting or Next.js-compatible hosting. Benchmark WebSocket fan-out; use shared pub/sub when scaling gateway replicas. Secrets via managed secret storage. No reliance on request-scoped background execution.

## Reliability
UTC authoritative episode boundaries; retry with deadlines, budget limits and fallback actions. Metrics for token cost, tick latency, event lag, errors, audience count and moderation. Version contracts and checkpoint schema.
