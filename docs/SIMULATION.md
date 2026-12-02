# Simulation design

Exactly five fictional agents per episode. The invisible director can propose bounded world events, not dictate every line. Each agent has identity, traits, needs, goals, secrets, private observations and relationship state. Only perceived events enter its memory; summarize old memories within a token budget.

## Loop
1. Select the next eligible agent or scheduled event using clock and cooldown.
2. Build its context from visible world, personal memories and allowed actions.
3. Obtain structured proposal from LLM or deterministic fake.
4. Validate schema, target, permissions, availability, collision/path and timing; moderate dialogue before it becomes public.
5. Apply world reducer; persist event, checkpoint and affected observations.
6. Publish sanitized event; continue even on timeout or refusal using bounded fallback.

Actions: MOVE_TO, SPEAK, WHISPER, USE_OBJECT, WAIT, SIT, SLEEP, REACT. World events include power outage, object arrival, messages and weather changes mapped to supported scene capabilities. Avoid impossible actions.

Episode duration: 24 hours wall clock; configurable accelerated clock for tests. Use one world decision every ~20s as an initial experiment, not hard requirement. Allow visual actions between decisions. Each event has episodeId, sequence, eventId, occurredAt, type and validated payload.

## Narrative evaluation
Run 60-minute accelerated office experiments with fixed seeds. Evaluate coherence, repetitive dialogue, secret leakage, goal progression, meaningful conflict, intervention consequences, and cost. Store replayable event logs. No hidden reasoning exposed.
