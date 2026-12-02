# Coding agent instructions

Read README.md and docs before implementing. Follow the issue's scope and acceptance criteria. Discuss architecture changes in an ADR before implementation.

- TypeScript strict mode, pnpm workspaces, Turborepo. Prefer small typed modules and Zod runtime contracts.
- Simulation is server-authoritative; rendering must never call LLMs or change world state.
- Keep agent memories isolated; public snapshots must not expose secrets, prompts or credentials.
- LLM output is untrusted: validate against action schemas and world rules. Never execute arbitrary code or allow external tools from viewer prompts.
- Use dependency injection for clock, persistence, random seed and LLM provider; deterministic fake provider for tests.
- Event IDs, monotonic sequence, idempotency, durable checkpoints; replay recorded events without LLM calls.
- Tests: unit, integration, and relevant E2E; lint, typecheck, test and build in CI.
- No paid auctions, real-money functionality or public deployment without explicit product approval.
- Never commit secrets, copyrighted game assets, or personal data. Use original/licensed assets.
- Keep PRs small, document changes, add tests and update contracts together.
