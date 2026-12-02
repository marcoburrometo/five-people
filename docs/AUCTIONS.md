# Audience interaction

MVP uses free non-transferable test credits; no purchases, cash-out or real-money wagering. Public observation is anonymous, auction participation requires Firebase authentication. The local live room supports email/password registration and sign-in through its Auth emulator. The API verifies bearer ID tokens and derives the account owner from the verified token.

The first authenticated account read grants 1,000 credits exactly once. Available and reserved balances, reservation state, idempotency records, and an append-only ledger are stored in server-owned Firestore documents. Clients cannot read or write these documents directly. A hold reserves available credits, a release returns them, and a capture consumes reserved credits. These operations are atomic Firestore transactions; retries with the same idempotency key do not apply a second change, and conflicting reuse is rejected. This ledger is the foundation for auction commands; it does not itself run auctions.

Each 24-hour episode has 48 slots with server-authoritative deadlines. State machine: OPEN -> CLOSED -> AWAITING_PROMPT -> MODERATING -> APPLIED or EXPIRED/REJECTED. Highest valid bid wins; equal bids rejected (minimum increment). No bids means no intervention. Reserve credits transactionally; release previous leading bid when outbid. On close, capture winner's reservation only when accepted intervention is committed; release on expiry or rejection. Idempotency keys and ledger entries prevent double charging. Auction deadline is immutable and server enforced.

Winner has a configurable submission window (initially 2 minutes) and one accepted prompt. Prompt may influence an agent, introduce an event or modify supported environmental props. It is an untrusted suggestion, not a system instruction. Moderate and translate to bounded typed event; unsupported/unsafe prompts rejected. Agents may respond differently than intended. No external actions, private information disclosure or arbitrary world mutation.

Future real payments require legal/payment provider review, consumer disclosures, tax/refund handling and separate approval.
