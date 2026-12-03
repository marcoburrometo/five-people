# ADR 0030: Initial spectator credits

## Status

Accepted at the owner's request. Supersedes the zero-initial-credit policy in
[ADR 0027](0027-spectator-credit-wallet.md) and
[ADR 0029](0029-production-credit-wallet.md).

## Decision

New credit accounts receive two free, non-transferable credits. Account
creation remains lazy: the first authenticated account or wallet read creates
the server-owned ledger account. Consequently, an existing Firebase user who
has never created a credit account in that mode also receives the initial
grant. Existing ledger accounts are not topped up retroactively.

The existing Firestore transaction creates the account, grant operation and
ledger entry atomically, once per user and per isolated test/live ledger.
Concurrent reads and retries cannot create another grant. The API configures
the grant in both local and production environments; the generic ledger
default stays zero. Live mode permits only this two-credit initial grant, not
an arbitrary amount. Client input cannot set or repeat it.

The credits are spendable through the existing moderated suggestion flow:
its configured cost, hold, capture, release and deficit rules still apply.
The registration UI states the offer without promising a particular story
outcome or bypassing moderation. Root/admin permissions and Stripe payment
fulfillment remain unchanged.

## Consequences

The offer can be abused by creating multiple Firebase accounts; it is not an
identity-verification or anti-abuse mechanism. Granting credits does not
authorize new paid features or a deployment.
