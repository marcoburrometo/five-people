# ADR 0035: Guaranteed supported suggestions

## Status

Implemented for supported, validated plans, including compound plans and the
root/admin initial-setup view. Interpretation and moderation remain fallible,
and unavailable or unsupported requests cannot be guaranteed to succeed.
This ADR does not authorize deployment.

## Context

Audience suggestions are moderated and queued, but social suggestions are
currently cues for independent character decisions. A recorded suggestion or
related dialogue does not establish that a requested interaction occurred.
The current office premise also gives characters launch, software-quality and
budget concerns, which can dominate their conversation.

The requested product behavior is to make supported, valid suggestions
authoritative for all submitters, rather than relying on a character choosing
to comply. A root or administrator should also be able to inspect the initial
restart suggestion and the episode's initial scenario and character setup,
including private goals and secrets.

## Decision

- Interpret each moderated suggestion as untrusted data into a bounded,
  typed plan of supported scene changes and character actions. Validate the
  complete plan and its relationship to the original request; do not execute
  text as code or expose tools to the model. Ambiguous or unsupported requests
  must not be presented as fulfilled.
- Execute supported actions through the authoritative world engine and record
  their actual events, including any necessary valid movement before an
  interaction. A requested kiss is complete only when the requested actor and
  target have a committed `INTERACT` event with `interaction: kiss`. Speech
  about the kiss or an unrelated action is not completion.
- Persist plan progress and associate the final required event with the
  suggestion transactionally. Retry transient provider, lease, pause and
  storage failures without duplicating effects; preserve fencing, ordered
  sequences, idempotency, checkpoints and replay without model calls. If the
  current world makes a request impossible, report that explicitly rather
  than claim success. Handle compound requests without reporting a partial
  result as complete.
- Retain the current credit policy: credits are captured when a queued
  suggestion is applied to the story, even if its requested outcome later
  proves unsupported or impossible. Preserve existing release behavior for
  discarded queue entries. Make this distinction clear to spectators.
- Add a separate authenticated, no-store root/admin view of the current
  episode's actual initial setup and optional restart suggestion. Use the
  persisted initial checkpoint and restart event, not the current private
  memories or a reconstructed current state. Preserve the existing local-root
  and production-admin authorization boundaries. This data must never enter
  public snapshots, public events, replay, diagnostics or other agents'
  contexts. Report unavailable historical data rather than inventing it.
- Update product copy and contracts to distinguish queued, executing,
  completed, unsupported and retrying outcomes. Existing recorded episodes
  and their replay semantics remain unchanged.
- The live recent-response list includes only suggestions originating in the
  current episode; the pending queue remains global across episode boundaries.

## Limitations

Moderation, natural-language interpretation and semantic relevance assessment
are fallible. A guarantee cannot cover arbitrary text, an unavailable model,
an indefinitely paused simulation, unavailable infrastructure or actions
outside the world's supported rules. A completed outcome must be based on
recorded validated consequences, not on model assertions alone.

The planner receives the authoritative JSON output schema. A schema-invalid
proposal or relevance assessment is retried once within the existing budget;
if still invalid, the job remains eligible for its normal delayed retry.
Root diagnostics identify the failing stage and safe schema issue paths. They
show only a bounded output structure with untrusted values and unknown field
names redacted; suggestions, private context and raw provider output are not
included.
Terminal diagnostics include the queue sequence, episode, and a safe failure
stage for unsupported or impossible plans. They do not include suggestion
text, private state, or untrusted validation error messages.
Planner-declared unsupported categories and redacted schema issue paths are
available to authenticated administrators. The planner's category is a model
report, not a verified cause. Director job IDs are displayed separately from
submission queue IDs. The panel retains at most 200 entries per process and is
not a durable or complete cross-worker log.

If a proposed plan fails world-rule preflight, ask the planner once to produce
another complete plan using the same snapshot and a generic validation
failure notice. The replacement is subject to the same schema, moderation,
world-rule and relevance checks. If it also fails preflight, report the
request as impossible; no partial consequences are committed. Provider and
budget failures retain their normal retry behavior.

This changes character autonomy and the interpretation of audience
interventions. It does not authorize deployment or changes to payment policy.
