# Five People

**Five lives. One room. Endless possibilities.**

A public, continuously running AI reality show. Each 24-hour episode features exactly five autonomous fictional characters in a shared pixel-art environment. Every 30 minutes a registered viewer can win an auction to influence the story.

## MVP
- One globally shared live room; original 2D pixel-art visuals.
- Three scenario templates: office, family home, party (adult fictional cast initially).
- Five independent agent contexts with private memories, goals, relationships and bounded actions.
- Server-authoritative simulation; browser renders the shared event stream.
- 48 audience intervention slots per episode; free virtual credits initially.
- English dialogue, subtitles, episode timeline and moderation.

## Development
Start with the headless simulation proof of concept. See [architecture](docs/ARCHITECTURE.md), [simulation](docs/SIMULATION.md), [audience](docs/AUCTIONS.md) and [roadmap](docs/ROADMAP.md).

### Local setup

Requires Node.js 22 or newer and Corepack. From the repository root, enable pnpm and install the workspace:

```sh
corepack enable
pnpm install
```

Run the same checks as CI:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
