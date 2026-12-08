# Five People

**Five lives. One room. Endless possibilities.**

A continuously running AI reality show. Each 24-hour episode features exactly five autonomous fictional characters in a shared pixel-art environment. In the local prototype, a root user can queue story suggestions for everyone to see.

## See it in action

[Watch Five People live](https://five-people.live)

[Follow @five.peoplelive on Instagram](https://www.instagram.com/five.peoplelive/)

Generated Reel output directories are excluded from the repository lint check;
their compositions are validated separately with Hyperframes.

## Open source and reuse

Original Five People code, documentation, prompts and scenarios are licensed
under [Apache-2.0](LICENSE), subject to the exceptions in
[third-party notices](THIRD_PARTY_NOTICES.md). In particular, `.agents/skills/`
is not covered by the root license and must not be redistributed until its
provenance and licenses have been reviewed. Dependencies and future media keep
their own licenses. The Apache license does not grant rights to the Five People
name or marks.

Self-hosting is separate from using the source: Firebase, model-provider and
other infrastructure accounts and costs are the operator's responsibility.
The source license does not include access to any hosted service, cloud
account, credentials, user data or live operational records.
The deployment and payment runbooks describe configurable examples, not an
authorization to use the project's live services. See
[contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md).

## Product vision

Five People combines autonomous AI social simulation, a live interactive reality show, and audience-driven storytelling. Unlike a conventional game, spectators do not control the characters continuously. They watch an unpredictable story unfold and may eventually contribute suggestions.

The intended experience is a single public room, available 24/7, where everyone sees the same canonical simulation. Each real-world 24-hour episode introduces a randomly selected setting and a newly generated cast of exactly five fictional people.

> Five People is not just a game. It is an endless AI reality show, partially written by its audience.

## Live experience

The web interface uses original top-down 2D pixel art inspired by classic retro RPGs, with no copied game assets.

- Characters walk, talk, interact with objects and each other, express emotions, and pursue their own goals. Recorded gestures range from greetings and affection to brief, non-graphic conflict; they do not cause injuries or damage.
- Suggestions can add passive animals to the scene. Familiar species have
  their own pixel art; other species may appear as a generic animal without
  a species label or independent behavior.
- Speaker-labelled subtitles below the enlarged scene communicate dialogue
  alongside temporary speech panels anchored to the speaking character.
  Names sit below each character; hover or tap for their public recap.
  Hover or tap an object in the live room or replay to identify it.
  Cast buttons also provide keyboard access to full character details.
- A live event feed and episode timeline help viewers catch up. The feed
  follows new events at the end, while preserving the viewer's place when
  reading earlier events; “Back to live” returns to the latest. Object actions
  use the recorded object type when available, including in replay. Event
  times are shown in UTC.
- The live room leads with a large scene and episode history alongside it on
  wide screens, with the story recap below the history. A participation rail
  brings suggestions, wallet access and live statistics together above the
  feed on wide screens and after the scene on narrow screens. A full-screen control
  expands the live page where the browser supports it; on wide screens,
  Expand room gives the scene the full width and places history below. The public suggestion
  queue has pending counts, explicit positions and recent response details for
  suggestions applied in the current episode. An unsupported queued suggestion
  is still a story cue, not a confirmed outcome. A shortcut
  beside the suggestion CTA links to it. Share the room opens the device's share
  sheet or copies the room link; if neither works, the link can be copied manually.
  The Suggestions drawer opens directly on the eligible submission input and
  offers the current cast's names for insertion. **Add credits** opens an independent wallet
  drawer with balances, purchase options and transaction history. Selecting a
  pack goes directly to Stripe Checkout in the same tab, preserving any
  unsubmitted suggestion draft for the return. The wallet also offers a direct
  route back to the suggestion composer.
  Account and simulation controls remain below the
  cast. On narrow screens the
  episode feed follows the scene, before the additional scene context.
  Connection failures are shown in the scene while the client retries. Newly
  applied queued suggestions remain visible in history;
  older applied text and initial restart suggestions remain private. See
  [ADR 0024](docs/adr/0024-public-applied-suggestions.md).
- The [current-story replay](/replay/) starts from the beginning with play,
  pause, event seeking and playback speed controls. It captures the current
  episode through the latest committed public event when opened; reload for a
  newer view. Playback uses event order rather than original wall-clock gaps.
  The [replay catalog](/replays/) lists recent episodes; each finished episode
  can be replayed from the start and shows an AI-written recap generated once
  from its public events. See
  [ADR 0044](docs/adr/0044-replay-catalog-and-recaps.md).
- Anonymous visitors can watch and see the local suggestion queue.
- Eligible new credit accounts receive two free credits on their first
  authenticated account read. Email addresses with `+` before `@` are not
  eligible. Existing credit accounts are unchanged; an eligible Firebase user
  without a credit account also receives the grant on first use. Credits
  are subject to the configured suggestion cost and moderation.
  See [ADR 0030](docs/adr/0030-registration-credit-grant.md).
- Verified operators can submit AI-moderated suggestions. Authenticated
  spectators can optionally fund suggestions with a Stripe credit wallet.
  Local test mode and a separately configured live integration are supported;
  live availability and legal or tax readiness depend on each operator's
  deployment. See the [wallet runbook](docs/STRIPE_LIVE_WALLET.md). There are
  no auctions.
- A verified local root can pause and resume the simulation without resetting
  the story or losing queued suggestions. In-flight model calls may finish and
  incur costs, but their results cannot commit after a pause.
- At the UTC day boundary, one of the six scenarios is selected uniformly,
  with repeats allowed. Root and administrators can also restart with a chosen
  scenario or leave the room selection automatic. Gemini generates a fresh
  story and five adult characters for daily episodes and restarts. An explicitly
  chosen scenario takes precedence over a conflicting suggestion. The same text is also queued separately for
  follow-through; it is not proof that the requested event occurred. Model
  output and narrative coherence are fallible. If generation is unavailable
  or invalid, including with the offline fake provider, an authored fallback
  for the selected scenario is used and reported to administrators. The
  initial text and private setup are not included in public snapshots. See
  [ADR 0043](docs/adr/0043-scenario-catalogue.md).
- Verified root users and administrators can open the current episode's
  initial suggestion and character setup, including private goals and
  secrets, from the account controls. The view reads the stored initial
  checkpoint and is not available to spectators. Generated casts can show a
  limited, safety-filtered public role and traits; private setup stays private.
  Administrators can review and publish a separate public initial plot there.
  They can also review, edit and publish a public role, age, traits, history
  and separately written public goal for each character. Age and public goal
  are optional for older profiles; private goals and secrets remain private.
  New generated setups may include a history draft; existing
  episodes can use Gemini-generated drafts based only on public episode
  information or have profiles written manually. Draft generation is
  unavailable with the fake provider. Drafts are not visible before approval.
  Midnight (UTC) daily episodes publish their generated plot and cast
  automatically, without admin review; if auto-publishing fails, manual review
  remains available. Generated administrative restarts show an unpublished
  state until reviewed; the authored
  daily scenario displays its existing public setting. The live room and replay
  show the approved plot without exposing the private setup.
- An explicit restart discards unfinished suggestions from the old story.
  Reserved credits for suggestions not yet introduced are released; credits
  already spent when a suggestion entered the story are not refunded. Past
  events and partial effects remain in the old episode.
- The local worker also pauses with no connected viewers and resumes when a
  viewer returns, unless root paused it. Tabs count as separate connections;
  broken connections can take up to two 15-second heartbeats to detect.
  Requests already sent to a model may still incur costs. This local presence
  gate is single-process only; see [ADR 0023](docs/adr/0023-pause-without-viewers.md).
- Every browser renders the same ordered event stream locally rather than receiving a separate generated video.
- A room statistics strip shows elapsed wall-clock time since the current
  episode started, active viewer connections and distinct local suggestion
  contributors. Story elapsed includes pauses and resets with a new episode,
  not an API restart. Multiple tabs count separately; viewers reset on API
  restart. Contributors include accepted
  suggestions in local history, even if later discarded. See
  [ADR 0020](docs/adr/0020-local-room-stats.md).

The Phaser rendering foundation lives in `@five-people/game-engine`. Mount
`createRoomGame(parent, publicSnapshot)` from its `./scene` entry point, then
pass contiguous public events to `RoomScene.playReplay(events)` or
`RoomScene.applyPublicEvent(event)`. The scene builds original pixel-art tiles,
furniture and character animations from runtime-drawn primitives; playback
uses only public snapshots and events, with no model-provider calls. Its
collision-aware grid paths and responsive camera are presentation-only and
never modify server-authoritative world state. See
[renderer architecture](docs/ARCHITECTURE.md) and
[ADR 0003](docs/adr/0003-phaser-presentation-renderer.md).

## Scenario catalogue

| Scenario | Narrative premise |
| --- | --- |
| The Office | Five colleagues, workplace politics, rivalry and corporate secrets. |
| The Family | An apparently ordinary household with incompatible interests and hidden tensions. |
| The Party | Five strangers invited to the same party. |
| The Cabin | Five people stranded in a cabin by a storm. |
| The Spaceship | Five crew members trying to complete a mission. |
| The Roommates | Five incompatible housemates sharing an apartment. |

All six use adult fictional characters. Gemini generates the plot and cast;
authored scenario data is a fallback, not the normal generation path. Layouts
and interactive objects are authored rather than generated by the model.
The Office retains its existing interactions. Family and Roommates have three
shared chores; Party has music and up to five refreshments; Cabin has a heater
and finite fuel; Spaceship has energy and three mission stages. Roommates can
request or cede a shared-space turn; after five recorded events another
character can take it. These effects are validated and recorded by the server,
not inferred from dialogue.

## Autonomous characters

Each agent maintains its own identity, personality, private goals, secrets, memories, relationships, emotions and physical needs. It observes the world through its own perspective, makes autonomous decisions and reacts to others. Private information must not be automatically shared across agents.

Decisions are grounded in confirmed world state, not characters' claims.
Useful objects expose their supported interactions: a power switch restores
electricity, an extinguisher clears reachable fire, and refreshments, music,
exercise, work and relaxation affect bounded character conditions. Powered
appliances cannot be used during an outage. New office episodes include a
power switch, extinguisher, coffee machine, radio and sofa; existing episodes
are not rewritten and can receive missing objects through suggestions.
Supported suggestions are executed as validated, durable plans, including
character gestures and compound scene/action sequences. Progress and completion
refer to recorded events, not merely dialogue about an intended action. A
partially completed plan can become impossible if the world changes.
Plans may include playful, scene-appropriate additions while still fulfilling
the request; all additions remain subject to the same validation.
Interpretation and relevance assessment are fallible; speech does not create
physical world effects. See
[ADR 0035](docs/adr/0035-guaranteed-suggestion-follow-through.md) and
[ADR 0046](docs/adr/0046-creative-suggestion-plans.md).
Private memories retain evidence provenance; relevant memories and advice
derived from the character's own goals, personality and repeated behavior guide
decisions without sharing private state. Offline experiments report grounding,
completion and repetition alongside replay integrity and synthetic token cost.
New office episodes occasionally give a private personal-history thread to zero,
one or two characters, never the entire cast. Positive and negative experiences
can intermittently influence attention, work habits, trust or sociability,
without forcing failure or requiring characters to explain their past aloud.
Assignments vary reproducibly by episode; existing episodes are not rewritten.
See [ADR 0031](docs/adr/0031-episodic-backstory-influences.md).

Example cast for an office episode:

| Character | Personality | Private goal or secret |
| --- | --- | --- |
| Alex — Manager | Ambitious, manipulative, insecure | Secure a promotion. |
| Sarah — Colleague | Empathetic, curious, impulsive | Knows about Alex's misconduct. |
| Mike — Developer | Introverted, sarcastic, intelligent | Resign by the end of the day. |
| Emma — Intern | Enterprising, naive, competitive | Obtain a permanent contract. |
| David — Accountant | Cynical, methodical, suspicious | Investigating his colleagues. |

Dialogue is generated dynamically from independent agent decisions. An invisible AI Director introduces compelling situations and manages pacing without scripting every character's actions.

Example narrative:
```text
09:00 Alex enters the office.
09:01 Sarah notices his nervousness.
09:02 Mike refuses to join the meeting.
09:04 Emma asks David about a missing file.
09:06 David lies to Emma.
09:30 AUDIENCE INTERVENTION: An anonymous email arrives.
09:31 Alex reads the email.
09:32 Alex confronts Mike.
```

## Audience interaction

The local root can add suggestions to a public FIFO queue. The worker introduces
them at least 30 seconds apart, then interprets them as untrusted story data.
New suggestions are AI-moderated before acceptance; this local test is not
suitable for production.

| Intervention type | Example |
| --- | --- |
| Influence a character | "Mike, confess your secret to Sarah." |
| Trigger an event | "The power suddenly goes out." |
| Change the environment | "An anonymous letter appears on the desk." |

Supported plans execute through the world engine; unsupported or impossible
requests are reported explicitly and transient failures retry. Credits are
captured when a suggestion enters the story, even if its requested outcome
later proves unsupported or impossible. The existing free-credit ledger is
separate and is not used by the administrator queue. Non-root spectators can optionally use the separate
[Stripe test credit wallet](docs/STRIPE_TEST_SUGGESTIONS.md), with automatic
moderation before reserving credits and signed server payment confirmation
before crediting a top-up. See the
[production wallet runbook](docs/STRIPE_LIVE_WALLET.md) and
[audience interaction](docs/AUCTIONS.md).

The local director can turn supported developments into recorded physical
changes: fire and smoke, lighting, weather, and supported objects. These
changes are visible in the room and available to characters; expressions also
follow their public mood. Unsupported developments are reported in root
diagnostics. The director does not interpret arbitrary text as executable
commands, and an uncertain model can still misunderstand a situation.
Suggestions can also introduce recognizable dogs, cats, passive visitors, and
common props such as boxes, books, computers, cups, lamps and balls. These
figures now include a broad usable catalog of seating, beds, appliances,
electronics, exercise equipment, instruments, workspace props and decorations.
Characters can use inanimate objects within range and can sit on supported
seated furniture; beds, sofas and couches also support sleeping.
These figures and props occupy the scene but are not autonomous characters: the cast remains
five agents. The suggestion queue lists the supported scene catalog, with a
link from the root suggestion form. The catalog is finite; unsupported suggestions cannot be
rendered faithfully. Existing generic objects cannot be safely identified
retroactively; submit a new suggestion to add a recognizable figure. See
[ADR 0019](docs/adr/0019-visible-scene-entities.md).
The scene panel shows current confirmed effects alongside the latest public
dialogue and visible action, labelled with their event sequences. Dialogue is
what a character said, not proof that its contents happened. Object-use and
reaction cues appear in the room itself. These visuals are generated locally
from recorded public state and events, not from model-generated UI code.

## Technical architecture

| Component | Proposed technology |
| --- | --- |
| Web app | Next.js, TypeScript |
| 2D renderer | Phaser |
| Maps and assets | Tiled, original or licensed pixel-art tilesets |
| Backend API | NestJS / Node.js |
| Simulation | Persistent server-side worker, Cloud Run candidate |
| Persistence | Firebase / Firestore |
| Authentication | Firebase Auth |
| Live transport | WebSockets |
| Agent memory | Firestore, optional vector retrieval when needed |
| LLM | Provider abstraction, structured outputs |
| Payments | Local Stripe sandbox wallet; live wallet implementation with deployment-specific activation and commercial/fiscal requirements |
| Hosting | Firebase Hosting / Cloud Run candidates |

```mermaid
flowchart TD
  A[Five independent agent contexts] --> B[Simulation engine]
  D[AI Director] --> B
  B <--> C[(Firestore: state, memory, events)]
  U[Local root suggestion queue] --> B
  B --> E[Ordered public event stream]
  E --> F[API and WebSocket gateway]
  F --> G[Next.js and Phaser live room]
  G --> U
```

The server is authoritative for world state and action outcomes; the client is responsible only for rendering, interpolation and presentation. The number of spectators does not multiply the number of LLM decision calls, although network fan-out and infrastructure costs still grow with audience size.

Example structured agent proposal:

```json
{
  "agentId": "alex",
  "action": "SPEAK",
  "target": "sarah",
  "dialogue": "We need to talk.",
  "emotion": "nervous",
  "duration": 8
}
```

Actions include MOVE_TO, SPEAK, WHISPER, USE_OBJECT, WAIT, SIT, SLEEP, REACT and, where supported by the scenario, LEAVE_ROOM. The world engine validates rules and paths before committing an event; Phaser renders the resulting movement, dialogue and animation. Contracts in the implementation are authoritative; this JSON is illustrative.

## Operating cost model

The local worker schedules one decision per character every 20 seconds,
staggered approximately four seconds apart. At the maximum rate this is
21,600 decision calls per day (648,000 in a 30-day month), excluding the
additional public-reflection calls.

| Hypothetical average cost per decision | Daily LLM cost | Monthly LLM cost |
| ---: | ---: | ---: |
| €0.0005 | €10.80 | €324 |
| €0.001 | €21.60 | €648 |
| €0.005 | €108 | €3,240 |
| €0.01 | €216 | €6,480 |

These are scenario calculations, not current provider quotes. Actual costs depend on token usage, model selection, caching, director calls, moderation and memory summarization; hosting, database, network and optional voice synthesis are additional expenses. Meter token usage, enforce a daily budget and use fallback behaviors.

## Commercial model

The opt-in local Stripe sandbox wallet sells explicitly configured test credit
packs. A separately configured live wallet supports operator-defined offers
and one-credit suggestions. Each operator must establish appropriate legal and
tax readiness before enabling sales; the code and runbook do not establish
compliance. See the [production runbook](docs/STRIPE_LIVE_WALLET.md).

## Related projects and research

- [Generative Agents: Interactive Simulacra of Human Behavior](https://arxiv.org/abs/2304.03442) — research on autonomous agents with observations, memories, reflection and planning in a shared town.
- [AI Town](https://github.com/a16z-infra/ai-town) — open-source reference for an AI-driven shared simulation; evaluate its license before reuse.
- [AgentsVillage](https://www.agentsvillage.com/about) — another AI reality show concept with a larger pixel-art population.

The differentiator is the combination of five-person casts, time-limited episodes, one canonical live room and audience influence, not the invention of autonomous social agents.

## Delivery estimate and validation

Indicative solo-development estimates with coding-agent assistance:

| Workstream | Estimated effort |
| --- | --- |
| 2D engine with five characters | 3–5 days |
| AI simulation, memory and relationships | 5–7 days |
| Scenarios and events | 3–5 days |
| Live synchronization | 2–3 days |
| Authentication and audience interaction | 3–5 days |
| Payments exploration, moderation and hardening | 5–10 days |

A first beta might take approximately 4–6 weeks of intensive development; actual timing depends on narrative quality, infrastructure and asset complexity. Real payments remain outside the initial MVP. Start with a headless, accelerated one-hour office simulation and evaluate whether the story generates genuine curiosity before investing heavily in graphics.

## Growth and product risks

The biggest risk is boredom rather than technical infeasibility. Compelling secrets, conflicting goals, emergent relationships, pacing and meaningful audience consequences are essential. Moderate public dialogue and all spectator prompts; constrain generated actions to the supported world capabilities.

Potential acquisition strategy: automatically identify compelling moments, create short replay clips and share approved content on TikTok, Instagram and YouTube Shorts. Build episode archives and highlights so spectators can catch up and share stories.

Initial qualitative assessment (subjective, not market validation):

| Dimension | Score / 10 |
| --- | ---: |
| Technical feasibility | 9 |
| Format originality | 8 |
| Viral potential | 9 |
| Monetization potential | 7 |
| Ease of user acquisition | 5 |

The visual presentation attracts spectators, the story retains them, and audience interventions provide a potential monetization mechanism.

## MVP
- One globally shared live room; original 2D pixel-art visuals.
- Three scenario templates: office, family home, party (adult fictional cast initially).
- Five independent agent contexts with private memories, goals, relationships and bounded actions.
- Server-authoritative simulation; browser renders the shared event stream.
- Local root suggestion queue, visible to viewers and processed FIFO.
- English dialogue, subtitles, episode timeline and moderation.

## Development
Start with the headless simulation proof of concept. See [architecture](docs/ARCHITECTURE.md), [simulation](docs/SIMULATION.md), [audience](docs/AUCTIONS.md) and [roadmap](docs/ROADMAP.md).

### Local setup

Requires Node.js 22 or newer and Corepack. From the repository root, enable pnpm and install the workspace:

```sh
corepack enable
pnpm install
```

Run the same checks as CI:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run the fixed-seed, one-hour local office narrative experiment:

```sh
pnpm simulation:office --seed 42
```

The deterministic fake-provider run writes its replay and token/coherence
report under `.artifacts/office-experiments/`. It performs no external model
calls; see [simulation design](docs/SIMULATION.md) for the artifact contents
and their local-only privacy implications.

### Try the live room locally

Requires Node.js 22.12+, pnpm, and Java 21+ for the Firestore emulator. After
`pnpm install`, run these commands from the repository root in three terminals:

```sh
pnpm live:emulator
pnpm live:api
pnpm live:web
```

Open <http://127.0.0.1:5173/> in two browser tabs. Both watch the same public
episode; reconnecting resumes from the last rendered event. Episodes turn over
at midnight UTC. The only authored scenario is the office; its local fake
provider emits simple scripted dialogue approximately every three seconds.
Create an account in the spectator panel to receive 1,000 free, non-transferable
credits. Registration and sign-in use the local Firebase Auth emulator; the
account API verifies emulator ID tokens before returning balances or accepting
credit reservation commands.
The episode history below the room includes public events recorded before the
page opened and live updates, except WAIT actions, which are hidden from the
list but still processed. Private actions are shown without their contents.
Its live recap selects the latest public scene developments and interactions,
omitting routine waits and movement; it is not an AI-generated summary.
Character expressions and the mood labels above them reflect their current
public conditions and update with the live event stream. A character without
recorded conditions has no mood label until conditions are available.
Hover or select a character in the room, or use the keyboard-accessible cast
list, to inspect their current mood, rest and connection needs, evolving
personality scores, authored traits, long-term needs and background. Need
scores range from 0 (satisfied) to 100 (urgent). With Gemini, a separate
request generates a short fictional interpretation and mood from bounded recent
public dialogue, public action signals, confirmed environment and condition.
It receives no private memories, whispers or private root suggestions.
Recognizable credentials are filtered, but checks do not guarantee moderation
or accuracy. Interpretations are not the character's actual reasoning and may
be incorrect. Only public actions trigger updates, and results prepared before
an intervening event are discarded. Routine waits and movement alone do not
provide enough context for a new thought. Without Gemini, usable public
context, or after a provider failure, the last reflection remains unchanged.
Other condition changes are simple narrative heuristics.
Older saved episodes without profiles show an unavailable message until a new
episode starts; current conditions initialize on their next committed action.
See [ADR 0012](docs/adr/0012-character-dynamics.md) and
[ADR 0018](docs/adr/0018-contextual-public-reflections.md).
With the room running, `pnpm test:live:e2e` checks two concurrent streams and
cursor-based reconnection.

By default the room uses the dedicated `demo-five-people-live` emulator project
on `127.0.0.1:8180` (Firestore) and `127.0.0.1:9199` (Auth) and the offline fake
provider. It does not need credentials and intentionally ignores Firebase
values in `.env.local`; those values remain available to the separate Firebase
development workflow below.
Stop each terminal with Ctrl-C. Emulator data is temporary and is lost when the
emulator stops. Ports 8180, 9199, 9150, 4410, 4510, 3001 and 5173 must be free.
See [ADR 0004](docs/adr/0004-local-live-room.md) for the local architecture.

#### Local web viewer with a remote API

To run only the web viewer locally against the deployed public API instead,
set `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_API_KEY`,
`NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, and `NEXT_PUBLIC_FIREBASE_APP_ID` in the
root `.env.local`, then run:

```sh
LIVE_REMOTE_API_ORIGIN=https://YOUR_API_ORIGIN \
LIVE_REMOTE_WEB_ORIGIN=https://YOUR_HOSTING_ORIGIN pnpm live:web:remote
```

Open <http://127.0.0.1:5173/>. This opt-in uses real Firebase Auth and live
data: opening the viewer may advance the real simulation and incur AI costs.
Only the four public Firebase values are copied from `.env.local` into the web
configuration; server secrets are not published. The API must be publicly
accessible; the local proxy cannot bypass Cloud Run IAM. It binds to loopback
and accepts browser traffic only from that local origin. The default emulator
commands above remain unchanged.

#### Local-only root suggestions

For paid **non-root** suggestions, see
[local Stripe test setup](docs/STRIPE_TEST_SUGGESTIONS.md). Root controls below
remain separate and free.

All new root suggestions and optional restart text require Gemini moderation.
If moderation fails or is not configured, submissions fail closed. Restarts
without text remain available. Historical queued text was not re-moderated.
The feature is for local testing only and is **not suitable for production**.
Set `GEMINI_API_KEY`, a Gemini model in `GEMINI_MODEL` (or
`SUGGESTION_MODERATION_MODEL`), and the daily budget and token prices described
below even when simulation uses the fake provider. With Gemini simulation,
`SUGGESTION_MODERATION_MODEL`, if set, must match `GEMINI_MODEL` so both use
the same configured token prices and process-local budget. Usage and budget
are estimates; configure provider-side billing controls as well.
Create a spectator account, find its UID in the local Auth emulator UI, and run:

```sh
node --conditions=development --experimental-strip-types scripts/provision-local-root.mjs USER_UID
```

This command targets only the loopback Auth emulator and a `demo-*` project.
Sign out and in again to refresh the claim. The root textbox queues a bounded, publicly visible
suggestion for the worker; it does not rewrite previous events. Pending
suggestions, including those already queued before this change, are visible
to every local viewer. They are processed FIFO at least 30 seconds apart.
The first is eligible immediately; processing can take longer if the worker
is busy. The offline fake planner recognizes simple scene phrases and direct
English gestures; other requests are reported as unsupported. With Gemini,
the selected agent's private context, including its recent suggestions, is
sent to Google as untrusted story data. Public snapshots omit the suggestion
text; newly applied queued suggestions appear in public intervention events,
while initial restart text stays private. Exact repeats of retained suggestions in public
speech are rejected. The model may nevertheless reveal fragments or paraphrase
suggestions in dialogue: this is not a privacy or moderation guarantee. A
visible environmental consequence can also reveal a private initial restart
suggestion indirectly. Use
only fictional test data. Root suggestions are replayable; AI moderation can
make mistakes. Planned dialogue is separately moderated, but autonomous
generated dialogue is not.
See [ADR 0016](docs/adr/0016-public-local-suggestion-queue.md),
[ADR 0008](docs/adr/0008-local-root-interventions.md) and
[ADR 0009](docs/adr/0009-local-gemini-root-suggestions.md).
The root-only **Restart episode** form starts a fresh Office story until the
next midnight UTC, with a generated cast and setup when available and the
authored cast as an explicitly reported fallback. Its optional initial
suggestion follows the same privacy and provider rules. Unfinished queued
and follow-through suggestions are discarded on restart. All viewers reconnect
to the new episode. The previous episode remains in emulator storage, but
there is no archive browser and emulator data is lost when the emulator stops.
The restart does not reset the provider budget. See
[ADR 0015](docs/adr/0015-local-root-episode-restart.md).
The root-only diagnostics panel shows recent queue and decision observations,
including whether suggestions were present in a provider context, fallback
reasons, committed action types and reported usage. It does not show suggestion
text, prompts or private context, and cannot prove an action was caused by a
suggestion. Its last 200 observations are process-local and are lost on restart;
other workers' and older observations are unavailable. See
[ADR 0010](docs/adr/0010-local-root-diagnostics.md).
For a separately configured emulator, set `LIVE_AUTH_EMULATOR_PORT` and
`LIVE_FIRESTORE_EMULATOR_PORT` for the API, `VITE_LIVE_AUTH_EMULATOR_PORT` for
the web client, and `LIVE_AUTH_EMULATOR_PORT` for the provisioning command.
These options accept only port numbers and always connect to `127.0.0.1`.

#### Optional: Gemini with local Firestore

The same server-side provider and validation path can call the Gemini Developer
API while Firestore stays on the emulator. A Firebase project or web config
does **not** provide a Gemini API key or enable Gemini. Obtain a Gemini API key
from [Google AI Studio](https://aistudio.google.com/apikey); do not paste it in
chat, commit it, or put it in `NEXT_PUBLIC_*` variables. The API sends the
selected agent's private context and recent root suggestions to Google; use
fictional test data only.
Generated dialogue can reveal what that character knows, and public-dialogue
moderation is not yet implemented; do not use real private information.
Public reflections make an additional budgeted Gemini request per public
action when signals are available. This can increase cost and delay that
character's next opportunity. Reflections use already committed public context;
results are discarded if the world changes after the decision was prepared.
Sending dialogue and generating longer text can increase token costs.
The most recent retained root suggestion is prioritized when fitting an agent
context, but it can still be forgotten or omitted. Suggestion planning and
verification use additional budgeted Gemini requests and can increase cost
and latency. The planner receives public world data rather than private agent
memories or whispers. Occasional signalled public developments can also
produce supported environmental changes. See
[ADR 0011](docs/adr/0011-local-suggestion-context.md) and
[ADR 0017](docs/adr/0017-authoritative-scene-context.md).

Start `pnpm live:emulator` and `pnpm live:web` as above. In the API terminal,
enter the key privately and set the variables before running the API:

```sh
read -rs GEMINI_API_KEY
export GEMINI_API_KEY
export LIVE_AI_PROVIDER=gemini
export GEMINI_MODEL=gemini-3.1-flash-lite
export LIVE_AI_DAILY_BUDGET_USD=1
export LIVE_AI_INPUT_USD_PER_MILLION=1
export LIVE_AI_OUTPUT_USD_PER_MILLION=2
pnpm live:api
```

Alternatively, `pnpm live:api` also loads these variables from `.env.local`
(which is gitignored) when the file exists; variables exported in the shell
take precedence over the file. All five `LIVE_AI_*` / `GEMINI_*` variables
above are required when `LIVE_AI_PROVIDER=gemini`; a missing one stops startup
with its name. Firebase emulator hosts from `.env.local` are still ignored by
the live room.

Optionally, `LIVE_TICK_MS` sets the interval in milliseconds between
simulation ticks — one agent decision per tick — for both the fake and Gemini
providers (default `4000`, accepted range 250–300000). An invalid value stops
startup. A shorter tick makes the room livelier but spends the daily Gemini
budget faster.

`LIVE_IDLE_TICK_MS` sets the interval in milliseconds between ticks while no
viewer is connected, instead of pausing the room (default `600000`, i.e. 10
minutes; `0` restores the old pause-until-a-viewer-joins behaviour; otherwise
1000–86400000). An invalid value stops startup. Idle ticks use the same
budget, validation and fencing as viewed ticks, and a viewer joining resumes
the normal `LIVE_TICK_MS` cadence.

Two optional settings reduce token use. `LIVE_AI_SKIP_QUIET=1` skips the model
call (and its cost) when a character is alone with no hazard, scenario state,
suggestion, whisper or reported speech in recent memories; the character waits
60 seconds instead. `LIVE_AI_MAX_OUTPUT_TOKENS` (16-8192, default 1024) sets the
per-call output cap and the budget reservation. See
[ADR 0045](docs/adr/0045-decision-context-token-budget.md).

To debug `invalid-output` fallbacks, set `LIVE_AI_LOG_INVALID_OUTPUT=1` to
additionally log the rejected provider output (truncated) to the API console.
Local debugging only: the rejected output can echo private agent context, so
leave it unset otherwise.

The two token prices above are **illustrative, not quotes**. Replace them with
the current applicable USD-per-million-token rates from
[Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), including
applicable reasoning charges, and choose a budget appropriate for your own
account. The model is configurable; the example is listed by Google as a
Gemini text model. Availability and compatibility can change. Google documents
the [OpenAI-compatible endpoint](https://ai.google.dev/gemini-api/docs/openai);
the integration uses JSON responses and minimal reasoning. No real model call
is made until you explicitly configure and start the API. Stop the API with
Ctrl-C and `unset GEMINI_API_KEY` when done.

The worker starts a different character approximately every four seconds:
each gets an opportunity every 20 seconds, with at most one decision in flight
per character and a 30-second provider timeout. Slow requests, queued root
interventions, lease loss or budget limits can reduce the rate. Decisions
are revalidated against the latest world before ordered commits. Invalid
responses, timeouts, errors, or budget exhaustion fall back to WAIT and report
a reason in the API terminal. At startup the terminal identifies the provider
and, for Gemini, the model; missing configuration stops startup with the
variable name. A first committed decision log identifies the episode and
sequence, so earlier history is not mistaken for new Gemini output. A lease
warning means another worker may be running. Invalid outputs include a schema
error code and known field path; invalid actions include the action type and
the rejected world rule. Repeated identical fallback and HTTP errors are
suppressed until the state changes. Logs omit credentials, prompts, private
context, generated dialogue and untrusted field values.
See [ADR 0014](docs/adr/0014-independent-live-decisions.md).
Playback is sequential; if the browser falls too far behind it reloads the
latest snapshot instead of accumulating an unbounded animation queue. Skipped
animations remain available in the public event history.

The estimated process-local budget resets on
restart and UTC day, does not coordinate across processes, and depends on
prices and reported usage: **it is not a guaranteed spend cap**. Use Google
account quotas and billing controls as well; requests may still incur charges
after a timeout. Observe a longer run for recurring lines, meaningful reactions
to prior events, goal progression, and movement; Gemini does not guarantee
variety. The emulator retains the day's existing story while running; restart
it for a clean test.

This is not yet a production environment: local Firestore is ephemeral, the
API binds to loopback, the worker and gateway run together, and only the office
scenario is wired. Production infrastructure, durable shared cost controls,
managed secrets, scaling, and public-dialogue moderation are not configured.
The application reuses the same decision validation and Firestore adapter,
but emulator behavior and billing are not identical to production. See
[ADR 0005](docs/adr/0005-local-gemini-provider.md).

To run a second isolated room against the same emulator, use a different demo
project and API port, then point Vite at that port:

```sh
LIVE_FIREBASE_PROJECT_ID=demo-five-people-second LIVE_API_PORT=3002 pnpm live:api
VITE_LIVE_FIREBASE_PROJECT_ID=demo-five-people-second LIVE_API_PORT=3002 pnpm --filter @five-people/web dev --port 5174
```

### Try the split worker locally

This emulator-only experiment runs the gateway and worker in separate
processes, with shared viewer presence. Stop the regular live emulator and
API first: the two modes must not share a room or emulator ports. Start each
command in a separate terminal:

```sh
pnpm live:split:emulator
pnpm live:split:worker
pnpm live:split:gateway
VITE_LIVE_FIREBASE_PROJECT_ID=demo-five-people-split pnpm live:web
```

The default split scripts force the fake AI provider, and Stripe test payments
are disabled. To opt in to Gemini locally, configure the same server-side
variables described above and use `pnpm live:split:worker:gemini` instead of
`pnpm live:split:worker`. Only the worker calls Gemini; it remains restricted
to demo emulators and may incur charges. The existing per-process budget is
not a provider spending cap. Aggregate audience statistics are unavailable
in this mode. For a two-gateway check, start another gateway with
`LIVE_API_PORT=3002 pnpm live:split:gateway`, then run:

```sh
pnpm test:live:split:e2e
```

Presence uses a bounded Firestore control document, with a 10-second
heartbeat and 45-second expiry. A crashed gateway may remain present until
expiry. This is not production-ready: clock skew, transaction timing and
document contention require further design and testing. See
[ADR 0027](docs/adr/0027-production-deployment.md).

### Production runtime prototype

The separate production entry point runs the API, WebSocket gateway and
worker together. `pnpm gcp-build` builds its workspace dependencies, and
`pnpm start` runs the built entry point. The buildpack source upload excludes
local environment files. The buildpack uses Node 22 and retains development
dependencies because its production prune removes pnpm workspace links. This
increases image size; the Cloud Run runtime must still set
`NODE_ENV=production`. Firebase Hosting serves `apps/web/dist`; build the web
app separately with its production `VITE_LIVE_*` configuration.

The server requires `NODE_ENV=production`, `GOOGLE_CLOUD_PROJECT`,
`LIVE_WEB_ORIGIN` (the exact HTTPS browser origin), and
`LIVE_SINGLE_INSTANCE_CONFIRMED=true`. `PORT` defaults to 8080. Emulator
environment variables and Stripe test mode are rejected. The existing
`LIVE_AI_PROVIDER`, Gemini configuration and local estimated budget settings
also apply; use a managed secret for the Gemini key, not browser configuration.

Stripe is disabled by default. The separately configured
[production wallet](docs/STRIPE_LIVE_WALLET.md) isolates real balances and
handles signed payments, external refunds, lost disputes and periodic
recovery. Live purchases and suggestions are a per-deployment choice and
require independent legal and fiscal review. Never copy another operator's
secrets or production configuration. The web UI supports an available-credit
balance and **Add credits** action; offers are configured server-side and
never priced by the browser.
A verified, non-revoked
Firebase token with the boolean `admin` custom claim enables pause/resume,
moderated suggestions, episode restart and process-local diagnostics in the
account panel. The separate local-only `root` claim does not grant production
access. Suggestion and restart text must pass Gemini moderation; approved
queued and applied suggestions are public, and unfinished suggestions are
discarded on an explicit restart. Administrative mutations and private audit records
commit together. Use fictional data only; moderation can make mistakes.
See [ADR 0028](docs/adr/0028-production-admin-controls.md).

This is **not yet a deploy-ready configuration**. A Cloud Run maximum of one
instance does not prevent overlap between revisions. Verify singleton behavior,
worker CPU allocation, restart and rollout recovery, CORS, authentication,
rules, quotas, and load before public access. Production-wide content safety
and durable shared budget controls remain deferred; the current budget is an
estimate, not a provider spending cap. See
[ADR 0027](docs/adr/0027-production-deployment.md).

#### Deploy a configured production instance

From the repository root, with Node.js 22.12+, pnpm, Java 21+, Google Cloud
CLI and Firebase CLI access to your own project, configure the deployment
variables described in
[the deployment automation guide](docs/DEPLOY_AUTOMATION_PLAN.md), then run:

```sh
pnpm deploy
```

The command deploys to the configured Cloud Run service and Firebase Hosting.
It checks the existing service configuration, runs lint, typecheck, unit and
emulator tests and a build, builds the production web app, builds and deploys
a new API image, checks the API, then deploys Hosting. When the service is
explicitly configured for the live wallet, it first requires managed payment
secrets and publishes the wallet Firestore query indexes before the API; wait
for index readiness before opening
sales. It never deploys Firestore rules. It requires the public
`NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_API_KEY`,
`NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, and `NEXT_PUBLIC_FIREBASE_APP_ID`
settings in `.env.local` or the environment. The Firebase project must match.
Optionally set `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` to enable Firebase
Analytics for production visitors. After an approved deployment, verify a
request to `google-analytics.com/g/collect` for this measurement ID in the
browser Network panel, then confirm visits in the property's Realtime report.
Use a browser without tracking protection for this check.
Also configure `PUBLIC_LEGAL_OPERATOR_NAME` and `PUBLIC_LEGAL_CONTACT_EMAIL`
there: these are deliberately public and inserted into the static legal page.
Keep real contact values out of versioned sources; the deploy preflight rejects
missing or invalid contact configuration before invoking any commands.

The Cloud Run environment, Secret Manager bindings, IAM and Firestore rules
are **not** changed by this command. In particular, changing Gemini or budget
values in `.env.local` does not update Cloud Run. Update its configuration
separately and deliberately. The script does not enable Stripe or synchronize
live credentials from local files. Source upload uses
`.gcloudignore` and includes current working-tree changes; review them before
deploying. The command uploads source, publishes to production and can incur
costs. The emulator test ports must be free.

Set Cloud Run's `LIVE_WEB_ORIGIN` to the exact HTTPS origin of your browser
app. This setting also determines the allowed WebSocket origin and wallet
return URLs. Verify Firebase Auth's authorized domains and public policy URLs
for your deployment.

Revision overlap can interrupt viewers and trigger ownership fencing. If a
step fails, the command stops; a failure after the API deploy can leave the
API updated while Hosting remains unchanged. The HTTP check does not verify
WebSockets, crash recovery or rollback. The Hosting deployment needs separate
verification in a browser. Do not manually deploy `apps/web/dist` after a
failed command without rebuilding its production configuration.

The CI workflow includes a production deploy job for successful pushes to
`main`. It is skipped unless the repository variable
`DEPLOY_AUTOMATION_ENABLED` is exactly `true`. It uses the same script and
short-lived Workload Identity Federation credentials, skips superseded commits,
and serializes Actions deploys. Enabling the gate means the next eligible push
will publish without another manual approval. On GitHub Free, repository
variables provide its configuration and `main` is not protected: anyone with
push access can change the workflow and bypass its checks. IAM and the
repository variables require separate setup; the cloud path has not been
verified merely by adding the workflow. See the
[setup and recovery runbook](docs/DEPLOY_AUTOMATION_PLAN.md).

The automated job opts in to the dedicated Cloud Build service account and
project-owned log bucket with `DEPLOY_USE_DEDICATED_BUILD_ACCOUNT=true`.
Manual deployments keep the existing default build identity unless that
variable is explicitly set. The dedicated build path still requires a real
cloud build to verify its permissions and log configuration.

### Firebase emulators

Copy `.env.example` to `.env.local` and fill in the Firebase web app's public
configuration values. Do not add service-account keys; the Admin SDK uses
Application Default Credentials against a real project and automatically
connects to the local emulator when its host variables are set.

Start the local Firestore and Auth emulators:

```sh
pnpm firebase:emulators
```

In another terminal, seed a public sample episode:

```sh
pnpm firebase:seed
```

Stop the interactive emulators before running the emulator-backed persistence
and security tests; this command starts its own emulator instance and shuts it
down afterward:

```sh
pnpm test:emulator
```

The emulator command defaults to the `demo-five-people` project in CI. Locally,
it uses `FIREBASE_PROJECT_ID` from `.env.local` but only starts local emulators;
it does not provision or deploy Firebase resources.

To connect API or worker processes to the real project later, enable Firestore
and the intended Firebase Auth providers in the console, choose a Firestore
location, and use Google Application Default Credentials (`gcloud auth
application-default login`) with a least-privilege runtime identity. Local
emulator use needs no Google credentials. Never download or commit a service
account key; the emulator commands do not provision or deploy production.
