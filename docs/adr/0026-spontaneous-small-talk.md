# ADR 0026: Spontaneous small talk and unpredictable scheduling

## Status

Accepted for the local prototype.

## Context

The live room selected the acting agent with a strict round-robin counter,
and the decision prompt pushed every action toward advancing the story.
Together they produced predictable turn order and little casual conversation:
an agent who was spoken to often acted much later, after the moment had
passed, and idle chatter was implicitly discouraged.

## Decision

Make agent scheduling an injected policy. When the room is constructed with a
`RandomSource`, each tick picks the acting agent at random, with a bounded
bias toward agents that just heard someone speak: if any agent is publicly
speaking, nearby non-speaking agents (within the same range the world engine
uses to record heard speech as memories) form a response pool that is chosen
with fixed probability. This favors back-and-forth conversation while every
agent keeps a chance to act, so no scripted reply is ever forced: the hearer
still decides its own action from its own perception.

Without an injected `RandomSource` the room keeps the deterministic
round-robin order, so existing tests and replay-based tooling remain
deterministic. The production entry point injects `Math.random`. The random
source is dependency-injected per the existing clock/persistence/seed policy.

Loosen the decision prompt: characters may make personality-fitting small
talk, ask questions, joke, or respond to what someone nearby just said, and
not every action must advance a plot. Safety framing is unchanged: context
text stays untrusted story data, outputs are still validated against the
action schema and world rules, and private suggestions still cannot be
spoken verbatim.

## Consequences

Live behavior is intentionally less predictable; two runs with different
random values produce different turn orders. Recorded events still replay
deterministically because scheduling only chooses who acts before an event is
committed and is never consulted during replay. Whisper targets look like
public "speaking" status to the scheduler, so a whisper can also attract a
nearby response; the whispered text itself remains private to its target.
Fairness is statistical rather than guaranteed: a uniform draw cannot starve
an agent forever, but short-term gaps between an agent's actions can be
longer than under round-robin. The scripted fake provider is unchanged and
remains a deterministic test double, not a demonstration of small talk.
