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
| One flipped byte in any signed field (cert, statement, signature, log entry, checkpoint, proof) | **47,119 of 47,119** refused |
| Cost of one check in the compiled verifier under Soroban metering | median 45.4M CPU instructions = **11.4%** of the 400M per-transaction limit (max 12.2%) |
| Attested Soroban wasms already deployed on mainnet (could be locked today) | **71** of 203 |

The baseline today is an admin-key-only upgrade: it accepts every one of those swapped and foreign builds.

## Try it (the live demo)

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CBRQRHW6GNWMEOGSUXXNDYYNASBCTWBC52NQQJHIIICWZQOAIVZYO2Q3), [verifier](https://stellar.expert/explorer/testnet/contract/CB4VETZGC25CVSKI43XSVWGFEPHDHRRVLMN2YH3FEDV43RHOYZ2RNTIB), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed tx, `Error(Contract, #5)` SubjectMismatch |
| Borrow a real proof | Reflector's real attestation for its mainnet oracle wasm | failed tx, `#3` WrongRepo |
| Roll back to v1.0.0 | the genuine, older release | failed tx, `#10` Downgrade |
| Change the rules | `propose_policy` pointing at another repo | accepted only as a *pending* change that waits 720 ledgers in public; the guardian cancels it |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) | one tx, all 200 contracts run the new code |

Refusals are submitted on purpose (not just simulated), so each is a failed transaction anyone can open on stellar.expert. Example transactions from the first run: backdoor [4f3d39f5…](https://stellar.expert/explorer/testnet/tx/4f3d39f59c794a0bffc165a161eaa848eb7b45af16859b958ead4f6b7ce51be4), real upgrade v1.0.0 → v1.1.0 [d4b2d712…](https://stellar.expert/explorer/testnet/tx/d4b2d7125dec0472d09212a9c64177e7ac7d817f1d579ba3757f5245e598486f).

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

1. **Who built it.** Walks the Fulcio leaf certificate (DER) for its P-256 key and the Sigstore extensions 1.3.6.1.4.1.57264.1.8 (issuer), .9 (workflow), .11 (runner), .13 (commit), .14 (ref), .15 (repo id), and compares them with the policy.
2. **What was built.** Parses the in-toto statement (real JSON, not substring search): `_type` Statement v1, `predicateType` SLSA provenance v1, a subject whose sha256 equals the wasm hash.
3. **Signed by that certificate.** DSSE pre-authentication encoding, ECDSA P-256 (high-S signatures folded to low-S, which the host requires).
4. **Logged publicly.** The Rekor dsse entry must name this payload hash, this signature and this certificate (PEM decoded and compared byte for byte).
5. **Really in the log.** RFC 9162 inclusion proof from that entry to the checkpoint root.
6. **Checkpoint signed by Rekor.** Tree size and root must match, the signer name and key hint must match the pinned key, and the P-256 signature must verify.

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes are timelocked (`propose_policy` → wait `delay` ledgers → `apply_policy`), and a guardian can `cancel_policy`, so a stolen admin key cannot quietly repoint the lock at the thief's repository.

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
| `fixtures` | 374 real attestations and Rekor's key |

## What is real, and the limits

- Everything on the site is live testnet state and real transactions; the attestations are real GitHub/Sigstore bundles. Nothing is simulated.
- The demo fleet's releases are built on a **self-hosted** runner (this GitHub account cannot start hosted runners); the certificate says so (`runner: self-hosted`) and a policy can require `github-hosted`.
- Trust roots: GitHub's OIDC issuer, Fulcio and Rekor's key. The Fulcio certificate chain (ECDSA P-384, no Soroban host function) is not re-verified on-chain; the Rekor log entry, which Rekor only accepts with a valid chain, is verified instead. Rekor key rotation means a policy update, through the same timelock.
- What it does not stop: malicious code merged and released through your own repository and workflow. Branch protection and required reviews still matter; the timelock and guardian give watchers a window.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the server; the page never shows them.

Built by Touko Ursin with AI agents (Claude). MIT licence.
