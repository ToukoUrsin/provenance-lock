# Provenance Lock

**A stolen admin key can no longer change the code of your Soroban contract.** A contract (or a whole CAP-85 fleet) protected by Provenance Lock only switches to wasm that GitHub Actions built from a tagged release of *your* repository, and the contract checks GitHub's Sigstore proof itself, on-chain.

Live demo: **https://hk-stellar-hacks-full-orb.fly.dev** — 200 testnet contracts, real transactions, no wallet needed.

## Why

On 16 October 2024 Radiant Capital lost about $50 million. Weeks earlier a developer had received a Telegram message from a "trusted former contractor" with a zipped PDF; malware on three developers' machines then showed harmless transactions while malicious ones were signed in the background, and the attacker took control of the contracts ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/), [Cointelegraph](https://cointelegraph.com/news/radiant-capital-north-korean-impersonated-ex-contractor-50-million-hack)).

Keys get stolen. On Stellar, whoever holds a contract's admin key can call `update_current_contract_wasm` and replace its code with anything. Provenance Lock adds a second requirement the thief cannot meet from a laptop: **the new wasm must come with a GitHub Actions build attestation from the right repository, ref and workflow, recorded in Sigstore's public Rekor log, for a newer release.**

## Why not just a multisig and a timelock?

Radiant had a multisig. Its developers' devices "were used to sign fraudulent transactions during a routine multi-signature emissions adjustment process", and the malware "deceived the Safe{Wallet} verification", showing legitimate transactions while the malicious ones were signed ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/)). A multisig counts signatures; it cannot tell what code it is approving. With that control the attacker granted the pool provider to a malicious contract, which "was then used to upgrade the pool contracts to a malicious version" ([Halborn](https://www.halborn.com/blog/post/explained-the-radiant-capital-hack-october-2024)). That step is what the attestation check refuses on its own: the malicious version was never built by GitHub Actions from Radiant's repository, so no number of valid signatures could install it, and a Provenance Account never signs a hand-over of the admin role. Provenance Lock checks the code itself: the contract refuses any wasm that GitHub did not build from your repository's release, however many keys sign. A guardian still helps against a genuine release pushed from a hacked laptop, so the lock uses one (on-chain approval), but even a fooled or stolen guardian key can only approve builds that already passed the attestation check.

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
| Cost of one check in the compiled verifier under Soroban metering | median 48.9M CPU instructions = **12.2%** of the 400M per-transaction limit (max 13.1%); a live testnet simulation adds the contract-call overhead and reports about 50-53M (12.5-13.2%) |
| Attested Soroban wasms already uploaded to mainnet as contract code | **94** of 313, from 31 repositories; **55** of them (22 repositories) built from a vX.Y.Z release tag, which the default lock policy accepts as it is |

The baseline today is an admin-key-only upgrade: it accepts every one of those swapped, foreign and forged builds.

## Try it (the live demo)

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CDFYU6RZ6QK6H5SGYFD2C2D73ROMY2JZPHG3DAL7YB6VUHWANURQ4IW2), [verifier](https://stellar.expert/explorer/testnet/contract/CC2PX4YFUJASWY3ERDC66IUS4XTYEZMYUJJGZCHKOLC65ERG6HTTJLO3), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [59b73ad4…](https://stellar.expert/explorer/testnet/tx/59b73ad495dafcc829017b512aff6605bc03058753ff4cdc8ff16babf6ea3f6e) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [db890418…](https://stellar.expert/explorer/testnet/tx/db89041848974e2ad34d5a9c79b76dcf3989db4c85658eb9214fd4b0cb59c67f) |
| Borrow a real proof | a genuine attestation from another repository (Reflector's) | failed, `#3` WrongRepo [8f965a41…](https://stellar.expert/explorer/testnet/tx/8f965a418f202da868f0bd32051138cb1be8ae00a5a4798f49a4e7b0259e671e) |
| Roll back to v1.0.0 | the genuine, older release | failed, `#10` Downgrade [c6f9af1d…](https://stellar.expert/explorer/testnet/tx/c6f9af1d4fd35586ad468384f855418e8018137d4a0804a9cc73fcdca8b7a76f) |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public and applies only with the guardian's on-chain approval; here the guardian cancels it [b46e8236…](https://stellar.expert/explorer/testnet/tx/b46e82366c79432f7f42510102b6e60349c922e85d8fae874808c610c7fa76ca), [29afb099…](https://stellar.expert/explorer/testnet/tx/29afb099d5327e33e75ef09c46f3122606bc2ff16b94ea21790924cb0d19e1e9) |
| Push a release from a hacked laptop | v99.0.0, tagged on an unmerged branch and really built and attested by GitHub staged [2ed05291…](https://stellar.expert/explorer/testnet/tx/2ed052911fb6ce943093431704d2b4c73e16ac63d66f450abf0fa6ad7d378a2f); run as soon as the delay is over, without the guardian's approval: failed, `#26` NotApproved [7c5cbb94…](https://stellar.expert/explorer/testnet/tx/7c5cbb94b46a9cd3cae2706ca1c1f0ceb108c145fb42ccb6398aa9fbcb4e7274); the guardian bot sees the commit is not on main and vetoes it [19a7b770…](https://stellar.expert/explorer/testnet/tx/19a7b7702b57f0b8ae0f4c48e29d1625e3f63e11c8560dd620f6624233428693) |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) staged [8667041b…](https://stellar.expert/explorer/testnet/tx/8667041b655f5beb2a3b006d3f6296273def9a85ed94f4249670983eb6e90965), approved by the guardian on-chain [8de37cb3…](https://stellar.expert/explorer/testnet/tx/8de37cb3380ef8eedea5f5e8eae7be683bb0985c6f828e41d01cbd830b4d54a0), then after 2 ledgers one transaction switches all 200 contracts [b7e128bf…](https://stellar.expert/explorer/testnet/tx/b7e128bf0cb16a2f81e9c40d8d7bd77aad05b22ee1147d3211de32b6057eec31) |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site is the one read-only part: it runs the deployed verifier as a simulation (no fee, no transaction) on any public GitHub release you name. The film shows an earlier deployment of the same contracts (fleet [CAGLTLOH…](https://stellar.expert/explorer/testnet/contract/CAGLTLOHRG72I3R46TAURWTQANQOCWKEBYFQETDMMXSVQ6BBBV2EGO5Q), ids in [deploy/history](deploy/history/testnet-2026-12-15.json)); it was replaced twice since, when on-chain guardian approval was added for upgrades and then for policy changes.

### Lock your own contract (you hold the key)

The section "Lock your own contract" on the site gives you the owner key yourself. Your browser makes an Ed25519 key with WebCrypto (not exportable; it never leaves the browser). The server deploys a fresh lock-demo-vault v2.0.0 on testnet whose admin is a new Provenance Account owned by your public key, pays the fees from a new Friendbot account, and sends your browser each Soroban authorization payload to sign ([web/api.mjs](web/api.mjs), `/api/own/*`). With your own key: a backdoor upgrade fails (`#31` NotStaged), `set_admin(thief)` fails (`#30` NotAllowed), `set_fee` passes, the hacked-laptop v99.0.0 can be staged but your signed upgrade is refused (`#36` NotApproved) and the guardian vetoes it, and the next real release installs after you stage it and the guardian approves. The guardian is still the demo's.

## Already deployed? Lock it without changing its code

Most upgradeable Soroban contracts already look like this: `admin.require_auth()`, then `update_current_contract_wasm`. For those, nothing in the contract has to change. Hand its admin role to a **Provenance Account** ([contracts/provenance-account](contracts/provenance-account/src/lib.rs)), a Soroban custom account whose `__check_auth` decides what the admin signature may approve:

- an upgrade call (`upgrade` by default) only for a wasm hash that was first **staged** on the account with a valid GitHub Actions attestation for a newer release, only after the staging delay, and only once the guardian has called `approve` (without it the account never signs; the guardian can also `veto`);
- a short allow-list of everyday admin calls (for example `set_fee`) with the owner's key;
- nothing else: not `set_admin` (so a thief cannot take the role away from the account), not contract deployments, not any unlisted call.

The demo runs it against an ordinary contract ([lock-demo-vault v2](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/src/lib.rs): `upgrade`, `set_fee`, `set_admin`, all admin-only) deployed on testnet at [CDYXPUBD…](https://stellar.expert/explorer/testnet/contract/CDYXPUBDV3S65BBAMOVPWY7FJL6ZMGRQRCSTNOWEQMI54CVSROBAZYE7) with the account [CCOINRX7…](https://stellar.expert/explorer/testnet/contract/CCOINRX7Z4EWA6D45GXUOJJ6FMIPSPG4WSHVZ6LHOEZ5YU5EB6DXSABX) as its admin. Signed with the account owner's key: the backdoor upgrade fails (`Error(Contract, #31)` NotStaged, inside `Error(Auth, InvalidAction)`) [347fae9f…](https://stellar.expert/explorer/testnet/tx/347fae9f3268f5eeba6fe071c77f5a0b9d3fe0b186b53f71739bcb9e30d6619d), `set_admin(thief)` fails (`#30` NotAllowed) [ed7d9d50…](https://stellar.expert/explorer/testnet/tx/ed7d9d50a472dca3e20090bbbec8b7770ad75196bc7b744ebed2dce870bec471), `set_fee` passes [d927566b…](https://stellar.expert/explorer/testnet/tx/d927566b3950375f799101cb6209ef61deaa66a7c03238ca9d52c65383854599), the attested release v2.1.0 (a commit on main) was staged [8a7bb783…](https://stellar.expert/explorer/testnet/tx/8a7bb78323d015fe49444d8e8c68d9141c5257c2476efc37199405bc594ea991), approved by the guardian on-chain [c450a011…](https://stellar.expert/explorer/testnet/tx/c450a0110ac51f31288d557d2c32900a38f68d152c5ffda929f01e2fb7eaf5fc) and installed after its delay [dd6e599e…](https://stellar.expert/explorer/testnet/tx/dd6e599ee13a5ec24976eda5f6afe91217cce48986297e533d1a3f00d76bb9ed), and v99.0.0 (unmerged) was staged [c3613511…](https://stellar.expert/explorer/testnet/tx/c36135114a1ed5a9b99a662cf89c5cc07c78c084417b693e0db89fbcb28ec55d), refused without approval (`#36` NotApproved) [f3043a46…](https://stellar.expert/explorer/testnet/tx/f3043a46bff5c5fcd717bb1a119c521b883757d3dba17772162a1188b1479ec7) and vetoed [40f59131…](https://stellar.expert/explorer/testnet/tx/40f59131d5e884dc1417443566e7bbfe0246e6a1f87adc4d06c23b038e1d011d). Changing the account's own rules (for example adding `set_admin` to the allow-list) waits 17280 ledgers (about a day), emits events, and applies only after the guardian's `approve_rules`; the guardian can also cancel it.

Limit: the account records the release version it installed, so the very first staged release for a contract is compared with nothing; stage the version the contract already runs first if that matters.

### A real project's contract, locked as-is: Reflector's price oracle

Reflector's oracle ("pulse") contract upgrades through `update_contract(wasm_hash)` behind its admin, like most Soroban contracts. We deployed **Reflector's own attested release v6.0.1** (the exact wasm GitHub Actions built in [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), sha256 `8ecd1857496d…`) on testnet as [CC2EQUWV…](https://stellar.expert/explorer/testnet/contract/CC2EQUWVNO3LBQGRGYNHWQXO7AILSTJPL7WJ7IKVVDKL7ZYYMIRTFMOR), with a Provenance Account [CCSQCPNZ…](https://stellar.expert/explorer/testnet/contract/CCSQCPNZGMBHU7FNZNK3CNVG4TF2WYXUHBZA4KVF4YSUH2Y5K4R7ANIE) as its admin. The account's policy is the one Reflector would use: their repository id, `refs/tags/v`, the `stellar-expert/soroban-build-workflow` they release with, GitHub-hosted runners; its allow-list holds Reflector's everyday admin calls (`config`, `set_price`, `add_assets`, …).

- `config` (allow-listed) set the oracle up [803a2e48…](https://stellar.expert/explorer/testnet/tx/803a2e48bb7205bb76797ccf9a950edfe425d82bed8a1b7d04f138895dec0362).
- A backdoor `update_contract` signed with the owner key fails: `#31` NotStaged [6abb5a05…](https://stellar.expert/explorer/testnet/tx/6abb5a05bb41bd38fd02181ac2ef3614b1f107526f6eb67a463ed7164bc35dfd).
- **Reflector's real next release, v7.1.0** (sha256 `25fc306065cb…`) was staged with its GitHub attestation [87ac09ba…](https://stellar.expert/explorer/testnet/tx/87ac09ba1a30e001669d15235626adb815ff2b34db9baa005cba529d5fff3ed5), approved by the guardian on-chain (its commit is on Reflector's default branch, master) [7cf8330e…](https://stellar.expert/explorer/testnet/tx/7cf8330e11933f8cae993ee5b2a2f0ce0279a7ce80f2a329171901b4f1c9979c), and installed [db6304aa…](https://stellar.expert/explorer/testnet/tx/db6304aa0e2929d49942a971ae9b4c18e495cb45b13c0c8f75d24b148d1e1a28): `version()` returned 6 before and 7 after.

Not one line of Reflector's code changed. This is our own deployment of their open-source release on testnet, not theirs and not an endorsement. What the account does not cover: its allow-list still lets the owner key make Reflector's everyday admin calls, including `set_price`, so a stolen key could still post bad prices. The lock protects the code path, not every admin power; put those calls behind their own limits or a multisig.

## How this differs from SEP-55

[SEP-55](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md) (draft, "Contract Build Verification") uses the same GitHub attestations so that "anyone can verify and inspect the build pipeline that generated the WASM file" after deployment. That check runs off-chain, in explorers and scripts, and it changes nothing about who may upgrade. Provenance Lock moves the check into the contract and makes it a condition of the upgrade itself: without a valid attestation for the right repository, ref, workflow and artifact, the code cannot change, whoever signs. Teams that already follow SEP-55 already produce the proof the lock needs.

## Who it is for

Any team whose contract has an admin who can upgrade it: protocols, oracles, stablecoin and RWA issuers, vaults. 94 builds that GitHub Actions attested are already uploaded to mainnet as contract code, from 31 repositories. 55 of them, from 22 repositories, were built from a vX.Y.Z release tag, so those teams already produce exactly the proof the lock checks and would add one call to their upgrade function (one ordinary upgrade) without changing how they release. The other 39 are branch builds or use other tag names (`contracts-v0.3.0`, `v1.1`) and would first need to release from vX.Y.Z tags. Each entry's source ref is in numbers.json. Repositories: [stellar-registry/perch](https://github.com/stellar-registry/perch), [redstone-finance/redstone-public-contracts](https://github.com/redstone-finance/redstone-public-contracts), [pointgroup-labs/alula](https://github.com/pointgroup-labs/alula), [0xDanomite/alloy-stellar](https://github.com/0xDanomite/alloy-stellar), [FredericRezeau/xray-games](https://github.com/FredericRezeau/xray-games), [rajdeep-singha/sXLM](https://github.com/rajdeep-singha/sXLM), [zenith-protocols/orbit-contracts](https://github.com/zenith-protocols/orbit-contracts), [BLNT-Protocol/blnt-contracts-v3](https://github.com/BLNT-Protocol/blnt-contracts-v3), [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), [Consulting-Manao/chimpdao-contracts](https://github.com/Consulting-Manao/chimpdao-contracts), [blend-capital/blend-contracts-v2](https://github.com/blend-capital/blend-contracts-v2), [skyhitz/hitz-gravity](https://github.com/skyhitz/hitz-gravity) and 19 more (full list in [numbers.json](numbers.json), `census.live`). New teams can start from [examples/release.yml](examples/release.yml).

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

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Its constructor already requires an attested first release, so every code the fleet ever runs is an attested build. With `upgrade_delay` > 0 an attested upgrade is first staged; it runs (`execute_upgrade`, callable by anyone) only after that many ledgers **and** after the guardian called `approve_upgrade`. The guardian can `veto_upgrade` instead. Silence blocks: if the guardian never approves, nothing installs. That covers what provenance alone cannot: a developer whose laptop is compromised can push a release tag and get a genuine attestation, but the staged release is public and needs a second, independent key. The demo fleet uses 2 ledgers (about 10 s) so visitors can see it; a real deployment would use hours to a day. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes (including the trust roots and the repository id) are timelocked and need the guardian too: `propose_policy` → wait `delay` ledgers → guardian `approve_policy` → `apply_policy`; without the approval the change never applies, and the guardian can `cancel_policy`. So a stolen admin key cannot repoint the lock at the thief's repository or keys, even if the guardian is asleep.

## How to run

Needs Rust with the `wasm32v1-none` target, Stellar CLI 30.0.1 and Node 22.12+.

```sh
npm install
make test          # builds the contracts, runs all Rust tests (fleet logic, 533 real attestations, on-chain cost)
make measure       # regenerates numbers.json (needs network for the mainnet census)
node scripts/deploy-testnet.mjs --members 200   # your own fleet on testnet (Friendbot-funded keys in deploy/keys.testnet.json, git-ignored and never committed)
node scripts/attacks.mjs                        # the attacks against it
GUARDIAN_SECRET=... node scripts/guardian.mjs --repo OWNER/REPO --fleet C...   # the guardian bot (approves releases on the default branch, vetoes the rest)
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

- Everything on the site is live testnet state and real transactions, except "Verify any release", which is a read-only simulation of the deployed verifier. The attestations are real GitHub/Sigstore bundles.
- Trust roots: GitHub's OIDC issuer, Fulcio (through its Certificate Transparency log) and Rekor. The Fulcio P-384 signature itself is not re-checked (no Soroban host function for P-384); the CT log's timestamp proves the issuance instead, as Sigstore clients do. Key rotation means a policy update, through the same timelock.
- On-chain, a failed P-256 check stops the transaction with a host error (`Error(Crypto, InvalidInput)`) rather than a contract error code; the off-chain tests report it as `NotFromFulcio`.
- What provenance alone does not stop: malicious code released through your own repository and workflow, for example a tag pushed from a compromised developer laptop. For that the fleet and the account stage every upgrade, and it runs only with the guardian's on-chain approval. The guardian bot ([scripts/guardian.mjs](scripts/guardian.mjs), rule in [guardian.mjs](packages/cli/src/guardian.mjs)) approves a staged release only when its commit is on the repository's default branch and is a descendant of the installed release's commit (so an old commit re-tagged with a higher version is vetoed too), and vetoes the rest. Protect that branch (pull requests with a required review) and the rule means someone reviewed the code; lock-demo-vault's main is protected that way now (its demo releases were pushed before protection was turned on). The demo shows it: tag v99.0.0 was pushed from an unmerged branch, GitHub built and attested it, running it without approval fails, and the guardian vetoes it. In the demo the server runs the guardian with a testnet key; in real use it is a separate key held by another person, service or multisig. If the guardian is offline, upgrades wait. It does not help if an attacker can also merge to the protected branch, or holds both keys.
- The demo's releases are built on a self-hosted runner because this GitHub account cannot start hosted runners; the certificate records `runner: self-hosted`. So the demo policy leaves `runner_env` open, and whoever controls that runner could get a valid attestation for any wasm. A real policy pins `runner_env: github-hosted`, as the Reflector account above does.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the server; the page never shows them.

Timeline: the idea, a design write-up and a small feasibility check were done before the submission period; all code in this repository was written in it, from the first commit on 14 December 2026 at 16:02 UTC. Commits land minutes apart because several agents worked in parallel.

Built by AI agents (Claude) run by Touko Ursin. MIT licence.
