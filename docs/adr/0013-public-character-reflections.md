# ADR 0013: Controlled public character reflections

## Status

Superseded by [ADR 0018](0018-contextual-public-reflections.md) for new
reflections; the categorical format remains valid for existing episodes.

The classifier also receives bounded signals from confirmed scene changes;
see [ADR 0017](0017-authoritative-scene-context.md).

## Context

Authored profile thoughts are static. Spectators need an updated interpretation
of a character's mood and perspective, without publishing private memories,
secrets, prompts, credentials or model reasoning.

## Decision

For Gemini, classify recent public action types and a small set of dialogue
signals locally. Send only these bounded signals to a separate provider call,
not the dialogue, private state, whispers or root suggestions. Validate its
choice against a closed set of predefined fictional reflections and moods;
never publish free-form model output. A reflection is a public interpretation,
not the character's actual reasoning.

Record the selected actor's reflection and mood with the existing ordered
character dynamics in each public action event and checkpoint. Replay applies
recorded values without calling a model. Do not update reflections for hidden
actions. Legacy episodes and provider failures retain their previous state.

The call shares the existing process-local budget and timeout. It can add
latency and cost. The fake provider does not make these calls. Independent
decisions and their reflection calls may overlap; see
[ADR 0014](0014-independent-live-decisions.md).

## Consequences

The local classifier and limited choices can miss or misinterpret context.
Reflections update when that character acts, not simultaneously. They cannot
establish that a story suggestion created a real world event. This feature is
not content moderation or access to private thoughts.
Concurrent decisions use the public context captured before the final commit,
so a reflection may not account for intervening actions.
