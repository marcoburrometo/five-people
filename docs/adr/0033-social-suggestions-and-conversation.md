# ADR 0033: Social suggestions and conversational turns

## Status

Accepted.

## Context

A social suggestion is delivered as an untrusted private cue, not an actual
phone call or other committed world event. Treating every offscreen detail as
an impossible physical change makes a meaningful response unlikely. Also,
agent speaking statuses persist until their next action, so they do not
reliably identify the latest speaker for conversational scheduling.

## Decision

Keep the existing durable suggestion lifecycle and independent agent decisions.
The director treats a phone call with fictional news as a social request, not
an automatic phone-object addition. The recipient may incorporate such
offscreen news into dialogue as their own fictional account and react to it;
this is not proof of an external event or a physical world change. The
relevance assessor may count a specific account addressing the requested news,
but not a generic acknowledgement. Physical effects still require committed
world events, and failures or unrelated responses remain pending.
Unsupported social poses, such as sitting on another character's lap, are
likewise cues for independent character decisions rather than guaranteed
physical outcomes.
Major, unexpected personal news should noticeably interrupt the recipient's
attention in the immediate response rather than being promptly subordinated
to unrelated work; it need not derail the story indefinitely.

When random scheduling is enabled, bias the next selection toward agents that
actually recorded the most recent committed public speech. Use recorded
observation metadata rather than persistent speaking statuses. Do not bias
after a non-speech event, expose private whispers, force a reply, or override
pending suggestion routing. Continue using the injected random source.

## Consequences

Existing event and persistence contracts remain unchanged; replay reads
recorded actions without model calls. The provider and assessor remain fallible:
an offline mock cannot establish live model quality or guarantee a particular
outcome. The fake director recognizes a narrow call vocabulary, while the
scripted fake character and assessor are not general social simulators.
No payment, refund or deployment behavior changes.
