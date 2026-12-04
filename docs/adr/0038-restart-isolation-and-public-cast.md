# ADR 0038: Restart isolation and generated cast details

## Status

Accepted for implementation. This ADR does not authorize deployment.

## Context

Generated cast setups contain private goals, secrets and the initial story
prompt. They currently have no public character details. Unfinished suggestion
work also survives an administrator restart, allowing an earlier episode's
suggestions to affect a deliberately new story.

## Decision

- On an explicit root or administrator restart, atomically discard suggestions
  still waiting in the submission queue and unfinished follow-through jobs
  from earlier episodes. Fence in-flight workers. Keep past events and partial
  effects in their original episode; never claim discarded work completed.
  Preserve the existing credit policy: release reserved credits for discarded
  submissions that never entered a story, and do not refund credits already
  captured when a suggestion entered its original story. Idempotent retries
  must not discard suggestions submitted after the original restart.
- Use the existing discarded-queue and wallet settlement mechanisms rather
  than changing payment policy. An ordinary UTC rollover remains distinct from
  an explicit administrative restart.
- Expose only explicitly safe, bounded public character details from generated
  setups. Do not expose private goals, secrets, initial prompts, private
  memories or credentials. Public information must be available to replay
  from persisted state without new model calls.
- Make the initial-setup control easier to scan and explain restart and credit
  consequences before confirmation. The initial setup remains root/admin-only.

## Consequences

Discarded follow-through may have produced partial effects in an earlier story.
Automatic semantic detection cannot prove that arbitrary generated prose is
free of private information, so unrestricted generated setup text must not be
copied into public profiles. The existing per-account settlement process
releases reserved credits after the restart transaction records the discard.
