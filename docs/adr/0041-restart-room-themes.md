# ADR 0041: Story-coherent restart rooms

## Status

Accepted for implementation. This ADR does not authorize deployment.

## Context

Restarts generate characters and a story, but always use the same office
furniture and floor. This makes a new episode look like the old room and can
contradict the generated story.

## Decision

- The setup generator selects a room theme from a bounded supported catalog
  that fits the requested story. A specific story takes priority over changing
  the theme. Each explicit restart selects a different furniture arrangement
  from the previous initial layout when the theme repeats.
- Construct a validated, accessible layout server-side from authored object
  templates and a deterministic episode seed. Persist its map identity,
  furniture and character positions in the initial checkpoint. The renderer
  selects an original pixel-art palette from that identity; neither rendering
  nor replay generates world state or calls a model.
- Preserve existing episodes, daily authored initialization and restart
  idempotency. If setup generation fails, retain the existing explicit warning
  and authored office story, but still rearrange its room.

## Consequences

The supported catalog bounds visual variety; it cannot represent every possible
setting. Theme choice and story coherence remain model-dependent. A theme can
repeat when the story calls for it, but its arrangement changes on restart.
