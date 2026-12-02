# ADR 0007: Spectator character details

## Status

Accepted

## Context

Spectators may inspect fictional characters' traits, needs, thoughts and
backgrounds, but agent contexts must remain isolated and secrets, private
observations and provider instructions must not be published.

## Decision

Store a bounded, explicitly authored narrative profile with each agent's
private state. Project only that profile to spectators, never the surrounding
private state. Thoughts are fictional character descriptions, not model
reasoning. The selected agent receives its own profile in its private context;
other agents' profiles are omitted from its perception even though spectators
can inspect them. Legacy state without a profile remains readable.

Expose profiles through the public snapshot and a keyboard- and touch-accessible
cast list, with pointer interaction on the rendered characters. Rendering is
read-only and makes no provider calls.

## Consequences

Profiles are authored initial character state and remain stable across
replay; they do not imply that private memories or goals are public. Current
conditions and gradual personality scores are separate replayable state; see
[ADR 0012](0012-character-dynamics.md).
