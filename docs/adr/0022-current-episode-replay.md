# ADR 0022: Current episode replay

## Status

Accepted for the local room

## Context

The live snapshot represents the present, not the beginning of the story.
Replaying the public event log on top of it would give an incorrect scene.

## Decision

Expose the current episode's sequence-zero checkpoint as a public projection,
alongside the current public snapshot's sequence as a fixed replay boundary.
When no event has been committed and the checkpoint has not yet been created,
the existing deterministic initial world is used. A missing initial checkpoint
for an episode with events is an error, not a reconstruction from current
state. The checkpoint's private state never leaves the server.

The directly linkable replay page reads the existing public event stream from
sequence zero through that boundary, validating continuity and stopping the
socket after catch-up. It reconstructs seeks from the initial public snapshot
and recorded events using the same renderer as the live room. Playback is
independent of the worker and never requests agent memories or invokes a model.
If the episode changes before loading completes, the viewer must reload.

## Consequences

Each replay is a fixed view of the current episode at opening time, not an
archive of older episodes or a live feed. Long histories require downloading
and reconstructing all preceding events when seeking. Playback uses event
order and presentation durations rather than the original wall-clock gaps.
