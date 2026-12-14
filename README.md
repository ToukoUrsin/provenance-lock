# Provenance Lock

**A stolen admin key can no longer change the code of your Soroban contract.** A contract (or a whole CAP-85 fleet) protected by Provenance Lock only switches to wasm that GitHub Actions built from a tagged release of *your* repository, and the contract checks GitHub's Sigstore proof itself, on-chain.

Live demo: **https://hk-stellar-hacks-full-orb.fly.dev** — 200 testnet contracts, real transactions, no wallet needed.

## Why

On 16 October 2024 Radiant Capital lost about $50 million. Weeks earlier a developer had received a Telegram message from a "trusted former contractor" with a zipped PDF; malware on three developers' machines then showed harmless transactions while malicious ones were signed in the background, and the attacker took control of the contracts ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/), [Cointelegraph](https://cointelegraph.com/news/radiant-capital-north-korean-impersonated-ex-contractor-50-million-hack)).

Keys get stolen. On Stellar, whoever holds a contract's admin key can call `update_current_contract_wasm` and replace its code with anything. Provenance Lock adds a second requirement the thief cannot meet from a laptop: **the new wasm must come with a GitHub Actions build attestation from the right repository, ref and workflow, recorded in Sigstore's public Rekor log, for a newer release.**

## Measured

From [numbers.json](numbers.json) (`make measure`, measured 2026-12-14):

| | |
|---|---|
| Real GitHub attestations of Soroban release wasms that verify on-chain | **374 of 374**, from 55 repositories (every public one we found; 13 timestamp-only bundles without a Rekor proof were skipped) |
| Same attestation, swapped wasm (a laptop build) | refused 374 of 374 |
| Genuine attestation from another repository | refused 374 of 374 |
| Look-alike certificate: a real one with the attacker's key, statement re-signed | refused 374 of 374 |
| Real certificate with its repository id rewritten | refused 374 of 374 |
| One flipped byte in any signed field (cert, statement, signature, log entry, checkpoint, proof) | **47,119 of 47,119** refused |
| Cost of one check in the compiled verifier under Soroban metering | median 48.9M CPU instructions = **12.2%** of the 400M per-transaction limit (max 13.1%) |
| Attested Soroban wasms already deployed on mainnet | **71** of 203 |

The baseline today is an admin-key-only upgrade: it accepts every one of those swapped, foreign and forged builds.

## Try it (the live demo)

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CCDIY6E3G3HM3HDMBWVBQUZUBURT6V475XR2NYXFEYSWFSSEJOTYHDLR), [verifier](https://stellar.expert/explorer/testnet/contract/CDNX7FIXJQCJZM42KEBWS3AIORWMNWV2SP77NJXAL7AVSN65PB6HXW5I), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [f6d54ce2…](https://stellar.expert/explorer/testnet/tx/f6d54ce2bc053acfa962229b346db7786037a111fcfc426632c53fce2070aeea) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [d2dd3324…](https://stellar.expert/explorer/testnet/tx/d2dd33243373faf6bb1e69cdc1a174755c0d2d5f59a85be34d7c310173288823) |
| Borrow a real proof | Reflector's real attestation for its mainnet oracle wasm | failed, `#3` WrongRepo [68e87d4a…](https://stellar.expert/explorer/testnet/tx/68e87d4a7c5ad285155653be052fc93e4cc8b566eea32143babc5d6d93547206) |
| Roll back to v1.0.0 | the genuine, older release | failed, `#10` Downgrade [f95fb01a…](https://stellar.expert/explorer/testnet/tx/f95fb01a628bacbfa27bf1e3f92b09f07187bd765105d7f09fb26bbe1c00798d) |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public; the guardian cancels it [2600d23d…](https://stellar.expert/explorer/testnet/tx/2600d23d95e14d0f83726ce5f2a1b8ac583cf2c07d20b29153b80bd97ee2677c), [0bceada5…](https://stellar.expert/explorer/testnet/tx/0bceada50d3b02184c8a5356f273aba68348a0b1e0d47ada998bee58e0c1f912) |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) | one transaction, all 200 contracts run the new code |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site runs the deployed verifier (as a simulation, no fee) on any public GitHub release you name.

## Who it is for

Any team whose contract has an admin who can upgrade it: protocols, oracles, stablecoin and RWA issuers, vaults. 71 builds that GitHub Actions attested already run on mainnet, from 24 repositories, so these teams could add the lock without touching their release process: [redstone-finance/redstone-public-contracts](https://github.com/redstone-finance/redstone-public-contracts), [pointgroup-labs/alula](https://github.com/pointgroup-labs/alula), [0xDanomite/alloy-stellar](https://github.com/0xDanomite/alloy-stellar), [FredericRezeau/xray-games](https://github.com/FredericRezeau/xray-games), [rajdeep-singha/sXLM](https://github.com/rajdeep-singha/sXLM), [BLNT-Protocol/blnt-contracts-v3](https://github.com/BLNT-Protocol/blnt-contracts-v3), [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), [Consulting-Manao/chimpdao-contracts](https://github.com/Consulting-Manao/chimpdao-contracts), [skyhitz/hitz-gravity](https://github.com/skyhitz/hitz-gravity), [CometDEX/comet-contracts-v1](https://github.com/CometDEX/comet-contracts-v1) and 14 more (full list in [numbers.json](numbers.json), `census.live`). New teams can start from [examples/release.yml](examples/release.yml).

## Use it in your contract

```rust
pub fn upgrade(env: Env, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
    admin(&env).require_auth();
    provenance_lock::require_attested_upgrade(&env, &verifier(&env), &policy(&env), &wasm_hash, &bundle)
}
```

[contracts/locked-counter](contracts/locked-counter/src/lib.rs) is a complete example. The policy pins:

- `issuer`: `https://token.actions.githubusercontent.com`
- `repo_id`: GitHub's numeric repository id (survives renames and transfers)
- `ref_prefix`: e.g. `refs/tags/v` (release tags only; versions must increase)
- `workflow_prefix`: e.g. `https://github.com/OWNER/REPO/.github/workflows/release.yml@refs/tags/v` (optional)
- `runner_env`: `github-hosted` to refuse self-hosted runners (optional)
- `rekor_key`: Rekor's public key
- `ct_log_key`, `fulcio_key_hash`: Sigstore's Certificate Transparency log key and the Fulcio intermediate's key hash (all three from Sigstore's [trusted_root.json](https://github.com/sigstore/root-signing/blob/main/targets/trusted_root.json); [packages/cli/src/trust.mjs](packages/cli/src/trust.mjs) reads them)

To ship: tag a release, let your workflow run `actions/attest-build-provenance` on the wasm, then

```sh
STELLAR_SECRET=S... node packages/cli/bin/provenance-lock.mjs upgrade --contract C... --repo OWNER/REPO --tag v1.2.0 --asset my_contract.wasm
```

The CLI downloads the release asset, fetches GitHub's attestation for its sha256, uploads the wasm if the network lacks it and calls `upgrade`.

## How it works

```
GitHub Actions ──► Fulcio cert (repo id, ref, workflow, commit) ──► DSSE-signed in-toto statement (wasm sha256)
                                      │
                                      └──► Rekor log entry ──► inclusion proof ──► signed checkpoint
                                                                                        │
admin.require_auth()  +  verifier.verify(policy, wasm_hash, bundle)  ◄──────────────────┘
        └─► fleet: env.executable_refs().set("fleet", wasm_hash)   (CAP-85: every member switches)
        └─► single contract: update_current_contract_wasm(wasm_hash)
```

The shared [verifier](contracts/verifier/src/lib.rs) runs [lock-core](crates/lock-core/src/verify.rs) with Soroban's SHA-256 and secp256r1 host functions:

1. **A real Fulcio certificate.** The leaf certificate carries a Signed Certificate Timestamp from Sigstore's CT log, and a CT log only accepts certificates that chain to an accepted root (RFC 6962). The verifier rebuilds the precertificate the log signed (the TBS without the SCT extension, plus the Fulcio intermediate's key hash) and checks the log's P-256 signature. That proves Fulcio issued this exact certificate, at the cost of one host signature check instead of a P-384 chain check in wasm. A self-signed look-alike fails here.
2. **Who built it.** Reads the Sigstore extensions 1.3.6.1.4.1.57264.1.8 (issuer), .9 (workflow), .11 (runner), .13 (commit), .14 (ref), .15 (repo id) and compares them with the policy.
3. **What was built.** Parses the in-toto statement (real JSON, not substring search): `_type` Statement v1, `predicateType` SLSA provenance v1, a subject whose sha256 equals the wasm hash.
4. **Signed by that certificate.** DSSE pre-authentication encoding, ECDSA P-256 (high-S signatures folded to low-S, which the host requires).
5. **Logged publicly.** The Rekor dsse entry must name this payload hash, this signature and this certificate (PEM decoded and compared byte for byte).
6. **Really in the log.** RFC 9162 inclusion proof from that entry to the checkpoint root.
7. **Checkpoint signed by Rekor.** Tree size and root must match, the signer name and key hint must match the pinned key, and the P-256 signature must verify.

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Its constructor already requires an attested first release, so every code the fleet ever runs is an attested build. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes are timelocked (`propose_policy` → wait `delay` ledgers → `apply_policy`), and a guardian can `cancel_policy`, so a stolen admin key cannot quietly repoint the lock at the thief's repository.

## How to run

Needs Rust with the `wasm32v1-none` target, Stellar CLI 30.0.1 and Node 22.12+.

```sh
npm install
make test          # builds the contracts, runs all Rust tests (fleet logic, 374 real bundles, on-chain cost)
make measure       # regenerates numbers.json (needs network for the mainnet census)
node scripts/deploy-testnet.mjs --members 200   # your own fleet on testnet (Friendbot-funded keys in deploy/keys.testnet.json)
node scripts/attacks.mjs                        # the four attacks against it
cd web && npx vite build && cd .. && ADMIN_SECRET=... GUARDIAN_SECRET=... node web/server.mjs   # the demo site on :8080
```

`scripts/fetch-bundles.mjs` rebuilds `fixtures/` from GitHub (set `GITHUB_TOKEN`; code search needs it).

| Path | What |
|---|---|
| `crates/lock-core` | no_std verification (DER, JSON, base64, Merkle, checks); unit tests + the real-bundle test |
| `crates/provenance-lock` | Soroban types, `VerifierClient`, `require_attested_upgrade` |
| `contracts/verifier` | the shared verifier contract; on-chain cost test |
| `contracts/fleet` | CAP-85 fleet owner with timelocked policy; logic tests |
| `contracts/locked-counter` | an ordinary upgradeable contract using the one-line lock |
| `contracts/demo-backdoor` | the attacker's laptop build used by the demo |
| `packages/cli` | bundle packing, GitHub and Stellar RPC helpers, the `provenance-lock` CLI, the demo actions |
| `web` | the demo site (React + a small Node API) |
| `fixtures` | 374 real attestations and the Sigstore trust roots (trust.json) |

## What is real, and the limits

- Everything on the site is live testnet state and real transactions; the attestations are real GitHub/Sigstore bundles. Nothing is simulated.
- The demo fleet's releases are built on a **self-hosted** runner (this GitHub account cannot start hosted runners); the certificate says so (`runner: self-hosted`) and a policy can require `github-hosted`.
- Trust roots: GitHub's OIDC issuer, Fulcio (through its Certificate Transparency log) and Rekor. The Fulcio P-384 signature itself is not re-checked (no Soroban host function for P-384); the CT log's timestamp proves the issuance instead, as Sigstore clients do. Key rotation means a policy update, through the same timelock.
- On-chain, a failed P-256 check stops the transaction with a host error (`Error(Crypto, InvalidInput)`) rather than a contract error code; the off-chain tests report it as `NotFromFulcio`.
- What it does not stop: malicious code merged and released through your own repository and workflow. Branch protection and required reviews still matter; the timelock and guardian give watchers a window.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the server; the page never shows them.

Built by Touko Ursin with AI agents (Claude). MIT licence.
