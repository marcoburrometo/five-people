# ADR 0043: Scenario catalogue and episode initialization

## Status

Accepted. This ADR does not authorize deployment.

## Context

Daily episodes use a fixed office world. Administrative restarts generate an
office cast and story, optionally selecting a room theme. A narrative scenario
is distinct from a visual room theme and may require different world rules.

## Decision

- Support Office, Family, Party, Cabin, Spaceship and Roommates. Root and
  administrators can select a scenario at restart or retain automatic selection.
  An explicit scenario takes precedence over the optional untrusted suggestion.
- At each UTC day boundary select uniformly from all six scenarios, including
  repetitions. The selected scenario and validated initial world are durable
  and canonical across processes, retries and recovery.
- A bounded, injected provider generates five adult characters and a story
  coherent with the scenario on daily initialization and restart. Treat
  provider input and output as untrusted. If generation is unavailable or
  invalid, persist the authored cast and story for the same scenario and expose
  the fallback to administrators. Never log private prompts or secrets.
- Guide generated stories in all six scenarios toward varied, often everyday
  or playful situations rather than adding emergencies or deadlines by default.
  Preserve explicitly
  requested themes and the selected scenario's setting, including the cabin's
  storm. This is model guidance, not a guarantee or a filter on generated plots.
- Generated daily (midnight) setups are published automatically after the
  same public-premise and cast safety validation used for manual review; a
  failed auto-publish falls back to manual admin review. Administrative
  restarts still require review. Daily scenario selection is an independent
  seeded uniform draw over every template.
- Author scenario maps and bounded server-authoritative mechanics. Validate
  actions and record effects for deterministic replay; rendering is
  presentation-only and cannot generate state or invoke models.
- Preserve existing checkpoints, event streams, restart requests and operation
  records. Replay reads the recorded initial world and events, never
  regenerating or selecting a scenario. Preserve private agent isolation.
- Coordinate daily initialization with transactional persistence and fencing.
  Do not expose a provisional world while its canonical initial state is being
  prepared. Manual restart retains moderation and idempotency, including
  scenario selection in request identity.

## Consequences

Initialization requires provider time and may use a documented authored
fallback. Generated plots are variable but structurally validated rather than
guaranteed semantically perfect. Multi-process coordination is necessary to
avoid inconsistent episodes and duplicate expensive provider calls. ADRs 0036
and 0041 continue to describe historical episodes and automatic restart behavior
where not superseded by this decision.

The five additional scenarios use bounded object interactions: three family
chores; party music and up to five servings; cabin heating with finite fuel;
spaceship energy and three mission stages; and three roommate chores plus a
shared-space turn. Roommates may request or cancel a queue position, cede to
the next waiting person, or take an occupied turn after five recorded events.
These state transitions are recorded for replay and do not simulate injury.
