# ADR 0042: Reviewed public cast details

## Status

Accepted for implementation. This ADR does not authorize deployment.

## Context

Spectators need the scenario, initial plot and character details. Generated
plots and profiles require review before publication because generated text
can contain private story data. Existing published profiles do not include
age or a public-facing goal.

## Decision

- Keep the review and publication safeguards from ADRs 0039 and 0040. Make
  their status and controls easier for administrators to find.
- Allow an optional reviewed age and separately written public goal in cast
  profiles. Do not copy private goals, secrets, prompts, memories or
  credentials into the public profile. Screen and moderate the new text like
  the existing profile fields.
- Preserve existing profiles and episodes without these optional fields;
  operators may edit and republish them. Public snapshots and replay use the
  approved per-episode data without model calls.

## Consequences

The initial plot and richer profiles remain unpublished until reviewed.
Automated checks cannot prove semantic privacy; reviewers remain responsible
for excluding paraphrased private facts.
