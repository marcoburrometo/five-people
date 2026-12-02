# ADR 0014: Independent live character decisions

## Status

Accepted for local emulator testing

## Context

The local worker currently attempts one decision every 20 seconds for the
entire cast. A slow provider or public-reflection request blocks every other
character.

## Decision

Schedule the five characters in roster order, with starts staggered by four
seconds. Each character has at most one decision in flight; missed slots are
not queued or replayed. Provider and reflection requests may overlap, share
the existing process-local budget and retain their timeouts.

Serialize lease operations, interventions and commits. Decisions use an
isolated snapshot; before committing, restore the latest world and revalidate
the proposed action and privacy rules. If the proposal is no longer valid,
commit a bounded WAIT instead. Drop responses after episode rollover or loss
of the worker lease. Events and checkpoints remain ordered and replayable
without provider calls. Reflections are approximate interpretations of the
public context observed while the decision was prepared.

## Consequences

Each character gets an opportunity every 20 seconds, not a guaranteed action:
slow calls, interventions, budget exhaustion and failures can delay or skip
opportunities. Provider calls can increase roughly fivefold, plus reflection
calls, and the existing daily limit remains unchanged. This process-local
scheduler does not persist in-flight decisions across worker restarts.
The browser bounds its sequential live-animation backlog and reloads the
latest snapshot when it falls behind; the public event history is retained.
