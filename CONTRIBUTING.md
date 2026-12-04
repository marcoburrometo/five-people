# Contributing

Thanks for your interest in Five People. Contributions are welcome for the
simulation, contracts, renderer, documentation and tests.

## Before opening a pull request

- Keep changes focused and explain the user-visible or technical reason.
- Add or update tests for behavior changes; preserve deterministic simulation
  and replay behavior.
- Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`. Changes to
  Firebase behavior should also run `pnpm test:emulator`.
- Do not include credentials, private user data, unpublished agent memories,
  copied game assets, or content whose redistribution rights are unclear.
- Do not add a new real-money flow or deploy to a public environment without
  explicit project approval.

By submitting a contribution for inclusion, you submit it under the Apache
License 2.0, unless you clearly state otherwise. This is not a request to
relicense material you do not own or have permission to contribute.
