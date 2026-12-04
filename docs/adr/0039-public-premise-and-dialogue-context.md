# ADR 0039: Public premise and conversational continuity

## Status

Accepted for implementation. This ADR does not authorize deployment.

## Context

Spectators need the initial plot to understand the episode. Generated premises
are derived from private restart text and cannot safely be published without
review. Dialogue can lose its immediate conversational context when older,
goal-relevant memories outrank recent speech in a bounded model request.

## Decision

- Keep the generated setup and restart text private. Let a root or
  administrator explicitly review and publish a separate public synopsis of
  the initial plot for the current episode. Validate and moderate it, reject
  known credentials and exact private content, and warn the operator that the
  synopsis is public. Human review remains necessary; automated checks cannot
  establish semantic privacy.
- Store the approved synopsis durably by episode and show it on the live and
  replay pages. Existing generated episodes remain unpublished until reviewed;
  the authored default scenario uses its existing public setting. No model
  calls or state mutation occur during rendering or replay.
- Prefer recent heard speech when selecting bounded agent memories so an agent
  can respond to the current exchange, while keeping only its own memories and
  respecting the existing budget and world validation. Dialogue remains
  model-generated and subjective; replay records actions without model calls.

## Consequences

An unreviewed generated episode has no published synopsis. A reviewer must
avoid disclosing private story details even when they are paraphrased; matching
and moderation cannot prove that a synopsis is safe. Old saved snapshots and
episodes remain readable. The selection change improves available context but
cannot guarantee natural dialogue.
