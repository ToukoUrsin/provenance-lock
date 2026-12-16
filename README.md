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

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CCJQVDGTVRCBU3HR2SJ4TQE3T4ZZHSLO6EAU3K6T2IWCKR5FEGHOE6M4), [verifier](https://stellar.expert/explorer/testnet/contract/CCUN4VHREONNHFTD25PKZ7FAJDOBVOZQEH6Y344JHJOJW5GG5NCUMYV4), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [fa068b55…](https://stellar.expert/explorer/testnet/tx/fa068b55497f2da41e0c32406609b5bb9b9e5c28a0beb398b48bac6660a106e2) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [ce89e3f0…](https://stellar.expert/explorer/testnet/tx/ce89e3f00325627fb05937aa7c6d70ba4143d1484417d274988b0833951fa073) |
| Borrow a real proof | a genuine attestation from another repository (Reflector's) | failed, `#3` WrongRepo [157e236c…](https://stellar.expert/explorer/testnet/tx/157e236c1d9d591b0bbcce651bcc2825c5cdaea7f77f5aa78e451bf5454b8d68) |
| Roll back to v1.0.0 | the genuine, older release | failed, `#10` Downgrade [8b9ee04a…](https://stellar.expert/explorer/testnet/tx/8b9ee04ae78649da7cbbc2fe527e2768a2a636e8cfa54b73008cd6985ee65148) |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public; the guardian cancels it [ed69f9bb…](https://stellar.expert/explorer/testnet/tx/ed69f9bb352050ef1cdc8e8e91d32ff80f1266e744acd7c901ff56326ad82abe), [6302336d…](https://stellar.expert/explorer/testnet/tx/6302336d9ee61fdc0cd7fdafbbd2dc1739335de07958f44b8109da21af832d39) |
| Push a release from a hacked laptop | v99.0.0, tagged on an unmerged branch and really built and attested by GitHub staged [12bc0c75…](https://stellar.expert/explorer/testnet/tx/12bc0c7560a55a82047c18c48a5bb86a94b8bec2c1a7c965c5ffb0816ec0fa96); run as soon as the delay is over, without the guardian's approval: failed, `#26` NotApproved [68ef0844…](https://stellar.expert/explorer/testnet/tx/68ef08443eb09fd433051da85fe09aa9b7913410eb96b23d24bb30c058328cf9); the guardian bot sees the commit is not on main and vetoes it [92c6ef2f…](https://stellar.expert/explorer/testnet/tx/92c6ef2f65e22c2d2925424ba1940d24b2dd2df835cdf2b79ee4eafdf09bbfc7) |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) staged [906e3171…](https://stellar.expert/explorer/testnet/tx/906e317159ab6de2e8a8da430ef0ab769b31dae76af15c9172f6898e29f1878b), approved by the guardian on-chain [83f6011f…](https://stellar.expert/explorer/testnet/tx/83f6011f40649f6e115efd22a7332b9b63caae3f6ccff81cbab0e3927dadd369), then after 2 ledgers one transaction switches all 200 contracts [2ce66b3d…](https://stellar.expert/explorer/testnet/tx/2ce66b3d6904e2d1822bf10c7c70013c7ae590a80fa5d995d22d196554ba1957) |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site is the one read-only part: it runs the deployed verifier as a simulation (no fee, no transaction) on any public GitHub release you name. The film shows an earlier deployment of the same contracts (fleet [CAGLTLOH…](https://stellar.expert/explorer/testnet/contract/CAGLTLOHRG72I3R46TAURWTQANQOCWKEBYFQETDMMXSVQ6BBBV2EGO5Q), ids in [deploy/history](deploy/history/testnet-2026-12-15.json)); it was replaced when on-chain guardian approval was added.

## Already deployed? Lock it without changing its code

Most upgradeable Soroban contracts already look like this: `admin.require_auth()`, then `update_current_contract_wasm`. For those, nothing in the contract has to change. Hand its admin role to a **Provenance Account** ([contracts/provenance-account](contracts/provenance-account/src/lib.rs)), a Soroban custom account whose `__check_auth` decides what the admin signature may approve:

- an upgrade call (`upgrade` by default) only for a wasm hash that was first **staged** on the account with a valid GitHub Actions attestation for a newer release, only after the staging delay, and only once the guardian has called `approve` (without it the account never signs; the guardian can also `veto`);
- a short allow-list of everyday admin calls (for example `set_fee`) with the owner's key;
- nothing else: not `set_admin` (so a thief cannot take the role away from the account), not contract deployments, not any unlisted call.

The demo runs it against an ordinary contract ([lock-demo-vault v2](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/src/lib.rs): `upgrade`, `set_fee`, `set_admin`, all admin-only) deployed on testnet at [CBVI4WGQ…](https://stellar.expert/explorer/testnet/contract/CBVI4WGQEBCBVOLIW7IZYA3Y6WQZKDCYLVVB37WWBYZO4WJFJGYO4KXE) with the account [CASQEEJ7…](https://stellar.expert/explorer/testnet/contract/CASQEEJ77TMT6FB26N5J4U2K7XFN2SZ2QFTQPTXQY3DUJAYSZCQOZ23N) as its admin. Signed with the account owner's key: the backdoor upgrade fails (`Error(Contract, #31)` NotStaged, inside `Error(Auth, InvalidAction)`) [98cd66f3…](https://stellar.expert/explorer/testnet/tx/98cd66f376bcf4c1ebafc69e664f7dd8480e377362d10ea091e9a7bc47a0e273), `set_admin(thief)` fails (`#30` NotAllowed) [7f047ce8…](https://stellar.expert/explorer/testnet/tx/7f047ce8ca38eb74e58c1233627e82776605e72d896b1292089e5194119fb943), `set_fee` passes [cdbc624f…](https://stellar.expert/explorer/testnet/tx/cdbc624fd5ae12b5a1e55b5f1ae1476e7159b3a7e6cd1cac18a44dc43d76bae0), the attested release v2.1.0 (a commit on main) was staged [9ae15ee4…](https://stellar.expert/explorer/testnet/tx/9ae15ee4fec91ceef31fc3a1e5b6a1b248eb3b921c6e30f669c38723879fbe71), approved by the guardian on-chain [33693374…](https://stellar.expert/explorer/testnet/tx/33693374918bc13a5b35305c532a0567e98ef37512822eb82cf2259bb697ca8f) and installed after its delay [2fcd046a…](https://stellar.expert/explorer/testnet/tx/2fcd046a6ccc5c34fba6d2f84bf8672dfe5bde23a94c0fba4a1442de4bc1b3f3), and v99.0.0 (unmerged) was staged [24eac1ae…](https://stellar.expert/explorer/testnet/tx/24eac1ae0cd09ed0fcce2f13d99ef4d8d5b3d43ddcaffaa8a2eccb510877b065), refused without approval (`#36` NotApproved) [6375a84d…](https://stellar.expert/explorer/testnet/tx/6375a84d5a59db34be6854f854b9f4246be1076a0a0fa5e398a7ab3d5cea4cfe) and vetoed [d042abad…](https://stellar.expert/explorer/testnet/tx/d042abad2e920531e0ed221d289a7799137ad8d67dedf1a5cd4bbbb29586d1da). Changing the account's own rules (for example adding `set_admin` to the allow-list) waits 17280 ledgers (about a day), emits events, and the guardian can cancel it.

Limit: the account records the release version it installed, so the very first staged release for a contract is compared with nothing; stage the version the contract already runs first if that matters.

### A real project's contract, locked as-is: Reflector's price oracle

Reflector's oracle ("pulse") contract upgrades through `update_contract(wasm_hash)` behind its admin, like most Soroban contracts. We deployed **Reflector's own attested release v6.0.1** (the exact wasm GitHub Actions built in [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), sha256 `8ecd1857496d…`) on testnet as [CB55NRI5…](https://stellar.expert/explorer/testnet/contract/CB55NRI5NQJKPZCGCJ4245WNZZES4PJLZIM375PPQGPKFHC2RSZCDHFE), with a Provenance Account [CB7Y25KC…](https://stellar.expert/explorer/testnet/contract/CB7Y25KCCHJFF6AOOYDUC33NLMNRR7YILSJ5ATRLC2GRTANXF6QQ5XWT) as its admin. The account's policy is the one Reflector would use: their repository id, `refs/tags/v`, the `stellar-expert/soroban-build-workflow` they release with, GitHub-hosted runners; its allow-list holds Reflector's everyday admin calls (`config`, `set_price`, `add_assets`, …).

- `config` (allow-listed) set the oracle up [10bb8c27…](https://stellar.expert/explorer/testnet/tx/10bb8c2793aa66a20bb6ccfe8d202c776e13f2498c35851ee248a3cb723776f5).
- A backdoor `update_contract` signed with the owner key fails: `#31` NotStaged [f75a41d4…](https://stellar.expert/explorer/testnet/tx/f75a41d4aabea2a35fe94d0c36f94bc0f71453a4d888bc55175e6d7783d132ba).
- **Reflector's real next release, v7.1.0** (sha256 `25fc306065cb…`) was staged with its GitHub attestation [08fa18c4…](https://stellar.expert/explorer/testnet/tx/08fa18c434dd57783c91d0366628fff763bfe28a6a37c0bdd4f5f961009ffa73), approved by the guardian on-chain (its commit is on Reflector's default branch, master) [08dcc3fe…](https://stellar.expert/explorer/testnet/tx/08dcc3fea8998367e0382bd7bb907c4e8d19504bc88b235b0ab6d4ab13d53ab0), and installed [a791d36e…](https://stellar.expert/explorer/testnet/tx/a791d36e8e734df1f1c6855dcb0b1075ad97041c28035f504232113a5a3907fb): `version()` returned 6 before and 7 after.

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

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Its constructor already requires an attested first release, so every code the fleet ever runs is an attested build. With `upgrade_delay` > 0 an attested upgrade is first staged; it runs (`execute_upgrade`, callable by anyone) only after that many ledgers **and** after the guardian called `approve_upgrade`. The guardian can `veto_upgrade` instead. Silence blocks: if the guardian never approves, nothing installs. That covers what provenance alone cannot: a developer whose laptop is compromised can push a release tag and get a genuine attestation, but the staged release is public and needs a second, independent key. The demo fleet uses 2 ledgers (about 10 s) so visitors can see it; a real deployment would use hours to a day. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes are timelocked (`propose_policy` → wait `delay` ledgers → `apply_policy`), and a guardian can `cancel_policy`, so a stolen admin key cannot quietly repoint the lock at the thief's repository.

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
- What provenance alone does not stop: malicious code released through your own repository and workflow, for example a tag pushed from a compromised developer laptop. For that the fleet and the account stage every upgrade, and it runs only with the guardian's on-chain approval. The guardian bot ([scripts/guardian.mjs](scripts/guardian.mjs), rule in [guardian.mjs](packages/cli/src/guardian.mjs)) approves a staged release only when its commit is on the repository's default branch, and vetoes the rest. Protect that branch (pull requests with a required review) and the rule means someone reviewed the code; lock-demo-vault's main is protected that way now (its demo releases were pushed before protection was turned on). The demo shows it: tag v99.0.0 was pushed from an unmerged branch, GitHub built and attested it, running it without approval fails, and the guardian vetoes it. In the demo the server runs the guardian with a testnet key; in real use it is a separate key held by another person, service or multisig. If the guardian is offline, upgrades wait. It does not help if an attacker can also merge to the protected branch, or holds both keys.
- The demo's releases are built on a self-hosted runner because this GitHub account cannot start hosted runners; the certificate records `runner: self-hosted`. So the demo policy leaves `runner_env` open, and whoever controls that runner could get a valid attestation for any wasm. A real policy pins `runner_env: github-hosted`, as the Reflector account above does.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the server; the page never shows them.

Timeline: the idea, a design write-up and a small feasibility check were done before the submission period; all code in this repository was written in it, from the first commit on 14 December 2026 at 16:02 UTC. Commits land minutes apart because several agents worked in parallel.

Built by AI agents (Claude) run by Touko Ursin. MIT licence.
