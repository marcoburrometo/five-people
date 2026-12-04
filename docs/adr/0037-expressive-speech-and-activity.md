# ADR 0037: Expressive speech and visible activity

## Status

Accepted.

## Context

Speech has no per-line delivery cue. Mood is not a reliable substitute: a
character can be upset while speaking calmly, or shout without being angry.
The office experiment is scripted and has no movement, so its results cannot
establish live-model conversational quality or explain live stillness.

## Decision

Allow an optional, bounded delivery on public speech: `shouting` or `crying`.
Omitting it means no specified delivery, not a mood-based inference. Validate
it as part of the action, record it in the existing event, and present it as
text next to the line in subtitles, speech panels, and history. Old actions and
events remain valid; replay uses the recorded cue without a model call.

Measure recorded action mix, per-character decision intervals, movement
distances and visible interactions separately from dialogue repetition. These
are descriptive signals, not ratings of intent, naturalness, or live-model
quality. Review representative multi-turn transcripts manually for continuity,
repetition, naturalness and distinctive voices, without exposing private data.
The scripted office run is a regression fixture, not a live evaluation.

Make normal movement easier to see by lengthening each tile animation while
bounding the total duration of a path. Reduced-motion and instant replay still
apply final positions immediately. Do not invent actions, change scheduling,
or move characters without an authoritative action.

## Consequences

Existing version-1 events and snapshots remain readable. Delivery cannot
execute code or expose private state, and its absence preserves the old
presentation. Measurements derived from action events do not capture provider
latency, unsuccessful decisions, actual screen visibility or animation backlog;
those require a separate live observation. No deployment or paid model calls
are implied.
