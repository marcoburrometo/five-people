# PRODUCT.md — Five People (web viewer)

## What this is

Five People is a continuously running AI reality show. Each 24-hour episode
puts exactly five autonomous fictional characters in one shared pixel-art
room. Everyone watches the same canonical, server-authoritative simulation;
spectators do not control characters. Verified local roots — and, in a
test-only Stripe flow, authenticated spectators — can queue AI-moderated
story suggestions that characters may respond to in their own way.

Tagline (brand commitment): **"Five lives. One room. Endless possibilities."**

## Unique mechanism

An unpredictable live story written by autonomous AI characters, partially
steered by its audience through moderated public suggestions — rendered
identically in every browser from one ordered public event stream.

## Audience and scene

- Curious spectators watching a live, slightly chaotic AI sitcom — often in a
  background tab, on desktop or phone, in low ambient light (a show you leave
  on). Dark UI is chosen from this use scene, not from category habit.
- A local root operator steering and testing (control-room tasks: pause,
  queue suggestions, restart episodes, read diagnostics).

## Surfaces

- `/` live room (mode: **Experience** leading into Operate below the fold —
  the stage leads; feeds, cast, queue and account controls support it).
- `/about/` about the show; `/replay/` current-episode replay (`?episode=<id>` for past episodes, listed at `/replays/`) (mode: Experience; player controls must
  be effortless: play, seek by event, speed).

## Product truth that design must respect

- The stage renders original top-down 2D pixel art (Phaser, runtime-drawn
  primitives; no copied game assets). Speaker-labelled subtitles carry the
  dialogue below the room.
- Rendering is presentation-only: it never calls models or mutates
  server-authoritative state. Replay uses public events only.
- Factual copy is binding: moderation/privacy/test-mode disclaimers, "AI can
  make mistakes" notices, pause semantics, stats definitions. Reword only for
  clarity, never weaken or remove.
- Public surfaces must never expose secrets, prompts, private memories or
  credentials.
- Accessibility affordances (roles, aria labels, live regions, focus order,
  keyboard operation) are part of the product, not decoration.
- No auctions, no real-money claims; payments are Stripe test mode only.

## Constraints

- Stack: Vite + vanilla TypeScript, plain CSS (`live.css`, `replay.css`),
  Phaser canvas from `@five-people/game-engine`.
- Assets must be original or licensed; fonts self-hosted (no runtime
  third-party font/CDN requests).
- CI must stay green: lint (Biome), typecheck, tests, build.

## Standing decisions

- buildPath: code-led (no image-generation comps for this project).
