# ADR 0025: Tracked suggestion follow-through

## Status

Accepted for the local prototype.

## Context

Recording a suggestion as an observation does not ensure that an agent uses
it, and an asynchronous director can finish without a world change. The
audience needs a distinction between acceptance, processing and an actual
response. Episode-local director jobs could be lost from the active workflow
when an episode ended.

## Decision

Moderate all newly submitted suggestions with AI before acceptance, including
the optional initial restart suggestion. Reject uncertain or unsafe text.
If moderation is unavailable, fail closed and report the error; a scripted
offline provider is not a safety moderator. Keep submitted text untrusted and
never allow it to invoke tools or change world state without validation.

Retain an idempotent, durable record of each accepted suggestion until a
correlated public consequence has been recorded, it has been explicitly
classified as impossible, or it is awaiting a retry. Preserve unfinished work
through process restarts, episode boundaries and root restarts. A provider
timeout, invalid output or temporary infrastructure failure must not be
reported as a completed response. Expose useful status and errors without
revealing private agent data.

Store follow-through independently of episode-local director queues so that
fencing an old episode cannot discard unfinished work. Completion requires an
idempotent, atomic association between the suggestion and the validated
committed event. Checkpoint and replay must preserve the outcome without
re-running moderation, planning or relevance assessment. In-flight model
results based on an old episode must be discarded and retried against the new
one, rather than applied to an archived world.

Supported physical consequences must pass the existing world rules. Social
responses must be chosen by an independent agent from its own allowed
perception rather than dictated by the director. A bounded AI assessment may
check whether a resulting public action relates to the suggestion; associate
the assessment with the committed event. Do not equate merely placing text in
a memory with a response.

Interpret informal wording, misspellings and elongated exclamations in context
before choosing a supported response: for example, "fireeeee" may indicate a
fire. Keep the original text as untrusted input. When the intended meaning is
unclear, do not invent a consequence or report the suggestion as fulfilled.
The existing director may interpret and choose a physical change in one model
call; the fake director remains a limited deterministic test provider.

## Limitations

An AI relevance assessment can be wrong: its result is not mathematical proof
of semantic relevance. No implementation can guarantee eventual completion
while the provider, budget, simulation or audience is unavailable. The system
must preserve and report pending work in those cases instead of claiming
success. Unsupported or irreconcilable suggestions need an explicit outcome.
Recorded events and outcomes must replay without model calls.
AI moderation and relevance checks also incur provider costs; their usage must
be surfaced and accounted for without logging suggestion text or credentials.

Root request retries check their existing durable operation before calling the
moderator again; conflicts remain conflicts even when moderation is unavailable.
The configured Gemini moderator shares the live budget and reports token usage.
The offline scripted provider does not stand in for safety moderation.

New root-origin director jobs use a room-wide durable bounded work queue, while speech
triggers stay episode-local. Their creation is atomic with the intervention
event, including the initial restart event. A root restart atomically moves
unfinished legacy root director jobs from the current episode into the durable
queue, without publishing their text; old completed jobs remain historical.
Legacy jobs in episodes already archived before this change are not migrated,
and legacy episode-local jobs are not automatically migrated at a UTC
rollover. This limitation does not apply to newly created durable jobs.
When a director job commits a scene change, its outcome stores the destination
event identity atomically with that event. Transient errors retain the root job
for retry. For social suggestions, the director marks the job as awaiting an
autonomous public response; it does not prescribe an agent action. The active
suggestion is supplied only to the selected agent's private perception. A
separate, budgeted assessment checks relevance before a validated public
response or physical change is associated with the job. Failed or unrelated
assessments leave it pending. The assessment is fallible, not proof of intent.
Independently ready jobs may proceed while another awaits a social response or
a retry, so one suggestion cannot indefinitely block later suggestions. A full
follow-through queue applies backpressure instead of dropping work.
While full, the worker continues scheduling agent responses so that social
jobs can finish and make room. Cost accounting is an estimate held in process
memory and resets on process restart; the fake assessor only supports its
deterministic physical changes and cannot verify general social responses.
