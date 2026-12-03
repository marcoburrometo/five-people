# ADR 0031: Intermittent private backstory influences

## Status

Accepted.

## Context

Authored biographies are available to agents, but do not explicitly connect a
character's past to present choices. Making every character troubled, or
permanently steering each action from one biography detail, would replace
emergent storytelling with repetitive scripts.

## Decision

At new-episode initialization, sample zero, one or two of the five characters
for one original fictional backstory thread each. Mix positive and negative
events and several plausible responses to each event; no character, gender,
relationship status or role always receives a particular story.

Persist threads only in their owner's private state. Use an injectable random
source for sampling; the default is deterministically keyed by episode identity
so rebuilding an initial world never rerolls it. Do not invent new backstories
for existing checkpointed episodes or change authored public biographies.

During decisions, occasionally activate an owner's thread in bounded windows,
keyed by episode, agent, thread and world-event window. Repeated decisions
against the same world see the same influence. Keep inactive threads out of
provider context, and supply active ones as advisory private decision guidance:
they may affect attention, trust, work habits, sociability or mood, but never
force failure, dialogue, disclosure or an authoritative world change.

An agent might lose focus after an unresolved disagreement, seek company,
or immerse itself in work; the example is not a universal rule. Real hazards,
world rules and urgent needs still take precedence. Agents can keep their past
private and reveal it only through independently chosen public actions.

## Consequences

Public snapshots, other agents and rendering receive no private thread or
activation metadata. Replay uses recorded actions and never resamples decisions.
Historical private states without threads stay valid and are unchanged.
This models fictional narrative tendencies, not clinical or work-performance
diagnoses, family simulation, or memory shared across episodes.
