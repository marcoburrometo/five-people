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

Compound scene plans are validated against the current world and recorded in a
single `world.context_changed` event with an optional ordered `changes` list.
The existing primary `change` remains for historical compatibility. All
consumers apply the whole list. Suggestion plans may combine multiple scene
and action events; each event and its plan progress or final outcome share a
Firestore transaction.

Useful object interactions record their environment and condition results in
`action.applied`. The browser never derives fire suppression or power repairs
from dialogue or object kinds. Required effects bypass spontaneous-novelty
sampling; speech-origin director proposals can only add optional props.
See [ADR 0032](adr/0032-grounded-agent-decisions.md).

Character-to-character gestures are typed `INTERACT` actions in the same
ordered `action.applied` stream. They are validated by target and range,
recorded in private memories as authoritative events, and animated by the
public renderer without changing canonical positions. Conflict gestures are
non-graphic and presentation-only. See
[ADR 0034](adr/0034-social-gesture-actions.md).

Office initialization persists sparse, seeded personal-history threads in
owner-only private state. Decision contexts activate them intermittently with a
deterministic event-window key; the provider receives only its own active
influence, never another character's thread. They guide choices without
changing state outside the normal action pipeline, and are absent from public
profiles and rendering. Existing checkpointed episodes are unchanged.
See [ADR 0031](adr/0031-episodic-backstory-influences.md).

The dedicated current-episode replay projects the initial checkpoint to public
state and reads the existing public event stream up to a fixed cursor. Seeking
reconstructs the scene from that checkpoint; it never exposes private state or
calls a model. See [ADR 0022](adr/0022-current-episode-replay.md).
The replay catalog extends this to finished episodes and adds a once-generated,
stored AI recap built from public events only. See
[ADR 0044](adr/0044-replay-catalog-and-recaps.md).

A local live-room API runs a fenced worker and a cursor-based WebSocket
gateway against a dedicated Firestore emulator. UTC-day episodes select one
of six scenarios using a day-keyed uniform sampler. A separate fenced
initialization lease coordinates generation before viewer gating; the episode
metadata, fallback indicator, initial checkpoint and public snapshot commit
atomically. Requests report preparation until the checkpoint exists. The gateway reads committed public
events; reconnecting clients resume by sequence or reload a snapshot after an
episode change. A gateway shares paginated event reads across its connected
clients, including clients catching up from different cursors; this does not
provide multi-replica presence or remove the need for production load testing.
See [ADR 0004](adr/0004-local-live-room.md).

Daily initialization and administrative restarts generate a private story
and cast through the injected setup provider. A selected scenario constrains
the prompt, while the optional suggestion remains untrusted. Invalid or
unavailable generation uses the same scenario's authored fallback and records
that fact for administrators. Structural validation cannot guarantee semantic
coherence. Restarts without an explicit scenario retain the existing automatic
room-theme behavior. Recovery and replay use the stored checkpoint without
calling the provider. See [ADR 0043](adr/0043-scenario-catalogue.md) and
[ADR 0041](adr/0041-restart-room-themes.md).
Root and admin users can inspect the initial suggestion and setup through a
separately authenticated endpoint. Public projections omit the generated
private setup. See [ADR 0036](adr/0036-generated-office-restarts.md).

Scenario objects apply bounded rules in the world reducer. Their resulting
public scenario state is recorded on `action.applied` and replayed rather than
recomputed by clients. Required objects cannot be removed by scene changes.
Roommates' shared-space turn supports a queue, voluntary handoff and takeover
after five recorded events so a stalled owner cannot block it indefinitely.

A root can pause or resume the worker via a persisted local control. Lease
revisions fence decisions already in flight; reads and the queue remain
available. UTC episode boundaries continue while paused. See
[ADR 0021](adr/0021-root-simulation-controls.md).

An active event-stream viewer is also required for the local worker. Presence
transitions invalidate lease revisions, independently of the persisted root
preference; startup fails closed and failed synchronization is retried.
Presence is process-local and is not suitable for multiple replicas. See
[ADR 0023](adr/0023-pause-without-viewers.md).

Authenticated account and credit commands verify Firebase ID tokens in the API.
Credit balances, reservations, operation idempotency, and the append-only
ledger are updated together in Firestore transactions; direct client access is
denied by the default security rules. The isolated local live-room setup uses
both Auth and Firestore emulators. See
[ADR 0006](adr/0006-authentication-and-credit-ledger.md).

Locally, the root submits AI-moderated suggestions to a durable FIFO queue. A
local-only anonymous projection exposes pending text, while the fenced worker
commits suggestions at least 30 seconds apart. The queue is separate from the
credit ledger. Newly applied queued text is included in public history, while
older events and initial restart text remain private. See
[ADR 0016](adr/0016-public-local-suggestion-queue.md) and
[ADR 0024](adr/0024-public-applied-suggestions.md).

An opt-in local spectator API moderates non-root free text with Gemini before
creating one Stripe test Checkout. Firestore binds immutable approved text,
owner, quote, request UUID and Checkout session. Signed raw-body webhooks
validate payment and atomically insert into the same queue with a durable
receipt, without granting root privileges. Session/event deduplication and
the worker's existing fenced cursor prevent replayed effects. Redirects grant
nothing, free credits are untouched, and live mode is rejected. See
[ADR 0022](adr/0022-stripe-test-suggestions.md) and
[local setup](STRIPE_TEST_SUGGESTIONS.md).

A local event-driven director proposes bounded environment changes from root
suggestions and selected public developments. The worker validates changes,
records them with public conditions and checkpoints, and supplies the resulting
environment to agents and the renderer. Durable trigger cursors and fenced
commits allow recovery without reapplying a completed change. Model calls use
the shared budget, and replay never calls a model. See
[ADR 0017](adr/0017-authoritative-scene-context.md).

Suggestion follow-through jobs live outside episodes, survive worker restarts
and UTC rollovers, and link validated consequences to recorded events
atomically. Explicit administrative episode restarts discard unfinished work
from the previous story and release unused credit reservations through the
existing settlement mechanism.
The worker validates and preflights bounded plans against authoritative world
rules, then executes their steps with durable transactional progress. It reports
completion only after the required events; unsupported, impossible and retry
states are distinct. Model interpretation and semantic checks are fallible.
Replay consumes recorded events without model calls. See
[ADR 0035](adr/0035-guaranteed-suggestion-follow-through.md) and
[ADR 0025](adr/0025-suggestion-follow-through.md) for historical behavior.
See [ADR 0038](adr/0038-restart-isolation-and-public-cast.md) for restart
isolation and generated public profiles.

The local statistics API reports worker process uptime, active WebSocket
connections, and a count of distinct local suggestion contributors derived
from private operations without exposing identities. The viewer shows elapsed
wall-clock time since the current episode started instead of worker uptime.
These are local prototype
statistics, not multi-replica audience analytics. See
[ADR 0020](adr/0020-local-room-stats.md).

The same validated scene events can add finite, recognizable props and passive
animal or visitor figures. They are persisted as typed scene objects, while
the five protagonists remain the only autonomous agents. See
[ADR 0019](adr/0019-visible-scene-entities.md).

Public character reflections are generated on the worker from bounded committed
public context, validated and recorded with character dynamics; the browser
renders the recorded interpretation and replay does not call a model. See
[ADR 0018](adr/0018-contextual-public-reflections.md).

## Deployment
Local development uses in-memory adapters and Firebase emulator. Production candidates: Firebase Auth/Firestore, Cloud Run API and a continuously allocated worker with explicit restart/lease recovery, Firebase Hosting or Next.js-compatible hosting. Benchmark WebSocket fan-out; use shared pub/sub when scaling gateway replicas. Secrets via managed secret storage. No reliance on request-scoped background execution.

## Reliability
UTC authoritative episode boundaries; retry with deadlines, budget limits and fallback actions. Metrics for token cost, tick latency, event lag, errors, audience count and moderation. Version contracts and checkpoint schema.
