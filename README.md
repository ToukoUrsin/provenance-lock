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
| Real GitHub attestations of Soroban release wasms that verify on-chain | **533 of 533**, from 66 repositories (every public build attestation we found; 13 timestamp-only bundles without a Rekor proof and 7 SBOM attestations were skipped) |
| Same attestation, swapped wasm (a laptop build) | refused 533 of 533 |
| Genuine attestation from another repository | refused 533 of 533 |
| Look-alike certificate: a real one with the attacker's key, statement re-signed | refused 533 of 533 |
| Real certificate with its repository id rewritten | refused 533 of 533 |
| One flipped byte in any signed field (cert, statement, signature, log entry, checkpoint, proof) | **67,140 of 67,140** refused |
| Cost of one check in the compiled verifier under Soroban metering | median 48.9M CPU instructions = **12.2%** of the 400M per-transaction limit (max 13.1%) |
| Attested Soroban wasms already deployed on mainnet | **94** of 313, from 31 repositories |

The baseline today is an admin-key-only upgrade: it accepts every one of those swapped, foreign and forged builds.

## Try it (the live demo)

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CAGLTLOHRG72I3R46TAURWTQANQOCWKEBYFQETDMMXSVQ6BBBV2EGO5Q), [verifier](https://stellar.expert/explorer/testnet/contract/CASP5CMRIQINYC4XJGW3AXSNIOUP32YIEQ5TCKSO3R5NXOD3SODMRLRW), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [8a368a91…](https://stellar.expert/explorer/testnet/tx/8a368a9119a56f387324565e697707bfc9b6cb70b552c4cc342553e94a8f7246) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [26a88c4e…](https://stellar.expert/explorer/testnet/tx/26a88c4ede16e738c523c406e374dd2ef7c8aa9e566285c31d4e84601d867cf7) |
| Borrow a real proof | Reflector's real attestation for its mainnet oracle wasm | failed, `#3` WrongRepo [c2a73461…](https://stellar.expert/explorer/testnet/tx/c2a73461a17351f9c6cf081aeaedacbc5b7a2d4d159ed86e6fd2f122fa435a8d) |
| Roll back to v1.0.0 | the genuine, older release | failed, `#10` Downgrade |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public; the guardian cancels it [1dc004d0…](https://stellar.expert/explorer/testnet/tx/1dc004d0fa7e70935e1bf04bb410483b8af8d7968ab63c49cf8b159652e21e1c), [231fb35d…](https://stellar.expert/explorer/testnet/tx/231fb35d7dd8478da5f4b0009aef293a0c67f2c146238de05dadefc0f1c7a77f) |
| Push a release from a hacked laptop | v99.0.0, tagged on an unmerged branch and really built and attested by GitHub | staged for 2 ledgers; the guardian bot sees the commit is not on main and vetoes it |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) | staged, 2 ledgers for a veto, then one transaction switches all 200 contracts |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site runs the deployed verifier (as a simulation, no fee) on any public GitHub release you name.

## Already deployed? Lock it without changing its code

Most upgradeable Soroban contracts already look like this: `admin.require_auth()`, then `update_current_contract_wasm`. For those, nothing in the contract has to change. Hand its admin role to a **Provenance Account** ([contracts/provenance-account](contracts/provenance-account/src/lib.rs)), a Soroban custom account whose `__check_auth` decides what the admin signature may approve:

- an upgrade call (`upgrade` by default) only for a wasm hash that was first **staged** on the account with a valid GitHub Actions attestation for a newer release, and only after the staging delay in which the guardian can `veto`;
- a short allow-list of everyday admin calls (for example `set_fee`) with the owner's key;
- nothing else: not `set_admin` (so a thief cannot take the role away from the account), not contract deployments, not any unlisted call.

The demo runs it against an ordinary contract ([lock-demo-vault v2](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/src/lib.rs): `upgrade`, `set_fee`, `set_admin`, all admin-only) deployed on testnet at [CBMKTWQN…](https://stellar.expert/explorer/testnet/contract/CBMKTWQN63MEHQ7JQSWEQEJZK3VJ4SI5LBR3NKK7BCB6R3KNCOHNONEU) with the account [CAK34A4K…](https://stellar.expert/explorer/testnet/contract/CAK34A4K4ELTVVCBW3SRSYQZLUME5OY4RIFLEZS23UOPTLQYR55LYFGU) as its admin. Signed with the account owner's key: the backdoor upgrade fails (`Error(Contract, #31)` NotStaged, inside `Error(Auth, InvalidAction)`) [effa84c4…](https://stellar.expert/explorer/testnet/tx/effa84c44e7a97840458106264bfcbf4472c9c02e1ac3a7fb7a95bb1f720c349), `set_admin(thief)` fails (`#30` NotAllowed) [cb29d934…](https://stellar.expert/explorer/testnet/tx/cb29d93486ad3fdc3168227d5edbf310f929036aacfe8dec21de895c91fdecce), `set_fee` passes [dfeda81a…](https://stellar.expert/explorer/testnet/tx/dfeda81a995a5f4dba127612823161614f52ca1603e6e15a7dd30a8543827cc7), the attested release v2.1.0 (a commit on main) was staged [27dca6fd…](https://stellar.expert/explorer/testnet/tx/27dca6fd6ec2078b7d954ce7dad2db90256e1793ddb598506853de06509fa5b4), approved by the guardian and installed after its delay [a779fc72…](https://stellar.expert/explorer/testnet/tx/a779fc72f81ea6883db1cbd71d2aaf01163946f8423bcd80ec18c502605ee41e), and v99.0.0 (unmerged) was staged [cb0b6d3e…](https://stellar.expert/explorer/testnet/tx/cb0b6d3e80b572e2993c74ffcb4ce2647c04b948029b704452a7c31934649727) and vetoed [c1f2abbd…](https://stellar.expert/explorer/testnet/tx/c1f2abbd46db59118845595077cdb9333d48bf1e4848de5330ab67f2379a26c4). Changing the account's own rules (for example adding `set_admin` to the allow-list) waits 17280 ledgers (about a day), emits events, and the guardian can cancel it.

Limit: the account records the release version it installed, so the very first staged release for a contract is compared with nothing; stage the version the contract already runs first if that matters.

### A real project's contract, locked as-is: Reflector's price oracle

Reflector's oracle ("pulse") contract upgrades through `update_contract(wasm_hash)` behind its admin, like most Soroban contracts. We deployed **Reflector's own attested release v6.0.1** (the exact wasm GitHub Actions built in [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), sha256 `8ecd1857496d…`) on testnet as [CAX5G4RC…](https://stellar.expert/explorer/testnet/contract/CAX5G4RCMQYGKHLYHJKNRJ7A426WC246GLTSCOYCM5SACLLCIODM7CUR), with a Provenance Account [CCAUSFTO…](https://stellar.expert/explorer/testnet/contract/CCAUSFTOEU4OCLFXHLUIQEHWQVNSOQFJGUUIX6RMVH45HBYP5EE6WO3H) as its admin. The account's policy is the one Reflector would use: their repository id, `refs/tags/v`, the `stellar-expert/soroban-build-workflow` they release with, GitHub-hosted runners; its allow-list holds Reflector's everyday admin calls (`config`, `set_price`, `add_assets`, …).

- `config` (allow-listed) set the oracle up [9f0694e5…](https://stellar.expert/explorer/testnet/tx/9f0694e5607e21501c2d32f573647284b4d8603971f88ded6c8b84bab105833f).
- A backdoor `update_contract` signed with the owner key fails: `#31` NotStaged [fd86cfb0…](https://stellar.expert/explorer/testnet/tx/fd86cfb06c89123c1b0ae7b5bb403742d1b044ae452d61c8d100cfaae52fa421).
- **Reflector's real next release, v7.1.0** (sha256 `25fc306065cb…`) was staged with its GitHub attestation [e6650365…](https://stellar.expert/explorer/testnet/tx/e6650365f80009e5015eaa06a73a24ab68cac44bcfeba8193cb5a0db5462a92d), approved by the guardian (its commit is on Reflector's master branch), and installed [7b156cc4…](https://stellar.expert/explorer/testnet/tx/7b156cc4ba9f3f41276979425401e93933593b8615361439ba0063fbd32c03c3): `version()` went from 6 to 7.

Not one line of Reflector's code changed. This is our own deployment of their open-source release on testnet, not theirs and not an endorsement.

## How this differs from SEP-55

[SEP-55](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md) (draft, "Contract Build Verification") uses the same GitHub attestations so that "anyone can verify and inspect the build pipeline that generated the WASM file" after deployment. That check runs off-chain, in explorers and scripts, and it changes nothing about who may upgrade. Provenance Lock moves the check into the contract and makes it a condition of the upgrade itself: without a valid attestation for the right repository, ref, workflow and artifact, the code cannot change, whoever signs. Teams that already follow SEP-55 already produce the proof the lock needs.

## Who it is for

Any team whose contract has an admin who can upgrade it: protocols, oracles, stablecoin and RWA issuers, vaults. 94 builds that GitHub Actions attested already run on mainnet, from 31 repositories, so these projects already have the proof the lock checks; each would add the one-line check to its upgrade function (one ordinary upgrade) and keep its release process: [stellar-registry/perch](https://github.com/stellar-registry/perch), [redstone-finance/redstone-public-contracts](https://github.com/redstone-finance/redstone-public-contracts), [pointgroup-labs/alula](https://github.com/pointgroup-labs/alula), [0xDanomite/alloy-stellar](https://github.com/0xDanomite/alloy-stellar), [FredericRezeau/xray-games](https://github.com/FredericRezeau/xray-games), [rajdeep-singha/sXLM](https://github.com/rajdeep-singha/sXLM), [zenith-protocols/orbit-contracts](https://github.com/zenith-protocols/orbit-contracts), [BLNT-Protocol/blnt-contracts-v3](https://github.com/BLNT-Protocol/blnt-contracts-v3), [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), [Consulting-Manao/chimpdao-contracts](https://github.com/Consulting-Manao/chimpdao-contracts), [blend-capital/blend-contracts-v2](https://github.com/blend-capital/blend-contracts-v2), [skyhitz/hitz-gravity](https://github.com/skyhitz/hitz-gravity) and 19 more (full list in [numbers.json](numbers.json), `census.live`). New teams can start from [examples/release.yml](examples/release.yml).

## Use it in your contract

Three things in your contract: store the shared verifier's address and your policy (constructor), accept a `Bundle` argument in `upgrade`, and call the lock:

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
- `subject_name`: the artifact's file name in the attestation, e.g. `pool.wasm` (optional; pin it when one repository releases several contracts, so a sibling contract's genuine build cannot replace this one)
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

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Its constructor already requires an attested first release, so every code the fleet ever runs is an attested build. With `upgrade_delay` > 0 an attested upgrade is first staged and runs only after that many ledgers (`execute_upgrade`, callable by anyone), and the guardian can `veto_upgrade` meanwhile. That covers what provenance alone cannot: a developer whose laptop is compromised can push a release tag and get a genuine attestation, but the staged release is public for the whole delay. The demo fleet uses 2 ledgers (about 10 s) so visitors can see it; a real deployment would use hours to a day. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes are timelocked (`propose_policy` → wait `delay` ledgers → `apply_policy`), and a guardian can `cancel_policy`, so a stolen admin key cannot quietly repoint the lock at the thief's repository.

## How to run

Needs Rust with the `wasm32v1-none` target, Stellar CLI 30.0.1 and Node 22.12+.

```sh
npm install
make test          # builds the contracts, runs all Rust tests (fleet logic, 533 real attestations, on-chain cost)
make measure       # regenerates numbers.json (needs network for the mainnet census)
node scripts/deploy-testnet.mjs --members 200   # your own fleet on testnet (Friendbot-funded keys in deploy/keys.testnet.json)
node scripts/attacks.mjs                        # the attacks against it
GUARDIAN_SECRET=... node scripts/guardian.mjs --repo OWNER/REPO --fleet C...   # the guardian bot (vetoes unreviewed releases)
cd web && npx vite build && cd .. && ADMIN_SECRET=... GUARDIAN_SECRET=... node web/server.mjs   # the demo site on :8080
```

`scripts/fetch-bundles.mjs` rebuilds `fixtures/` from GitHub (set `GITHUB_TOKEN`; code search needs it).

| Path | What |
|---|---|
| `crates/lock-core` | no_std verification (DER, JSON, base64, Merkle, checks); unit tests + the real-bundle test |
| `crates/provenance-lock` | Soroban types, `VerifierClient`, `require_attested_upgrade` |
| `contracts/verifier` | the shared verifier contract; on-chain cost test |
| `contracts/fleet` | CAP-85 fleet owner with timelocked policy; logic tests |
| `contracts/locked-counter` | an ordinary upgradeable contract using the one-call lock |
| `contracts/provenance-account` | the custom account that locks already-deployed contracts (admin role hand-over) |
| `contracts/demo-backdoor` | the attacker's laptop build used by the demo |
| `packages/cli` | bundle packing, GitHub and Stellar RPC helpers, the `provenance-lock` CLI, account signing (`account.mjs`), the demo actions |
| `web` | the demo site (React + a small Node API) |
| `fixtures` | 533 real attestations and the Sigstore trust roots (trust.json); demo release snapshot (demo/releases.json) |

## What is real, and the limits

- Everything on the site is live testnet state and real transactions; the attestations are real GitHub/Sigstore bundles. Nothing is simulated.
- The demo fleet's releases are built on a **self-hosted** runner (this GitHub account cannot start hosted runners); the certificate says so (`runner: self-hosted`) and a policy can require `github-hosted`.
- Trust roots: GitHub's OIDC issuer, Fulcio (through its Certificate Transparency log) and Rekor. The Fulcio P-384 signature itself is not re-checked (no Soroban host function for P-384); the CT log's timestamp proves the issuance instead, as Sigstore clients do. Key rotation means a policy update, through the same timelock.
- On-chain, a failed P-256 check stops the transaction with a host error (`Error(Crypto, InvalidInput)`) rather than a contract error code; the off-chain tests report it as `NotFromFulcio`.
- What provenance alone does not stop: malicious code released through your own repository and workflow, for example a tag pushed from a compromised developer laptop. For that the fleet and the account stage every upgrade for a delay, and the guardian bot ([scripts/guardian.mjs](scripts/guardian.mjs), rule in [guardian.mjs](packages/cli/src/guardian.mjs)) vetoes any staged release whose commit is not on the protected default branch (where merging needs a reviewed pull request). The demo shows it: tag v99.0.0 was pushed from an unmerged branch of lock-demo-vault, GitHub built and attested it, and the guardian vetoes it. In the demo the server runs the guardian with a testnet key; in real use it is a separate key held by another person or service. It does not help if an attacker can also merge to the protected branch.
- The demo's releases are built on a self-hosted runner because this GitHub account cannot start hosted runners; the certificate records `runner: self-hosted`, and a policy can pin `runner_env: github-hosted`.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the server; the page never shows them.

Built by Touko Ursin with AI agents (Claude). MIT licence.
