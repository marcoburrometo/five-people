# Simulation design

Exactly five fictional agents per episode. The invisible director can propose bounded world events, not dictate every line. Each agent has identity, traits, needs, goals, secrets, private observations and relationship state. Only perceived events enter its memory; summarize old memories within a token budget.

## Loop
1. Select the next eligible agent or scheduled event using clock and cooldown.
2. Build its context from visible world, personal memories and allowed actions.
3. Obtain structured proposal from LLM or deterministic fake.
4. Validate schema, target, permissions, availability, collision/path and timing. Planned suggestion dialogue is separately moderated; autonomous dialogue is not.
5. Apply world reducer; persist event, checkpoint and affected observations.
6. Publish sanitized event; continue even on timeout or refusal using bounded fallback.

Actions: MOVE_TO, SPEAK, WHISPER, USE_OBJECT, WAIT, SIT, SLEEP, REACT. World events include power outage, object arrival, messages and weather changes mapped to supported scene capabilities. Avoid impossible actions.

Episode duration: 24 hours wall clock; configurable accelerated clock for tests. Use one world decision every ~20s as an initial experiment, not hard requirement. Allow visual actions between decisions. Each event has episodeId, sequence, eventId, occurredAt, type and validated payload.

The `@five-people/contracts` package defines version-1 Zod schemas for world state,
the five-agent roster, map objects, snapshots, bounded actions and ordered events.
Validate proposed commands with `validateActionCommand` to check actor/target IDs
and map bounds against the current world. Build client snapshots with
`toPublicSnapshot`; it explicitly projects public agent fields and rejects
private fields in the public snapshot schema, except the explicitly authored
fictional narrative profile (traits, needs, thoughts and background). These
thoughts are story content, not model reasoning; agent perceptions exclude
other characters' profiles even though spectators can see them. Use
`toPrivateSnapshot` to produce
an agent-scoped private snapshot; it contains only that agent's goals, secrets
and memories. Never send private snapshots to clients or other agents.

Current character conditions are separate from authored narrative profiles.
Versioned authoritative dynamics track emotional valence and arousal, rest and
connection needs (0 is satisfied, 100 urgent), and gradual sociability and
reactivity scores. Time and supported public actions drive bounded heuristic
transitions; repeated actions over time are required to change personality.
The selected agent sees its own condition, while other agents' conditions and
profiles are omitted from its context. Spectators receive only explicitly
projected scores, not internal evidence or private state. Each new action
records the resulting dynamics so replay does not recompute historical rules.
Legacy episodes initialize conditions on their next new action. See
[ADR 0012](adr/0012-character-dynamics.md).

Gemini can generate a bounded fictional public reflection from committed public
dialogue and conditions, recorded with the action for replay. It receives no
whispers, private memories or private root suggestions. Validation and
credential filtering are not moderation and cannot guarantee factual accuracy;
stale or invalid results leave the last reflection unchanged. See
[ADR 0018](adr/0018-contextual-public-reflections.md).

Recorded scene changes add bounded fire/smoke, lighting, weather and supported
objects to authoritative world state. The director processes root suggestions
and selected public signals as untrusted data; it receives no agent secrets or
whispers. Its output is validated against current world rules, and unsupported
or failed requests are reported in root diagnostics. Agents perceive the
resulting environment; snapshots and event replay reconstruct it without an
LLM. Existing episodes without an environment use the default clear, lit room.
Each moderated suggestion can produce a durable plan of up to eight typed
scene or character-action steps. The worker preflights the entire plan and
assesses its relevance before committing any step. Each step is recorded in
order; its progress and the final outcome are committed transactionally with
the corresponding event. Plans may add playful, scene-appropriate effects
without contradicting or undoing the requested consequences; all steps remain
subject to the same checks. See [ADR 0046](adr/0046-creative-suggestion-plans.md).
A later world change can make the remaining steps
impossible, in which case any earlier recorded effects remain visible but the
suggestion is not marked complete.
Effects persist until another supported
change clears them or the episode restarts. The offline fake planner recognizes
only unambiguous direct English gestures and simple scene phrases; it does not
interpret arbitrary text.
Public conversation signals can propose only optional object additions, never
establish that a repair, extinguishing or weather change occurred. Such novelty
is sampled separately; authoritative object effects are not. Signals are
rate-limited to one per 30 seconds; later
signals in that interval are not queued. Root diagnostics are process-local.
See [ADR 0017](adr/0017-authoritative-scene-context.md).

Recognizable dogs, cats, passive visitors and common props are recorded as
bounded scene objects, not autonomous agents. They are restored from snapshots
and events and can be removed by a later scene change. The five-agent roster
does not change; living scene figures cannot be used as inanimate objects or
entered by agents. Existing generic objects are not automatically
reinterpreted. The catalog includes birds, rabbits, passive children/workers,
bicycles, cacti, plant variants, decorative furniture, appliances, electronics,
exercise equipment and instruments. Inanimate objects support USE_OBJECT within
three tiles; seating objects support SIT and beds/sofas/couches support SLEEP.
Decision contexts list typed object affordances and interaction range.
Using a `power-switch` during an outage restores lighting immediately in the
committed action; using an extinguisher clears fire and smoke only when the
actor can reach the fire. Other useful object families have bounded condition
effects: refreshments reduce rest urgency, entertainment reduces connection
urgency and improves mood, exercise improves mood with a small fatigue cost,
work reduces arousal, and relaxation reduces rest urgency and arousal.
These are abstract interactions, not inventories or detailed appliance
simulations. Unmodeled props retain generic interaction. Electrical appliances
require normal lighting/power. Action events record environment and condition
outcomes; both the renderer and replay consume those outcomes. Historical
generic uses are not reinterpreted with new condition effects.
Suggestions are limited to 120 characters. A scene step can contain up to five
changes, and a plan can combine scene changes with character actions. Each episode allows
at most 24 intervention-created extra objects. Rare scene signals may trigger
one supported extra change, with seeded deterministic replay and no model calls
during rendering or replay. See [ADR 0019](adr/0019-visible-scene-entities.md).
The limit applies to new submissions, not historical stored jobs, events or
spoken signals, which retain their 500-character compatibility.

Explicit administrator restarts discard queued suggestions and unfinished
follow-through from the old story. Reserved credits for suggestions not yet
introduced are released using the existing settlement process; previously
captured credits are not refunded. Recorded partial effects remain in the
old episode. UTC rollovers retain the existing durable recovery behavior.
See [ADR 0038](adr/0038-restart-isolation-and-public-cast.md).

Explicit restarts choose a story-compatible room theme from a bounded catalog
and persist its seeded furniture arrangement. When the theme repeats, its
arrangement differs from the previous initial layout. Failed setup generation
keeps the authored office story and still rearranges the room. Restores and
replay consume the saved map and objects without regenerating them. See
[ADR 0041](adr/0041-restart-room-themes.md).

Character roles, traits and histories can be published after administrator
review. Approved profiles are stored per episode and included in live and
replay snapshots. Existing episodes can have drafts generated from public
episode information or entered manually; newly generated setups may provide
an initial history draft. Drafts and private setup remain private until
publication. See [ADR 0040](adr/0040-reviewed-public-cast.md).

The planner interprets moderated suggestions as untrusted data using public
world context, without private agent memories or tools. Gemini's proposal is
schema-checked, independently assessed and simulated against world rules.
Planned dialogue is moderated before execution and screened for recognizable
credentials and known private secrets. These checks are fallible. Unsupported
requests are reported rather than silently completed. Provider failures retry.
For a gesture, the requested actor moves within range when necessary and the
step completes only with the matching recorded interaction. A partially executed
plan cannot be completed across episodes; it is reported impossible. An
unstarted plan is replanned after an episode change. Replay uses recorded events
and never calls a model. See [ADR 0035](adr/0035-guaranteed-suggestion-follow-through.md).

The `@five-people/world-engine` package provides a pure `reduceWorld` transition
for validated actions, including map bounds, occupied positions and nearby object
interactions; object interactions (USE_OBJECT, SIT, SLEEP) work within three
Manhattan tiles. Before validation, the agent engine repairs near-miss intents
instead of rejecting them: an out-of-map or occupied MOVE_TO target snaps to the
nearest free tile, and an out-of-reach interaction becomes a walk toward the
target. Impossible intents (unknown objects, self-whispers, occupied seats)
still fall back to WAIT. See [ADR 0020](adr/0020-lenient-action-repair.md).
`stepSimulation` selects an eligible agent using an injected clock
and random source, then applies the agent's decision and schedules its cooldown;
WAIT and SLEEP extend that cooldown. `createSeededRandom` supplies a repeatable
random source for scripted runs. The reducer emits ordered `action.applied`
events, which `replayWorldEvents` can apply to a checkpoint without rerunning
agent decisions.

Agents can choose a typed `INTERACT` action for another character: wave, nod,
point, handshake, high-five, fist-bump, shoulder-pat, hug, kiss, push, slap,
punch or kick. Contact gestures require one Manhattan tile; wave, nod and point
allow five. The event is authoritative and replayable, while the renderer
returns both sprites to their canonical positions. Conflict gestures are brief,
non-graphic presentation only; there are no injury, damage or health effects.
Supported suggestions can direct these actions through validated plans. See
[ADR 0034](adr/0034-social-gesture-actions.md).

The database workspace defines a `SimulationRepository` for ordered episode
events and versioned world checkpoints. Its in-memory implementation rejects
sequence gaps and conflicting event IDs, while duplicate appends are ignored.
`restoreFromRepository` loads the latest checkpoint and replays only the later
events, or starts from the supplied initial world when no checkpoint exists.
The adapter is intended for local development and tests; production deployments
will need a durable implementation of the same interface.

## Agent decisions

`stepWithAgent` schedules an asynchronous decision through an injected provider.
It sends only the selected agent's private state and public agents and objects
within five Manhattan tiles. The OpenAI-compatible adapter requires an explicit
HTTPS endpoint, model, and server-side API key; never put the key in snapshots or
client configuration. Its injected fetch allows offline tests. The fake provider
is deterministic.

The live API can opt in to Google's Gemini Developer API through this same
OpenAI-compatible adapter; see the README for configuration and cost caveats.
The live room still uses the Firestore emulator and a single local worker.
Gemini's outputs remain subject to the same validation, budget and fallback
path as any other provider. Model context and responses can vary; a mocked
test does not establish narrative quality in an actual run.

The action schema and world reducer both validate proposals. Timeouts, invalid
outputs, provider errors, and exhausted budgets yield a bounded WAIT with an
explicit reason. `DailyBudget` reserves the configured maximum token cost before
calling, records reported usage, and retains the reservation when usage is
unavailable. The ledger is process-local, resets by UTC date, and relies on
configured prices and provider usage; it is not a distributed or guaranteed
provider-side spending cap. Never deploy it as a production financial control.

Async action events mark observation recording. Nearby agents remember public
actions, while only sender and recipient remember whispers; replay reproduces
the memories and older events retain their original semantics. New events use
`memoryVersion: 1`: private observations include source event/sequence,
provenance and importance. Committed effects have confirmed evidence; speech
and whispers remain unverified claims. Scene observations record only nearby
object changes plus shared environmental changes. Compound observations use
the single final event sequence. Old events keep their original memory shape.
Memory is bounded to 100 stored entries; decision contexts rank relevant,
important and recent memories within the configured input budget rather than
discarding only the oldest. Own goals, authored traits, conditions and repeated
own action patterns form advisory decision guidance, never another character's
private profile or model reasoning. Narrow completed-effect guards reject
English repair/extinguishing claims contradicted by the current world, without
treating intentions, questions or reported claims as completed actions. These
guards are deliberately not a general natural-language truth detector.

New office worlds sample zero (25%), one (55%) or two (20%) characters for an
optional private `backgroundInfluence`. Eighteen fictional past experiences mix
opportunities, successes, tensions and disappointments, with several possible
tendencies for each. Sampling uses an injected random source, or a seeded source
keyed by episode ID by default; restarting or restoring an initial world cannot
reroll it. The selected threads live in private checkpoints, not public profiles.
Legacy private states without the field stay unchanged.

An assigned thread enters only its owner's `decisionGuidance` in approximately
25% of 16-world-event windows. Selection is deterministic for the same episode,
agent, thread and window, independent of how often context is read. Inactive
threads are withheld from provider context. Active ones suggest a subtle or
noticeable tendency, not a required line, disclosure, numerical work penalty or
guaranteed failure. They may change what the character chooses to do: pause,
seek company, focus on a task or offer help. Safety, present evidence and needs
take precedence. The live fake demonstrates these bounded choices without model
calls; replay applies recorded actions without reactivating influences. Actual
narrative quality with a live model still needs measurement.
See [ADR 0031](adr/0031-episodic-backstory-influences.md).

Root or administrator restarts can instead generate a fresh five-character
story and compatible room using the optional initial suggestion as a premise. The generated
premise, goals and secrets remain private. The original suggestion is
separately recorded for follow-through. The generated world is
checkpointed before play, so replay and recovery never generate it again.
Only allowlisted generated roles and traits that do not match the initial
suggestion, goals or secrets are projected publicly; other generated details
remain private. Older generated episodes use their stored initial checkpoint
and restart text for the same projection. Additional profiles require explicit
administrator review and publication as described in
[ADR 0040](adr/0040-reviewed-public-cast.md).
Root or administrators may review and publish a separate initial plot from
the initial-setup control. It is moderated, checked for known private strings
and credentials, and stored for its episode; semantic privacy still depends
on the reviewer's judgment. Generated episodes show an unpublished state until
reviewed. The authored daily scenario uses its existing public setting.
See [ADR 0039](adr/0039-public-premise-and-dialogue-context.md).
Failed or invalid generation explicitly falls back to the authored office and
reports the fallback to the administrator; the offline fake provider also
uses this fallback. Model interpretation and narrative coherence remain
fallible. See [ADR 0036](adr/0036-generated-office-restarts.md).

Public projections omit the recording marker and
whisper contents. The underlying private event log must remain server-only.
Firestore commits observation-marked events and all corresponding private
agent states together, so private-agent reads remain consistent with the world.

Planned social suggestions may include a fictional public response conveying
offscreen news, such as a phone call.
That speech is a character's account, not a committed external event or
physical change; generic acknowledgements do not complete the suggestion.
Major, unexpected personal news should noticeably interrupt attention and
shape the immediate response rather than being instantly subordinated to
unrelated work, without derailing the story indefinitely.
Random live scheduling favors agents who recorded the immediately preceding
public speech, not stale speaking statuses or private whispers. The response
and relevance assessment remain fallible. See
[ADR 0033](adr/0033-social-suggestions-and-conversation.md).

## Narrative evaluation
Run 60-minute accelerated office experiments with fixed seeds. Evaluate
plot continuity, concrete relevance, conversational naturalness, repetitive
dialogue, secret leakage, goal progression, meaningful conflict, intervention
consequences, and cost. Do not expose hidden reasoning. Store replayable event
logs.

Run the local office experiment from the repository root:

```sh
pnpm simulation:office --seed 42
```

It uses a deterministic fake provider and an accelerated clock; it makes no
network or model calls. The default output is `.artifacts/office-experiments/`
with a replay JSON file and a report JSON file. The replay contains the initial
private agent goals and secrets as well as ordered world events, so keep these
local test artifacts private. Override the output directory with
`--output-dir <path>`. The report records synthetic provider token usage,
estimated cost, and a transparent heuristic coherence score based on event
sequence integrity, cast participation, goal-related dialogue, director-beat
follow-through, and response to the audience intervention. These are experiment
signals, not a qualitative or production-readiness guarantee.

The report also includes keyword-detectable physical claims checked against earlier committed effects,
requested-object completion, exact normalized dialogue and action-pattern
repetition, and replay equality. A null claim rate means there was no detectable
claim, not perfect grounding. Seeded repeat-run regression tests compare actual
events, usage and metrics. These offline fake-provider signals can reveal
regressions but do not establish that one live model is better than another.

### Dialogue and activity investigation

For a reproducible baseline, run the command above with seed 42. The scripted
60-minute run recorded 48 speeches, 12 waits and no moves or interactions;
per-character mean gaps between recorded actions ranged from about 254 to 373
seconds. This experiment schedules one decision per simulated minute, not the
live four-second tick. Its zero movement is a consequence of its scripted
provider's action selection, not evidence about live agents.

In the first 18 turns, the characters had distinct work priorities (quality,
credit, budget, audit and promotion), but often stated those priorities rather
than answering each other. Noah twice said the launch could wait for a
reliability check, and repeated a similar refusal to sign the estimate. The
full run had 26 distinct normalized lines in 48 speeches (45.8% exact
repetition). Exact matching misses paraphrases and cannot assess whether a
repeated line is appropriate. The provider guidance now asks for recognizable
voices and follow-up on unresolved questions, without prescribing a reply.
The fixture does not exercise that prompt, so this is not proof of improvement
in live-model dialogue.

The live prompt treats the episode premise and goals as context rather than a
turn-by-turn script. It encourages personality-fitting humor, warmth,
nonsexual affection and brief tangents that add tension or humor, and pushes
for gripping drama (wants, stakes, secrets, conflict, escalation and hooks that
invite a reply) rather than filler, while keeping dialogue
connected to the scene and allowing it to return naturally to the premise.
World rules and validated actions are unchanged.

For a live evaluation, use consented, sanitized public event transcripts from
multiple episodes and seeds, with no private memories or prompts. Have human
reviewers independently sample consecutive turns, noting naturalness,
repetition including paraphrases, continuity of questions and responses, and
whether voices are distinguishable without names. Record sample sizes,
disagreements, model configuration and examples; compare before and after on
the same rubric. Do not equate heuristic scores with those judgments.

The report's activity section counts committed actions by type, MOVE_TO actions
and stationary moves, total Manhattan displacement, and each character's
decision count and mean gap between committed actions. Displacement is a lower
bound, not the actual path length. SIT updates the starting position for later
movement. INTERACT and other visible actions appear in the action counts.
Compare these with the configured decision cadence and actual screen
recordings: event gaps omit failed or in-flight decisions and provider latency,
while replay seeks and reduced-motion mode apply positions instantly.

Normal playback previously spent 120 ms per tile: a one-tile move occupied
only 0.6% of a 20-second per-character opportunity interval. It now spends up
to 200 ms per tile, capped at four seconds per path to limit queue buildup.
This only improves the visibility of recorded movement; it cannot remedy a
lack of MOVE_TO decisions. Actual live action selection, playback backlog and
screen visibility still require measurement before attributing stillness to
one cause. Reduced-motion behavior remains unchanged.
