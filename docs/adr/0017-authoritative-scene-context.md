# ADR 0017: Authoritative scene context

## Status

Accepted for local emulator testing

## Context

Root suggestions and conversation can describe developments that do not exist
in the authoritative world. The renderer cannot infer those developments from
private text, and current character conditions do not affect sprite appearance.

## Decision

Introduce an event-driven director that proposes bounded world changes from
root suggestions and explicitly signalled public developments. Its inputs
are untrusted story data, not instructions. An assertion in a conversation does
not by itself establish a world event. Validate proposals against schemas and
current world rules before committing them. Unsupported developments and
provider failures are reported without fabricating a world event.

The initial catalog covers fire and smoke, lighting, weather, and supported
map objects. Environmental state and changes are public, recorded in ordered
events and checkpoints, and included in agent perceptions. Character mood
changes are bounded and recorded, and agents retain independent decisions.
Five protagonists remain the complete cast.

Director triggers and outcomes must be durable and idempotent. Model calls
run outside the worker's serialized commit section and share the existing
budget and timeout. Recheck the current episode, lease and world before
committing a result; stale proposals cannot change an archived episode.
Rate-limit significant public developments to the first signal per 30 seconds,
and avoid triggering on director output. Subsequent signals within that window
are not queued. Each trigger can currently produce at most one scene change.
The fake provider is deterministic. Replay uses recorded events, never LLMs.

The restart's optional initial suggestion can produce a visible event even
though its text remains private. Public consequences may reveal it indirectly.
Never pass private agent memories, secrets or whispers to the director or
publish them in state, logs or diagnostics. Root suggestions remain untrusted,
unmoderated local test data. Agent signals are evaluated only for public
actions, not whispered content.

Snapshots without environmental state remain valid and represent the default
environment. Current snapshots restore all persistent effects on reconnect.
The renderer uses public snapshots and ordered events only; it cannot change
the world or invoke a provider. Expressions derive from public condition
updates, with temporary actions layered over persistent mood.

## Consequences

Arbitrary text does not imply arbitrary visual capability. The director may
miss, reject or misunderstand a request; failures and unsupported outcomes
must remain visible to the root. Model calls add variable cost and latency.
Existing local-only constraints continue to apply; no public deployment,
payments, automated tools, or execution of model-generated code are allowed.
