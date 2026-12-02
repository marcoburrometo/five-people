# ADR 0003: Phaser presentation renderer

- Status: Accepted
- Date: 2026-12-02

## Context

The world engine owns canonical state and records ordered events. Public
snapshots omit private agent data, and public events hide whisper content. The
web app needs a pixel-art room renderer that can present both live events and
recorded event logs without involving a model provider.

## Decision

Build the browser renderer in `@five-people/game-engine` with Phaser. It accepts
validated public snapshots and contiguous public events only; it does not
import simulation or AI-provider code and cannot mutate server-authoritative
state. Replay applies the same public event sequence used by live rendering.

Generate the initial tile, furniture, and character textures from original
pixel primitives at runtime rather than adding third-party art assets. Render
movement as a presentation-only grid path that avoids visible furniture and
other characters. The event's destination remains canonical; if no visual path
is available, reconcile directly to that destination. Render only public
SPEAK actions as temporary panels anchored to the speaking character and
speaker-labelled subtitles below the canvas. Hover/tap recaps expose only
public character details; cast buttons also provide keyboard access.

Use nearest-neighbor pixel rendering and a resize-aware camera that fits the
room in the available viewport. Use Phaser's Canvas 2D renderer for this
small scene so embedded browsers and previews do not depend on WebGL support.
Use the timer-driven game loop so an initially backgrounded browser can render
its first frame even when requestAnimationFrame is suspended.

## Consequences

The renderer can replay an episode without model calls or access to private
agent context. Generated art keeps the initial implementation self-contained
and avoids licensing ambiguity. Client-side pathing is visual only; validation,
collisions, and final positions remain responsibilities of the world engine.
Authored map collision metadata and production art can be added later without
changing this rendering boundary.
