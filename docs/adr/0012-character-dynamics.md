# ADR 0012: Replayable character dynamics

## Status

Accepted

## Context

The authored profiles in ADR 0007 describe a character's background, not
their current condition. Spectators need current mood and needs, and character
personality should change gradually without disclosing private memories or
giving the renderer authority over the simulation.

## Decision

Keep the authored profile unchanged and add optional, versioned character
dynamics to authoritative world state. Version 1 models bounded emotional
valence and arousal, rest and connection needs, and sociability and reactivity.
Needs grow with elapsed simulation time; relevant public actions can reduce
needs or shift emotion. Emotion gradually returns toward neutral. Sociability
increases after repeated public speech; reactivity responds to repeated
expressive or neutral reactions. Each score changes by at most one point per
hour, with bounded accumulated evidence. These are simple narrative
heuristics, not psychological diagnoses.

Each newly scheduled action records the complete resulting dynamics for all
five characters in the same ordered event and checkpoint as the action.
Replay applies the recorded values instead of re-running the transition rules.
Old events and checkpoints remain valid: an episode without dynamics receives
neutral starting values only when its first new action is committed, not by
rewriting past events. A private whisper affects only the passage of time in
these publicly observable dynamics, not action-specific values.

Public snapshots and action events explicitly project only mood, needs and
personality scores; internal evidence and timestamps are omitted. Hidden
whisper events carry the same time-only updates without sender, recipient or
text. Each decision context includes its own character's current public
condition, but excludes all other characters' dynamics and authored profiles.
The cast details update from ordered authoritative events, without modifying
world state in the browser. The UI distinguishes evolving scores from authored
profile descriptions.

## Consequences

The rules are deliberately limited: they cannot infer a nuanced emotional
response from arbitrary dialogue, guarantee narrative quality, or create
structural story events. Providers may consider the selected character's
condition but retain agency; fake providers need not respond to it. Versioned
recorded results allow future rules to change without changing old replays.
Updates are bounded and checkpointed, at the cost of storing five compact
character states per action.
