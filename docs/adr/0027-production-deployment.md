# ADR 0027: Production deployment

## Status

Accepted as the direction for implementation, subject to the open launch
decisions below. This ADR does not authorize deployment, public access, live
payments, or changes to the existing Firebase project.

## Context

Five People is a Vite web application and a server-authoritative simulation.
The local API currently runs the gateway and worker in one process, binds to
loopback, and requires Firebase demo emulators. Its viewer presence is
process-local. Stripe suggestions are explicitly limited to test mode and
local use. These safeguards cannot simply be removed for production.

The proposed launch is public and intended for a global audience. The
simulation should pause when there are no viewers. The existing production
Firestore default database is in the `eur3` multi-region. A billing alert and
daily backup schedule have been configured; alert budgets are not spending
caps, and recovery must still be tested.

The project owner has chosen to proceed without a separate staging project.
This increases the risk of production configuration and data changes.
Emulator-based tests cannot fully validate managed services, quotas, network
behavior, IAM, or production billing.

## Architecture

- Serve the Vite build on Firebase Hosting and its CDN. Do not migrate to
  Next.js or Firebase App Hosting solely for deployment.
- Run the API and WebSocket gateway on Cloud Run, separate from the simulation
  worker. Configure a production API origin for the web client; its current
  relative URLs and local Vite proxy are not production routing. The selected
  initial region is `europe-west1`. Prefer source-based deployment without
  maintaining Dockerfiles; Cloud Run still runs a built container image.
- Run the worker as a separate continuously allocated Cloud Run service,
  subject to a deployment proof that it can acquire CPU, recover from
  termination, and maintain availability when no request is active. Minimum
  instances and instance-based billing do not guarantee an immortal process.
  If this cannot be demonstrated, choose another managed worker runtime before
  launch.
- Use the existing Firestore database and Firebase Auth with least-privilege
  service identities. Keep public projections separate from private state,
  memories, prompts, credentials, and payment records. Audit the deployed
  rules and indexes before making changes.
- Keep Stripe Checkout and webhook processing in the API. Use managed secrets
  and distinct credentials for each environment and integration. Paid
  suggestions remain disabled until a separate live-payment approval.

## Simulation and audience

Keep one logical writer per episode through durable renewable leases and
fencing. A replacement worker restores checkpoints and recorded events without
calling an LLM for replay. Restarts, rollovers, duplicate deliveries, and
in-flight results must not duplicate or commit stale world changes.

Replace process-local presence with shared, expiring viewer presence that
works across gateway instances and failures. The worker must fail closed when
presence cannot be verified. The design must fence in-flight work after the
last viewer leaves or presence expires; transactions must validate the current
gate and revision before committing. Presence expiry and heartbeat frequency
must be chosen and load-tested, including their Firestore cost. Manual pause
remains independent from audience presence.

An emulator-only split-process experiment may use a bounded map of gateway
presence leases in the Firestore control document, renewed every 10 seconds
and expiring after 45 seconds. The map and control revision are checked in
the same transactions as worker leases and commits; an expired or empty map
must deny work. A return after an expired or empty audience must invalidate
the old revision. Local single-process and shared-presence modes must not
operate against the same room. This protocol is not yet a production
scalability decision: a single control document may become a contention
bottleneck and must be tested before launch. The experiment caps the map at
1,000 active gateway leases, not viewers. Its expiry checks use process
clocks, and a lease may expire between a transaction's time check and commit.
Clock skew and this timing window prevent treating the experiment as a
strict production pause or fencing guarantee. Resolve and test these cases,
including delayed transactions and gateway failures, before production use.
The split worker may opt in to the existing Gemini provider against the local
emulators; gateways remain offline and Stripe is disabled. This does not
enable a production runtime or change the launch gates below.

WebSocket connections must reconnect and resume from a durable cursor after
timeouts, deployments, and instance changes. Cloud Run request timeouts apply
to WebSockets. The local gateway now shares paginated Firestore reads across
its clients, but each gateway still polls independently. Benchmark this
approach and select a suitable multi-instance fan-out mechanism before
production. An explicit load test, rather than autoscaling alone, determines
the supported audience.

## Security, safety, and cost controls

- Keep local-only root endpoints disabled in production. Separately implement
  administrative pause and resume, episode restart, moderated suggestions,
  and operational diagnostics using verified Firebase ID tokens and a
  manually assigned administrator custom claim. Protect claim assignment,
  verify authorization on the server, and audit privileged operations. Never
  weaken the local emulator guards or expose private state in diagnostics.
- Verify API authentication and authorization on the server, restrict
  cross-origin access to intended origins, and protect public endpoints from
  abuse. Validate LLM output and apply world rules before committing.
- Add production moderation for public generated content and suggestions,
  including a fail-closed response and operational handling when moderation
  is unavailable. Public snapshots and logs must not expose private agent
  context or secrets.
- Use managed secret storage, separate runtime identities, and restricted
  Stripe keys where supported. Do not ship secret values to the browser or
  commit them to the repository.
- Add shared, durable AI budget accounting and provider quotas, with alerts
  for spend, latency, failures, event lag, queue backlog, and unavailable
  workers. Account for calls already in flight and provider charges outside
  Google Cloud. The initial proposed AI budget is EUR 20 per day. Use
  explicitly configured pricing and currency conversion where needed; do
  not treat euros as dollars. Alerts and estimated budgets alone are not
  hard spending caps. Do not enable real model calls before the budget and
  moderation controls are implemented and configured. The selected model is
  `gemini-3.1-flash-lite` for simulation and moderation, subject to safety
  evaluation and availability.
- Test Firestore backup restoration, document recovery and rollback, and
  retain durable event and payment records according to an approved policy.

## Payment launch gate

The local Stripe integration is a starting point, not a production payment
implementation. Keep live payments off until all of the following are
reviewed and tested:

- Hosted Checkout, immutable purchase binding, raw-body signature
  verification, payment status checks, and durable idempotent fulfillment.
  Handle asynchronous success and failure, expiration, and webhook retries.
- Reconciliation of paid but unfulfilled suggestions, queue backpressure,
  refunds, disputes, and an operator recovery process. A redirect is never
  proof of payment, and a suggestion is not guaranteed to be obeyed.
- Production moderation, abuse controls, price and currency, consumer
  disclosures, privacy, tax, and legal review for supported launch markets.
  Global availability is not assumed to be compliant in every jurisdiction.
- Separate sandbox and live Stripe configuration and webhook secrets. Test
  payment flows locally against emulators and injected providers; do not
  treat test transactions as live purchases or contaminate production data.
- Explicit product approval before any real-money functionality is enabled.

## Delivery and verification

1. Implement against the agreed architecture while resolving the open
   decisions before their respective launch gates.
2. Introduce production configuration and separate API and worker entry
   points while preserving guarded local development. Implement shared
   presence, recovery, authorization, safety, and cost controls.
3. Validate with unit, integration, emulator-backed, and relevant end-to-end
   tests, including concurrent gateways, worker crashes and fencing,
   reconnects, expired presence, and public/private data separation.
4. Prepare infrastructure and deployment automation with least privilege.
   Review database rules and indexes before deploying; rehearse rollback and
   restore. CI must continue to run lint, typecheck, tests, and build.
5. Test managed-service behavior and load in a restricted production
   deployment with paid features disabled, using controlled non-sensitive
   data and explicit cleanup and rollback procedures. An unlisted URL alone
   is not access control. Obtain approval before public exposure.
6. Complete the separate Stripe launch gate and obtain approval before
   enabling live payments.

## Open decisions

- Worker runtime validation, redundancy,
  failover timing, and operational ownership.
- Presence protocol, heartbeat and expiry intervals, fan-out technology, and
  measurable concurrency, latency, recovery, and cost thresholds.
- Production authentication providers, administrative access, rate limits,
  retention, moderation policy, and incident response.
- Production domain and routing, including HTTPS, WebSocket origin checks,
  CORS, and browser Firebase configuration.
- Initial market eligibility, seller country, price, currency, tax and refund
  policy, and Stripe account readiness.
- Monthly infrastructure budget, provider quotas, AI pricing and currency
  conversion, backup retention, and recovery objectives.

## Consequences

Firebase Hosting is simpler for the current static web build, while Cloud Run
provides independently deployable API and worker services. Multiple services,
shared presence, moderation, and observability introduce operational cost and
complexity. Running directly against production without staging leaves
residual risk even after local tests and restricted verification. Existing
local-only ADRs and safeguards remain in force until deliberately superseded
by an accepted production design and implementation.

The web client can be built with `VITE_LIVE_ENV=production`,
`VITE_LIVE_FIREBASE_PROJECT_ID`, `VITE_LIVE_FIREBASE_API_KEY`,
`VITE_LIVE_FIREBASE_AUTH_DOMAIN`, `VITE_LIVE_FIREBASE_APP_ID`, and
`VITE_LIVE_API_ORIGIN`. These Firebase web configuration values and API
origin are public browser configuration, not server secrets. The API origin
must use HTTPS. Without the production setting, the local demo project,
emulator and Vite proxy remain in use. This configuration alone does not make
the current API production-ready.
