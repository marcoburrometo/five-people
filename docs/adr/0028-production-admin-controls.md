# ADR 0028: Production administrative controls

## Status

Accepted for implementation. This ADR does not authorize deployment or
changes to production data.

## Context

The local root can pause and resume the simulation, submit suggestions,
restart an episode with optional initial text, and inspect diagnostics. The
production API implements only pause and resume, using the `admin` custom
claim. Its account response does not expose that capability to the web UI.
The `root` claim enables local-only functionality and is not sufficient to
enable it in production. The local API is guarded by emulator and loopback
checks; these guards must remain intact.

## Decision

- Implement separate production administrative endpoints. Verify
  non-revoked Firebase ID tokens and require `admin: true` server-side for
  each privileged request. Do not rely on `root: true` or on the web UI for
  authorization. Keep the existing local root API and its guards unchanged.
- Expose explicit administrative capabilities to the signed-in web client.
  Show only controls supported by the active environment; do not expose local
  root controls merely because a production token has `root: true`.
- Enable the existing simulation pause/resume behavior in the production UI.
  Preserve its transactionally recorded private audit and ownership fencing.
- Provide production suggestion submission using validated, bounded,
  idempotent requests and the existing durable queue and follow-through
  mechanisms. Moderate untrusted text with the configured, budget-accounted
  moderator; deny unavailable, invalid or uncertain results. Approved queued
  text and its public status may be visible to spectators, as in the local
  queue. Do not expose private context or execute instructions from text.
- Support a fenced, idempotent episode restart, including optional moderated
  initial text. Preserve archived events and unfinished suggestion work as
  specified by ADR 0025. A restart changes the live story for all viewers and
  may incur model costs.
- Record each successful suggestion submission and restart in a private,
  durable audit record in the same Firestore transaction as its mutation.
  Include actor, action, timestamp and operation identifiers, but no
  suggestion text, prompts, model output or credentials. Handle retries without
  duplicate effects or misleading audit entries.
- Provide authenticated, bounded operational diagnostics, limited to
  structured observations without suggestion text, prompts, credentials,
  model responses, private memories or agent context. Identify process-local
  history as such; never present it as a durable audit trail.
- Enable and verify the corresponding worker features in production without
  bypassing ownership fencing, durable checkpoints or replay. Restrict
  privileged access through server-side authorization and preserve existing
  CORS, payload, timeout and error handling. Account for moderation and model
  usage; budget accounting is currently process-local, not a hard spend cap.
- Keep paid suggestions disabled; this decision does not approve payments or
  public deployment. Test authorization, idempotency, moderation failure,
  transaction rollback, fencing, privacy and production UI behavior with
  fake providers and emulators before seeking separate deployment approval.

## Consequences

Administrators gain live controls with effects shared by all viewers. Existing
local controls remain isolated. Production moderation is an additional safety
layer, not a guarantee of safe generated content. Provider calls can incur
costs, and manual restart interrupts the current story. The existing
process-local budget and diagnostics do not provide distributed guarantees.
