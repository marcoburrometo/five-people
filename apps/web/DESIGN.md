# DESIGN.md — Five People web viewer

Visual world for the live room and replay surfaces. Replaces the previous
blue-grey utility look. The stage is the show; the interface is the studio
around it.

## World: night broadcast

The viewer is watching a live feed on the best monitor in a dark control
room. Warm near-black surfaces, cream text, one hot "on air" accent reserved
for liveness, and pixel-art mood colors shared between the canvas and the
page. Dark is chosen from the use scene (a show left on in low light), not
category habit.

## Palette (CSS custom properties in `src/live.css`)

| Token                                                                                     | Value                     | Role                                     |
| ----------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------- |
| `--ink-0`                                                                                 | `#121008` warm near-black | page background                          |
| `--ink-1`                                                                                 | `#1a1710`                 | raised panel                             |
| `--ink-2`                                                                                 | `#231f15`                 | card / input wells use `#0e0c07`         |
| `--line`                                                                                  | `#3b3526`                 | hairline borders (1px only)              |
| `--cream`                                                                                 | `#f3ead6`                 | primary text                             |
| `--cream-dim`                                                                             | `#b9ae94`                 | secondary text (≥4.5:1 on ink)           |
| `--live`                                                                                  | `#ff5a36`                 | ON AIR: live dot, badge, new-event flash |
| `--ok`                                                                                    | `#95d9a2`                 | healthy/success status                   |
| `--warn`                                                                                  | `#eec27b`                 | connecting/attention + focus ring        |
| `--info`                                                                                  | `#9ad2e0`                 | scene/system events                      |
| mood: calm `#d8e6e1`, positive `#b7efb2`, tense `#ffb2a1`, low `#b9d1ff`, alert `#ffe49a` | shared page ↔ Phaser      |

Red `--live` is spent only on liveness; it never styles generic emphasis.

## Typography

- Display: **Space Grotesk** (self-hosted via `@fontsource/space-grotesk`),
  600/700 — brand, headings, buttons, LIVE badge. Tracking -0.01 to -0.03em.
- Body: system UI stack, 1rem/1.55, measure ≤ 75ch.
- Data: **IBM Plex Mono** (self-hosted via `@fontsource/ibm-plex-mono`) —
  strictly for data: timestamps, sequence numbers, stats values, episode ids,
  queue positions. Never as a "technical" costume for prose.
- No kickers/eyebrows above headings; headings carry their own weight.

## Shape, depth, space

- Radius: 2px on controls and chips, 0 on stage and panels (monitor edges).
- Stage chrome signature: 1px `--line` frame with corner ticks (viewfinder
  marks) on the stage only; nothing else earns ticks.
- Depth: flat panels separated by background steps and 1px lines; one soft
  ambient shadow (offset + blur) under the stage. No glass, no glow halos.
- Spacing scale: 0.25 / 0.5 / 0.75 / 1 / 1.5 / 2.5 / 4rem; more air above
  headings than below.

## Motion grammar

One authored moment: **new feed events** enter with a 240ms translateY+fade,
exponential ease-out, and a brief `--live` left-edge flash that decays.
Supporting motion: the live dot's 2s soft pulse; 120ms ease-out on
hover/focus of controls. Everything respects `prefers-reduced-motion`
(pulse and entrances become static).

## Components

- **LIVE badge**: dot + word in display face, uppercase, letterspaced;
  states: live (`--live`), connecting (`--warn`), error/offline (`--cream-dim`
  on `--ink-2` with `--live` text for error).
- **Buttons**: primary = filled `--cream` with ink text; secondary = 1px
  outline on transparent; destructive-ish (episode restart) = outline in
  `--live`. 2px radius, display face, min-height 2.75rem.
- **Chips** (scene conditions, cast mood): 1px line, 2px radius, mono only
  when the content is data.
- **Feed rows**: hairline separators, mono meta line (time · seq · category
  color), body text in cream.
- **Browser surfaces are themed**: selection (`--live` on cream), caret
  (`--warn`), focus ring (2px `--warn`, offset 2px), custom scrollbars on
  internal feeds (thin, `--line` thumb), tabular numerals on all stats.

## Voice

Copy keeps the product's own factual language (moderation, test-mode,
privacy). Headings are show language: "On air", "Episode feed", "The story so
far", "Meet the cast", "Control room". Factual disclaimers stay verbatim in
meaning; only presentation improves.

## Phaser scene (presentation-only)

Floor/walls move to the warm ink family so the canvas sits inside the page
world. The enlarged scene uses fractional camera fitting rather than rounding
down its zoom. Names sit below each sprite and mood labels above it. Dialogue
never covers the characters: a persistent, wrapping caption below the canvas
uses "Name: dialogue". A cream hover/tap tooltip shows the character's public
traits, history, current mood and public "Current thought"
with its recorded event reference; Escape or leaving the character/tooltip
dismisses it. Cast buttons retain keyboard access to full character details.
Mood colors stay the shared tokens above. No semantic or replay-affecting
changes.
