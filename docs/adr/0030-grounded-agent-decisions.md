# ADR 0030: Grounded decisions and measurable narrative quality

## Status

Accepted.

## Context

Dialogue can claim effects that never occurred, compound suggestions can be
partially applied, and a larger model alone cannot repair these inconsistencies.
Existing private memory, personality, object interactions and offline experiments
provide a foundation but need explicit evidence and measurable outcomes.

## Decision

Keep all effects server-authoritative and record their results for replay.
Publish compound physical consequences atomically with the suggestion outcome;
retain social follow-through separately until a relevant autonomous response.
Required state changes are never sampled as optional spontaneous novelty.
Speech is a claim, not permission to repair power or create an object.

Expose typed, range-aware object affordances and their actual effects in decision
contexts. Apply bounded useful object interactions through the reducer, with
recorded environment and condition outcomes rather than renderer heuristics.

Enrich private observations with optional provenance, source sequence,
importance and certainty, preserving legacy memories and isolation. Select
relevant memories within the existing context budget. Make persistent goals,
own personality and recent repeated behavior explicit decision inputs, without
dictating dialogue or disclosing other agents' private state.

Use the existing configured decision provider for all situations; improvements
concern character logic and context, not selection of a different model.
Evaluate groundedness, suggestion completion, diversity, repeatability and token
cost using deterministic offline scenarios. Heuristics are regression signals,
not proof of model quality. Do not enable new paid services or deployment.

## Compatibility and boundaries

New fields are optional for historical checkpoints and events. Replay consumes
recorded results without LLM calls. New submissions remain limited to 120
characters; persisted historical jobs and spoken signals keep their wider
limits. Unsupported effects and failed planning remain explicit rather than
being reported as success. The cast remains exactly five autonomous characters.
This does not implement amnesia, clinical mental-health simulation, external
tools, deployment, or a claim that offline scores predict live narrative quality.
