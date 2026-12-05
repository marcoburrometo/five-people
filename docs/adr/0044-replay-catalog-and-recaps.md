# ADR 0044: Replay catalog and episode recaps

## Status

Accepted

## Context

[ADR 0022](0022-current-episode-replay.md) limits replay to the current
episode. Earlier episodes keep their sequence-zero checkpoint and ordered
public events in Firestore, so they can be replayed with the same renderer.
Viewers also need a quick way to decide what to watch.

## Decision

- `GET /api/replays` lists recent episodes (current and finished) with their
  public episode details and committed event count. Episodes without events are
  omitted unless current. Episodes created before episode metadata was stored
  are described from their initial checkpoint. Restart episodes now store their
  public episode details alongside the episode record.
- `GET /api/replays/:episodeId` returns the same public replay projection as
  `/api/replay` for any listed episode, with the stored latest sequence as the
  fixed boundary. `GET /api/replays/:episodeId/events?after=` serves bounded
  pages of public events over HTTP because the live socket is current-episode
  only. The page is opened with `/replay/?episode=<id>`; `/replays/` is the
  catalog.
- `GET /api/replays/:episodeId/premise` returns the stored published initial
  plot for any episode (null when none was published or it stays private), so
  archived replays show it as the live replay does.
- `GET /api/replays/:episodeId/recap` returns an AI-written summary and up to
  five highlights for a finished episode. The recap is generated lazily on first
  request from a bounded digest of validated public events only (sampled
  dialogue, public suggestions, counts), validated against a strict schema,
  checked for credentials and budgeted like other model calls. It is stored once
  at `episodes/{id}/publicMetadata/recap` (first writer wins) and served from
  storage afterwards. Failures are not stored and are retried after a cooldown.
  The current episode has no recap. The fake provider produces a deterministic
  template recap.

Replay playback never calls a model; only the one-time recap generation does,
and its output is untrusted until validated. Private state, prompts and
credentials are never part of the digest.

## Consequences

Past episodes are reachable and replayable without schema changes to events.
The catalog is limited to a bounded recent window and ordered by last update.
Recaps are summaries of sampled dialogue rather than complete transcripts, and
the first viewer of a finished episode waits for generation.
