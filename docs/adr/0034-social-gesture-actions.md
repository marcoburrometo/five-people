# ADR 0034: Recorded character interactions

## Status

Accepted.

## Context

Social suggestions can lead to dialogue, but the action contract has no way to
record a physical interaction between two characters. Speech alone cannot make
an interaction visible or authoritative, and renderer-only effects would
disappear from replay.

## Decision

Add a typed `INTERACT` character action naming another autonomous character.
The catalog covers waving, nodding, pointing, handshakes, high-fives,
fist-bumps, shoulder pats, hugs, kisses, pushes, slaps, punches and kicks.
The world engine validates that the target exists, is not the acting character,
and is within the interaction's range: one tile for contact interactions and
five tiles for non-contact gestures. A suggestion remains an untrusted cue:
the actor may choose an interaction only when it is plausible in context, or
may instead speak, respond another way, or decline.

Commit the chosen gesture in the existing ordered `action.applied` event. The
event is the authoritative interaction record; it does not change either
character's canonical position. Public projection and replay retain the typed
action.

The Phaser renderer presents the event with a brief character animation and an
interaction cue. The animation changes presentation only, returns sprites to
their canonical positions, and respects reduced-motion preferences. Pushes,
slaps, punches and kicks are non-graphic and do not cause damage, injury or
health changes. Replaying the event uses the same rendering path. Interaction
actions can satisfy a social suggestion only when the relevance assessor
confirms the requested actors and interaction.

## Consequences

Old snapshots and events remain valid; no persistent world-state fields or
assets are added. The catalog is intentionally finite; it does not add arbitrary generated
animations, explicit sexual gestures, weapons or a combat/health system.
Generated dialogue, not audience text, determines whether either character
chooses the action. The model and relevance assessor remain fallible.
