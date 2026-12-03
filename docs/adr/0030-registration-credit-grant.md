# ADR 0030: Initial spectator credits

## Status

Accepted at the owner's request. Supersedes the zero-initial-credit policy in
[ADR 0027](0027-spectator-credit-wallet.md) and
[ADR 0029](0029-production-credit-wallet.md).

## Decision

New eligible credit accounts receive two free, non-transferable credits. Account
creation remains lazy: the first authenticated account or wallet read creates
the server-owned ledger account. Consequently, an existing Firebase user who
has never created a credit account in that mode receives the initial grant if
eligible. Existing ledger accounts are not topped up retroactively.

The existing Firestore transaction creates the account, grant operation and
ledger entry atomically, once per user and per isolated test/live ledger.
Concurrent reads and retries cannot create another grant. The API configures
the grant in both local and production environments; the generic ledger
default stays zero. Live mode permits only this two-credit initial grant, not
an arbitrary amount. Client input cannot set or repeat it.

### Email eligibility amendment

The server checks the Firebase Auth account's current email before creating a
credit account. Addresses containing `+` before `@`, and accounts without a
usable email, do not receive the initial grant. This applies to every email
domain, not only Gmail. Firebase Auth lookup errors fail the account creation
instead of granting credits by default. Existing credit accounts are not
re-evaluated or changed. Registration, purchased credits and all wallet
operations remain available to ineligible accounts.

The lookup is performed before the ledger transaction and the eligibility
decision is used only if that transaction creates the account. The same
server-injected check applies whether account creation begins through the
account API, wallet API or payment processing. The registration UI discloses
the restriction. This simple filter does not detect Gmail dot aliases or
other ways of creating multiple accounts and does not establish mailbox
ownership.

The credits are spendable through the existing moderated suggestion flow:
its configured cost, hold, capture, release and deficit rules still apply.
The registration UI states the offer without promising a particular story
outcome or bypassing moderation. Root/admin permissions and Stripe payment
fulfillment remain unchanged.

## Consequences

The offer can be abused by creating multiple Firebase accounts; it is not an
identity-verification or anti-abuse mechanism. Granting credits does not
authorize new paid features or a deployment.
