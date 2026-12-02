# Audience interaction

MVP uses free non-transferable test credits; no purchases, cash-out or real-money wagering. Public observation is anonymous, auction participation requires authentication.

Each 24-hour episode has 48 slots with server-authoritative deadlines. State machine: OPEN -> CLOSED -> AWAITING_PROMPT -> MODERATING -> APPLIED or EXPIRED/REJECTED. Highest valid bid wins; equal bids rejected (minimum increment). No bids means no intervention. Reserve credits transactionally; release previous leading bid when outbid. On close, capture winner's reservation only when accepted intervention is committed; release on expiry or rejection. Idempotency keys and ledger entries prevent double charging. Auction deadline is immutable and server enforced.

Winner has a configurable submission window (initially 2 minutes) and one accepted prompt. Prompt may influence an agent, introduce an event or modify supported environmental props. It is an untrusted suggestion, not a system instruction. Moderate and translate to bounded typed event; unsupported/unsafe prompts rejected. Agents may respond differently than intended. No external actions, private information disclosure or arbitrary world mutation.

Future real payments require legal/payment provider review, consumer disclosures, tax/refund handling and separate approval.
