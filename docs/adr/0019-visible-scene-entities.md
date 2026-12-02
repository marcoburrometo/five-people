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
passive human figures and common props. The director chooses a supported type
only when the suggestion warrants it; otherwise it reports unsupported. Its
output is schema-validated and the worker validates and commits changes under
the existing lease and fencing rules. Do not copy suggestion text, model code,
names or private data into the new public representation.

Animals and visitors are passive scene entities represented by typed map
objects, not additional autonomous agents. They have no private state,
independent decisions or dialogue, and cannot be used as inanimate objects.
The five protagonists remain the only agents. Entities occupy a map tile and
cannot be placed on another object, an agent or an active fire. They persist
in public snapshots and events, render as original pixel art and can be
removed through a later validated scene change. Replay never calls a model.

The fake director recognizes a small explicit vocabulary for additions and
removals. Gemini remains subject to budget, timeout and grounding checks.
Only one change per trigger is supported. Existing `other` objects retain their
meaning: historic suggestions or dialogue are insufficient to safely infer
their identity, so old generic objects are not silently reclassified.

## Consequences

The catalog is intentionally finite. Unsupported kinds, autonomous supporting
characters, animal behavior and arbitrary generated art are not implemented.
An accepted entity is a public consequence of a suggestion and may indirectly
reveal a private initial restart suggestion.
