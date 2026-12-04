# ADR 0040: Reviewed public cast profiles

## Status

Accepted for implementation. This ADR does not authorize deployment.

## Context

Generated casts have private roles and traits but no public character history.
The existing allowlist can leave the cast view empty. Arbitrary generated
text cannot be assumed to exclude private story information.

## Decision

- Allow an administrator or local root to review and publish a separate public
  role, traits and history for each character. Drafts are not public until
  explicitly approved. Validate, moderate and reject known private content and
  credentials before publication; human review is required for semantic leaks.
- New generated setups may include a private history draft for review. On
  demand, generate replacement profiles from public episode information only,
  without private goals, secrets, prompts or memories. Existing episodes can
  use the same process. Operators can edit drafts before publication.
- Store approved profiles separately by episode, fence publication against
  episode changes, and use them in both live and replay snapshots. No rendering
  or replay model calls occur. Keep the existing safe fallback for profiles
  that have not been approved.

## Consequences

Unreviewed profiles remain unavailable or limited. Administrators must avoid
paraphrasing private facts; automated checks cannot ensure semantic privacy.
