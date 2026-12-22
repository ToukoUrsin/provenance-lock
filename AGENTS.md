# AGENTS.md

How to build, test and run Provenance Lock (for people and coding agents).

- Toolchain: Rust stable with `wasm32v1-none`, Stellar CLI 30.0.1, Node 22.12+. No secrets are needed to build or test.
- `npm install` once (Node packages for the CLI, scripts and web).
- `npm run demo`: the whole demo with your own testnet keys (Friendbot) on http://localhost:8080. Needs Node only; keys stay in `deploy/local.json` (git-ignored). `-- --fresh` starts over.
- `make test`: builds every contract to `target/wasm32v1-none/release/` and runs all Rust tests. The fleet tests include the built wasm, so always build first (the Makefile does).
- `make measure`: re-runs the real-bundle and on-chain cost tests in release mode and writes `numbers.json`. Every number in the README and on the site comes from that file.
- Testnet: `node scripts/deploy-testnet.mjs --members 200` creates and funds keys (Friendbot), deploys verifier + fleet + members and writes `deploy/testnet.json` (public) and `deploy/keys.testnet.json` (git-ignored). `node scripts/attacks.mjs` runs the demo's four attacks; `node scripts/tx-error.mjs HASH` shows why a transaction failed.
- Web: `cd web && npx vite build`, then `ADMIN_SECRET=... GUARDIAN_SECRET=... node web/server.mjs` (port 8080). Without the two secrets the site is read-only.
- Lock a deployed contract: `npx provenance-lock help`. Try it with `npx provenance-lock practice` (testnet, no variables needed). `npm test` runs the command line's own tests. `node scripts/lock-live-code.mjs --local` runs the lock on the code of the four named mainnet contracts; it needs `docker run -d -p 8000:8000 stellar/quickstart --local`.
- Testnet entries expire: `node scripts/ttl.mjs` lists what the demo needs and how long it lives, `--extend 30` extends it.
- Mainnet, read-only: `node scripts/exposure.mjs [C...]` answers who can replace a contract's code by simulation (`packages/cli/src/who.mjs`; also the site's `/api/check`).
- Fixtures: `GITHUB_TOKEN=... node scripts/fetch-bundles.mjs` rebuilds `fixtures/` from GitHub.
- Error codes: `crates/provenance-lock/src/lib.rs` (`LockError`), mirrored in `packages/cli/src/soroban.mjs` (`ERRORS`).
