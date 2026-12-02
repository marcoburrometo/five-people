# ADR 0006: Firebase authentication and virtual credit ledger

## Status

Accepted

## Context

The public room is anonymous and read-only, while future auction commands must
belong to an authenticated spectator. The repository already has Firebase
Auth and Firestore Admin SDK dependencies, a local Auth emulator profile, and
server-only Firestore rules. There is no account or credit persistence yet.

Credit changes must remain correct under retries and concurrent requests.
Credits are free, non-transferable, and must never become negative. Real-money
payments and production Firebase provisioning are out of scope.

## Decision

Use Firebase email/password authentication in the web client. The API accepts
Firebase ID tokens in bearer headers and verifies them with the Admin SDK;
client-provided user IDs are never trusted. Public room reads stay anonymous.

On the first authenticated account read, create the account and issue a single
grant of 1,000 free credits in one Firestore transaction (removed by
[ADR 0027](0027-spectator-credit-wallet.md): new accounts start at 0). Keep account balances,
reservations, idempotency records, and an append-only ledger in server-owned
Firestore documents. The client cannot read or write these documents directly.

Each credit command has an idempotency key. A hold moves credits from available
to reserved, a release returns reserved credits to available, and a capture
removes reserved credits from circulation. The account document is read and
updated in the same Firestore transaction as the reservation, operation record,
and ledger entry. Reusing an idempotency key with different command data fails
rather than applying a second mutation.

Enable the Auth emulator alongside Firestore only in the dedicated local live
room emulator profile. Its project ID remains restricted to `demo-*`, all
emulator endpoints bind to loopback, and the live room continues to use its
separate Firestore emulator project. No production resources or credentials
are provisioned.

## Consequences

Concurrent balance changes serialize on the account document, while operation
records make client retries safe. A credit capture is a one-way spend and has
no cash value or transfer path. Auction scheduling, bid selection, prompt
moderation, and deployment remain separate work.
