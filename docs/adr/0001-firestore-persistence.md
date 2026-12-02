# ADR 0001: Firestore persistence boundary

## Status

Accepted

## Context

The world engine is a pure, replayable reducer. Persistence must atomically
advance authoritative state with its event while keeping private agent data out
of public reads. Multiple workers may contend for one episode, including after
a lease expires.

## Decision

Keep Firebase SDK imports inside the database and web packages. The database
package owns an Admin SDK adapter; the world engine continues to depend only on
the repository contract.

Store the authoritative sequence and state under an episode document, ordered
events and checkpoints in episode subcollections, private agent records in a
server-only subcollection, and sanitized snapshots in a public subcollection.
Commit an event, its resulting state, public snapshot, private state updates,
and sequence metadata in one Firestore transaction. A stable event ID makes
retries idempotent; sequence checks reject gaps and competing writes.

Store a monotonically increasing fencing token with each worker lease. Lease
acquisition increments the token after expiry, and authoritative commits must
present the current unexpired token. Firestore Security Rules allow public reads
only for sanitized snapshots and events, and deny client writes and private
state access. Admin SDK access uses Application Default Credentials outside
emulators; no service-account key is stored in the repository.

## Consequences

- Local and CI integration tests use the Firestore and Auth emulators with a
  demo project ID; no production project or credentials are required.
- Firestore transactions are limited to the changed agent-private records so
  commits remain bounded by Firestore transaction limits.
- Web Firebase configuration is supplied through environment variables and is
  not embedded in source files.
- Production provisioning and deployment remain explicit operator actions.
