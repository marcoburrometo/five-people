# ADR 0019: Visible scene entities from suggestions

## Status

Accepted for local emulator testing; extends
[ADR 0017](0017-authoritative-scene-context.md).

## Context

The director can add a generic `other` object, but that projection cannot
distinguish a puppy, visitor or other suggested prop. The renderer must not
guess identity from dialogue or execute generated code.

## Decision

Extend the existing bounded map-object catalog with recognizable animals,
passive human figures and common props. The catalog also includes birds,
rabbits, cows, children, workers, bicycles, cacti, plant variants, pots, shelves,
cabinets and rugs. The catalog also covers seating, appliances, electronics,
exercise equipment, instruments, workspace objects and outdoor decor. The
director chooses a supported type only when the
suggestion warrants it; otherwise it reports unsupported. Its output is
schema-validated and the worker validates and commits changes under the
existing lease and fencing rules. Do not copy suggestion text, model code,
names or private data into the new public representation.

Animals and visitors are passive scene entities represented by typed map
objects, not additional autonomous agents. They have no private state,
independent decisions or dialogue, and cannot be used as inanimate objects.
The five protagonists remain the only agents. Entities occupy a map tile and
cannot be placed on another object, an agent or an active fire. They persist
in public snapshots and events, render as original pixel art and can be
removed through a later validated scene change. Replay never calls a model.
Characters may use supported inanimate objects within range. Chairs, armchairs,
sofas, couches, stools, benches, swings and ottomans accept SIT actions.
Beds, sofas and couches accept SLEEP. Living entities never accept object use.

The fake director recognizes a small explicit vocabulary for additions and
removals. Gemini remains subject to budget, timeout and grounding checks.
Root triggers support up to five atomic changes (see ADR 0030). Existing `other` objects retain their
meaning: historic suggestions or dialogue are insufficient to safely infer
their identity, so old generic objects are not silently reclassified.

## Consequences

The catalog is intentionally finite. Autonomous supporting characters, animal
behavior and arbitrary generated art are not implemented.
An accepted entity is a public consequence of a suggestion and may indirectly
reveal a private initial restart suggestion.

## Expanded animals and generic fallback

The animal catalog includes additional recognizable passive species. When an
animal species has no dedicated kind, the planner may represent its presence
with the generic `animal` kind. This is an intentionally approximate visual
fallback: the public snapshot and history say only "animal", not the requested
species, and do not copy arbitrary suggestion text into the world. The
fallback does not support animal behavior or imply that a species-specific
action occurred. Species-specific removal cannot safely identify a generic
animal and must not remove one merely on that basis. The deterministic fake
provider recognizes an explicit vocabulary; it does not guess whether an
arbitrary unknown word is an animal. Existing `other` objects retain their
original meaning. All animal kinds remain passive, occupy a tile, cannot be
used as objects and replay solely from recorded events.

## Episode limit and controlled spontaneity

An episode may accumulate at most 24 intervention-created extra objects.
Scenario objects, including its original furniture and props, do not consume
this budget. Removing an extra object releases its slot. The limit protects
map legibility and snapshot/event size; the current office has enough free tiles
for validation and bounded random placement.

AI decisions become slightly less predictable by varying permitted dialogue,
actions and response timing. A separate, rare cooldown prevents repeated
unprompted additions from a character action. The director may translate an
explicit `sceneSignal` into one optional supported catalog addition,
but it never adds arbitrary generated types or names. Fake providers remain
deterministic; replay does not call a provider and never invents a new scene
change. Gemini remains subject to budget, timeout, grounding and validation.

## Compound suggestions and input limit

Suggestions are limited to 120 characters. A compound suggestion may request
up to five grounded physical consequences; the worker validates the whole plan
and commits all consequences in one event rather than choosing the first match
or committing a partial prefix. If the same
suggestion names a character reaction, the physical changes commit first and
the original text becomes a separate awaited social follow-through for that
character. Unsupported consequences are reported instead of silently invented.
Physical progress is recorded durably and visible while social work is pending.
More than five physical consequences are unsupported, never silently truncated.
Only new submissions have the 120-character limit; historical data keeps its
original 500-character limit.
