# Evidence: every on-chain claim, with its transaction

The first section is a read-only look at mainnet. Everything after it is on Stellar testnet, where refusals are submitted on purpose, so each one is a failed transaction anyone can open.

## Who can replace the code of live mainnet contracts

[packages/cli/src/who.mjs](../packages/cli/src/who.mjs) answers it for any contract, without signing or sending anything:

1. A contract's code changes only through two host functions, `update_current_contract_wasm` and `update_current_contract_executable_ref`. If the contract's wasm imports neither, nobody can replace its code.
2. Otherwise it simulates the contract's upgrade call with the hash of **another project's wasm** that is already on the network. The simulation returns the ledger entries as they would be afterwards. We say "can replace" only when the contract's own entry then runs that other wasm.
3. The simulation also returns the authorizations the call asked for. For an account, we read its signers and weights from Horizon and count how many must sign to reach its medium threshold, the one Soroban uses.
4. A token built into Stellar has no code of its own to replace. If its admin is a contract, we ask about that contract instead (PYUSD and USDC).

Named contracts, 22 December 2026, ledgers 66,122,514 to 66,122,517. Token addresses come from the issuers' own stellar.toml files; for PYUSD and USDC the file lists the asset and the address follows from it. Amounts are Horizon's totals or the contract's `total_supply()`. Everything is in [numbers.json](../numbers.json) under `exposure`; `node scripts/exposure.mjs` measures it again.

Every contract that emitted an event in the 17,280 ledgers up to 01:29 UTC on 22 December 2026 (ledgers 66,105,031 to 66,122,311, 24 hours), if it runs its own wasm:

| Answer | Contracts |
|---|---|
| Nobody: the code never calls the function | 490 |
| **One on-chain signer, one call** | **101** (57 different builds, 42 different accounts) |
| Several signers of one account together | 31 |
| Another contract, or the contract's own signing rule, decides | 72 |
| Not in one call: a first call is accepted, and the code can change in a later step | 196 |
| No answer: the simulated upgrade was refused, or nobody can sign for its admin account | 52 |
| All | 942 |

What this does not show: who holds a key, or how. "One signer" is one key on the chain; behind it may be a split key or secure hardware. It shows the easiest way in that we found, so a contract may have others. An upgrade refused in simulation counts as no answer, not as safe or unsafe; Ondo's USDY admin contract (not among the 942) is one, with error #1086. We store counts only, not a list of the 101. The same count run again 44 minutes later on the moved window gave 100 of 948.

## Same stolen key, two vaults

[scripts/two-vaults.mjs](../scripts/two-vaults.mjs) deploys lock-demo-vault's real attested release v2.0.0 twice on testnet and puts **5,000 testnet XLM** in each. The plain vault [CD54POZN…](https://stellar.expert/explorer/testnet/contract/CD54POZNTYQ463PZQPYBLIMI6VOFVBGONEIV7GT5MOQXTAOYVFNVZGHP) has the owner's key as admin, as most Soroban contracts do today; the locked vault [CBIEAS76…](https://stellar.expert/explorer/testnet/contract/CBIEAS76URWTT6CCKBTSUI7PUX2B5NRBC4REVAZOAU7SPA5BUP447SUQ) has a Provenance Account owned by **the same key**. The thief holds that key and a laptop build with one extra function, `withdraw_all` ([contracts/vault-drainer](../contracts/vault-drainer/src/lib.rs)):

| | plain vault | locked vault |
|---|---|---|
| `upgrade(laptop build)` signed with the stolen key | succeeded [8182f7ed…](https://stellar.expert/explorer/testnet/tx/8182f7ed727cb125bb9dca85d1a924b8ba170468f7f052a6d5e77d3f9af8d700) | refused, `#31` NotStaged [a86a6724…](https://stellar.expert/explorer/testnet/tx/a86a67245c66b1ac6824bbc30f3448d2546f74b65468a125ac339cc5300a3af0) |
| `withdraw_all` | 5,000 XLM sent to the thief [3229334c…](https://stellar.expert/explorer/testnet/tx/3229334c2a60533a79b68f0e6d8593198d64682b1b49b964ae3fe40399c622fc) | the function does not exist |
| balance after | **0** | **5,000 XLM** |


## The demo fleet

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CAMCYU4NPUKPLYCRB6IKXYI6EIP3X3OKTTSGCMCF5WP6WUOUUPSP6ZOZ), [verifier](https://stellar.expert/explorer/testnet/contract/CBFXKRLBFXXQ3LX63RFRJM75SD2TKJ5CJTIFDXE7SCTEIBXT6J5WMLQH), 200 member contracts (ids in [deploy/testnet.json](../deploy/testnet.json)). The demo has a fixed list of attested releases (v1.0.0 to v2.15.0); when visitors have installed them all, the server deploys a fresh fleet on v1.0.0 (its address is in `/api/state`; the fleet above is the one at submission, earlier ones in [deploy/history](../deploy/history)). stellar.expert shows a member's code as of its last state change; members follow the fleet's executable ref, which the site's Check reads directly. All visitors share this fleet and one admin key, so actions run one after another. The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [328ea8a3…](https://stellar.expert/explorer/testnet/tx/328ea8a3642d3f4096ea9ccb46228009987ced7cdc0907465b20698c194b3049) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [9adcccb2…](https://stellar.expert/explorer/testnet/tx/9adcccb2b8edc129c8d6c584b3b458a942e0c9a70b4513bcc8a70cca716a81ad) |
| Borrow a real proof | a genuine attestation from another repository (Reflector's) | failed, `#3` WrongRepo [1f4fcaa8…](https://stellar.expert/explorer/testnet/tx/1f4fcaa85c171bb00bbce4dda683e29bd5709eae3faef39ac53e3c74f1ebbb4e) |
| Roll back to an older release (here v1.0.0) | the genuine, older release | failed, `#10` Downgrade [a9af61a4…](https://stellar.expert/explorer/testnet/tx/a9af61a4ca8cd7b63e3b1d66b0615a473fb5752fae11da5510263d6c4e8be390) |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public and applies only with the guardian's on-chain approval; here the guardian cancels it [f1daa0af…](https://stellar.expert/explorer/testnet/tx/f1daa0af7b567c8b000fe7e21291a0eb096eb598018025b3a238755b3d25fa0d), [734b5fa0…](https://stellar.expert/explorer/testnet/tx/734b5fa01ebec16b180611a0148527b26f9ce3ee2e3c52b561c0b4d46405d684) |
| Push a release from a hacked laptop | v99.0.0, tagged on an unmerged branch and really built and attested by GitHub staged [180cb402…](https://stellar.expert/explorer/testnet/tx/180cb4024e4697f6f5887552c08f85de3ed1c39404a4615dc5c8d7152200c743); run as soon as the delay is over, without the guardian's approval: failed, `#26` NotApproved [9b803839…](https://stellar.expert/explorer/testnet/tx/9b8038390609866f50ec9bbc5f07e7e02f3a58d7bf4960d73b4559e9cfcecef8); the guardian bot sees the commit is not on main and vetoes it [b179d700…](https://stellar.expert/explorer/testnet/tx/b179d70020244820cfd7e4e840ef78eab14445f58f735ac7696d8b4c100a7beb) |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) staged [68a62ee7…](https://stellar.expert/explorer/testnet/tx/68a62ee725a7c05c9ad8ae8b7675124fdb07233fba60f7f0d1c1d2a5ff377fe7), approved by the guardian on-chain [c4040d3e…](https://stellar.expert/explorer/testnet/tx/c4040d3e43aaa602daeb3af666b949bd25dd3f68ac956ef7914b478a744265be), then after 2 ledgers one transaction switches all 200 contracts [fe07e3d7…](https://stellar.expert/explorer/testnet/tx/fe07e3d7a38d757981efa197055d1385d3b3eb9b5ab1dd8c49e7e82189f220d7) |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site is the one read-only part: it runs the deployed verifier as a simulation (no fee, no transaction) on any public GitHub release you name. The transactions in the table above were made on the previous fleet ([CDVOK3XO…](https://stellar.expert/explorer/testnet/contract/CDVOK3XORBEQDPM4CA7EGZDNJ3BHOMPHOZ5FTFWMHF2BSMPYEGCKH6PN), same verifier code; [deploy file](../deploy/history/testnet-2026-12-19.json)); the examples in the README and the ones in the film were made on the fleet above on 21 December 2026. Earlier deployments of the same contracts are in [deploy/history](../deploy/history).

### Lock your own contract (you hold the key)

The section "Lock your own contract" on the site gives you the owner key yourself. Your browser makes an Ed25519 key with WebCrypto (not exportable; it never leaves the browser). The server deploys a fresh lock-demo-vault v2.0.0 on testnet whose admin is a new Provenance Account owned by your public key, pays the fees from a new Friendbot account, and sends your browser each Soroban authorization to sign ([web/api.mjs](../web/api.mjs), `/api/own/*`). The browser does not sign blind: it receives the authorization preimage, hashes it itself, checks the hash is the payload, decodes the call and signs only a testnet call on your own vault or account, showing what it signed. With your own key: a backdoor upgrade fails (`#31` NotStaged), `set_admin(thief)` fails (`#30` NotAllowed), `set_fee` passes, the hacked-laptop v99.0.0 can be staged but your signed upgrade is refused (`#36` NotApproved) and the guardian vetoes it, and the next real release installs after you stage it and the guardian approves. The guardian is still the demo's.


## Provenance Account: a contract that is already deployed

Most upgradeable Soroban contracts already look like this: `admin.require_auth()`, then `update_current_contract_wasm`. For those, nothing in the contract has to change. Hand its admin role to a **Provenance Account** ([contracts/provenance-account](../contracts/provenance-account/src/lib.rs)), a Soroban custom account whose `__check_auth` decides what the admin signature may approve:

- an upgrade call (`upgrade` by default) only for a wasm hash that was first **staged** on the account with a valid GitHub Actions attestation for a newer release, only after the staging delay, and only once the guardian has called `approve` (without it the account never signs; the guardian can also `veto`);
- a short allow-list of everyday admin calls (for example `set_fee`) with the owner's key;
- nothing else: not `set_admin` (so a thief cannot take the role away from the account), not contract deployments, not any unlisted call.

The demo runs it against an ordinary contract ([lock-demo-vault v2](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/src/lib.rs): `upgrade`, `set_fee`, `set_admin`, all admin-only) deployed on testnet at [CCP7BXOU…](https://stellar.expert/explorer/testnet/contract/CCP7BXOU2SCAJLV67Y5SF2RHGHFVIVJE652MUYY5QCVXSMAUNWQR2KDB) with the account [CDF5V667…](https://stellar.expert/explorer/testnet/contract/CDF5V667QR4ZBMJ3VPJ52EZYS7FIFMZQEEQVWL5B3X47W26XYXMQEA6U) as its admin. Signed with the account owner's key: the backdoor upgrade fails (`Error(Contract, #31)` NotStaged, inside `Error(Auth, InvalidAction)`) [397c03c1…](https://stellar.expert/explorer/testnet/tx/397c03c12caab029663182c8ca23896cab69624aa56bb0fc0deb12121dbb4dd8), `set_admin(thief)` fails (`#30` NotAllowed) [b14fbe53…](https://stellar.expert/explorer/testnet/tx/b14fbe536b180eac8e9a18a121166ec976d699911ab57f1f399efeb165756302), `set_fee` passes [1cd8cc3d…](https://stellar.expert/explorer/testnet/tx/1cd8cc3df2d7b894d15f4212000bb9897a4215549d15d74a0ee6406c5d82ec7b), the attested release v2.1.0 (a commit on main) was staged [4d487e02…](https://stellar.expert/explorer/testnet/tx/4d487e0236f019e32b12d8b2e2f5fb1420eb1dca576cf69364360674e8cd8e14), approved by the guardian on-chain [187563cc…](https://stellar.expert/explorer/testnet/tx/187563ccb046982ab8d1e6214f39ab64bb512f0146231b40f594164589f54b2c) and installed after its delay [bd281e78…](https://stellar.expert/explorer/testnet/tx/bd281e787a87610c8d7cbd3b1679df49d18057d05f2170dfb846fb08ed2f1f43), and v99.0.0 (unmerged) was staged [74d286d9…](https://stellar.expert/explorer/testnet/tx/74d286d9a05ffaaba96958ac383ac3e6fbeb03d49e12b66ae4cdf915c67ae410), refused without approval (`#36` NotApproved) [cd88da35…](https://stellar.expert/explorer/testnet/tx/cd88da3521d796dd68babd1c306e24dea68b71be9aff409eef4285ee5f2913df) and vetoed [ab67783c…](https://stellar.expert/explorer/testnet/tx/ab67783c617762311e63beaf487b25220d8ac910dd5a801bdfc7c685c67aa7e3). Changing the account's own rules (for example adding `set_admin` to the allow-list) waits 17280 ledgers (about a day), emits events, and applies only after the guardian's `approve_rules`; the guardian can also cancel it.

Limit: the account records the release version it installed, so the very first staged release for a contract is compared with nothing; stage the version the contract already runs first if that matters.

### A real project's contract, locked as-is: Reflector's price oracle

Why an oracle: on 22 February 2026 one bad Reflector price let an attacker borrow about $10 million from a YieldBlox pool on Blend. That was market manipulation of a thin SDEX market, not a code change or a stolen key: "Reflector then updated USTRY to the manipulated value" ([BlockSec](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain)). It shows what one wrong price is worth on Stellar. A backdoored oracle contract could publish any price whenever it liked; with the lock, the oracle's code can only be Reflector's own attested release.

Reflector's oracle ("pulse") contract upgrades through `update_contract(wasm_hash)` behind its admin, like most Soroban contracts. We deployed **Reflector's own attested release v6.0.1** (the exact wasm GitHub Actions built in [reflector-network/reflector-contract](https://github.com/reflector-network/reflector-contract), sha256 `8ecd1857496d…`) on testnet as [CBJ2GK5B…](https://stellar.expert/explorer/testnet/contract/CBJ2GK5B2LD3EHJ6QOGT35P22DSQI6Z6CYPAOI4FHZH7SZBLKBBFX2MA), with a Provenance Account [CDZJMPXZ…](https://stellar.expert/explorer/testnet/contract/CDZJMPXZVDUQ4R65KYF7ECCHOSQAWYTPSD7R3PC2EK7VJTC2SVZENUYD) as its admin. The account's policy is the one Reflector would use: their repository id, `refs/tags/v`, the `stellar-expert/soroban-build-workflow` they release with, GitHub-hosted runners; its allow-list holds Reflector's everyday admin calls (`config`, `set_price`, `add_assets`, …). Reflector releases two contracts from one tag and workflow (pulse and beam), so the policy also pins the artifact name (`reflector-pulse-contract`, matched as a prefix because the file names carry the version); the account uses verifier v3 [CBJMKHQY…](https://stellar.expert/explorer/testnet/contract/CBJMKHQYZ5EICXFZ67Q667R2AZFJNMKOLRTGYBE6PPPAHNT4WMO5M6CO), which matches artifact names that way.

- `config` (allow-listed) set the oracle up [73568590…](https://stellar.expert/explorer/testnet/tx/73568590a532c3e8f12a4477a2f59040b497e159534dc6fb36468424d53c1ea2).
- A backdoor `update_contract` signed with the owner key fails: `#31` NotStaged [2bd4e7ac…](https://stellar.expert/explorer/testnet/tx/2bd4e7acf91f010ab9c634876274ed23ad7cb6adbfc94f0e7df08ff515a6c611).
- Reflector's own beam contract v7.1.0, a genuine and newer build from the same tag and workflow, checked against the account's policy: refused, `#18` WrongArtifact [3e6c033a…](https://stellar.expert/explorer/testnet/tx/3e6c033ab37df1251ee492ab9a8e8cd9d370eac4d38789cf7cb7e00dd6f9bbd8).
- **Reflector's real next release, v7.1.0** (sha256 `25fc306065cb…`) was staged with its GitHub attestation [21838c53…](https://stellar.expert/explorer/testnet/tx/21838c536f21096dba77cf3556127378da7483305c36e25226f2c8f6e6eda7a4), approved by the guardian on-chain (its commit is on Reflector's default branch, master) [c0d3a9b1…](https://stellar.expert/explorer/testnet/tx/c0d3a9b16a8706c046c4dbac071f8d3240f8ab9e16dfd198116550d5362cbf78), and installed [80c56dab…](https://stellar.expert/explorer/testnet/tx/80c56dabacaba7d50fa6e8ed61f9cbb330d2aa9f4816308aab81db511065daa1): `version()` returned 6 before and 7 after.

Not one line of Reflector's code changed. This is our own deployment of their open-source release on testnet, not theirs and not an endorsement. What the account does not cover: its allow-list still lets the owner key make Reflector's everyday admin calls, including `set_price`, so a stolen key could still post bad prices. The lock protects the code path, not every admin power; put those calls behind their own limits or a multisig.


## Strict mode

The guardian above answers a compromised developer who can push a release tag. A team that releases from its **protected main branch** does not need it: pin the branch instead of a tag prefix. The verifier then requires the certificate's source ref to be exactly `refs/heads/main` (a branch called `main-x` or any tag is `#4` WrongRef), and orders builds of the branch by the time Sigstore's Certificate Transparency log signed the certificate (the verified SCT timestamp, read on-chain as version `0.YYYYMMDD.HHMMSS`), so an older build is `#10` Downgrade. Code that never got through the branch's review rule cannot be built from that ref, so it cannot be installed, whoever holds the keys and with no guardian online. [crates/lock-core/src/verify.rs](../crates/lock-core/src/verify.rs); the real-bundle test checks the exact pin and the ordering on all 169 branch builds in the fixtures.

Live on testnet with **verifier v2** [CCFZ7X7F…](https://stellar.expert/explorer/testnet/contract/CCFZ7X7FH7C2KA4LKEGAMVDYJ4FMVUYFNAX7T4SV4HXQ7RQUBFBVZK3Z) and two fleets with `upgrade_delay` 0 (no guardian step), each pinned to a real project's main branch, its release workflow and GitHub-hosted runners. Every build is that project's real, recorded GitHub attestation (this GitHub account cannot start hosted runners because of an account billing hold, re-checked 16 December 2026 on a fresh public repository, so the demo repo cannot produce GitHub-hosted builds):

- **RedStone's Stellar price-feed adapter** (`redstone-finance/redstone-public-contracts`, subject `redstone-adapter_v1.0.0.wasm`): fleet [CC42N567…](https://stellar.expert/explorer/testnet/contract/CC42N567KMJQDN6H3KTHK2DPXZ7S3V557RBLNKUHSJ5AO4FASZXUVE4S) started on RedStone's main build of 23 September 2025; the newer main build installed [b4b68c16…](https://stellar.expert/explorer/testnet/tx/b4b68c16b21a79d14ce6841874d7943560189dc010d78d37b0654f6fb884733c); the older build again: refused, `#10` Downgrade [6b7931b7…](https://stellar.expert/explorer/testnet/tx/6b7931b7d684b6b94ec7e2b29146424260ba25b39632eada1a56845df4711cab); RedStone's own price-feed contract from the same commit: refused, `#18` WrongArtifact [bd3d0d09…](https://stellar.expert/explorer/testnet/tx/bd3d0d0953275f5e4abf83515bc69e480711ff4db4e2d990acae4b5746fb6209).
- **fnando/stellar-hello**, which builds the same workflow from both `main` and tags: fleet [CDLBPDZE…](https://stellar.expert/explorer/testnet/contract/CDLBPDZEZNJHHIODJIM55PQJLIAF64KU5DN6ABR77XJWB2MWGYN2C4PR); newest main build installed [48505cec…](https://stellar.expert/explorer/testnet/tx/48505cec004287ec78e8dd282b8919615a48a0dc21fe2cee141e1e3af6423199); a genuine tag build (refs/tags/v0.0.16): refused, `#4` WrongRef [710a3191…](https://stellar.expert/explorer/testnet/tx/710a3191a0bb8b4117820781d19a700f95e74fcbe0d3273c4ab1ceefdc912c63); an older main build: refused, `#10` Downgrade [df2c3271…](https://stellar.expert/explorer/testnet/tx/df2c327196023f2240b28d784bfb83c085ffb5e1202297f2e9fe81d8110848d3).

`node scripts/deploy-strict.mjs` re-creates both. Limits: branch protection is GitHub's (an admin who bypasses it, or a re-run of an old commit's workflow, which gets a fresh timestamp, still passes; the guardian's "descendant of the installed commit" rule covers the re-run); the demo fleet above stays on tags and a self-hosted runner for the same reason.


## Replay of real release histories

[scripts/replay.mjs](../scripts/replay.mjs) takes every public attested build in the fixtures (502 builds, 151 contracts, 65 repositories; our own demo repo excluded), orders each contract's builds by their CT timestamp, and replays them as upgrades: each build's attestation is checked by the deployed verifier v2 (a testnet simulation, no transaction) and the version rule is applied exactly as the contracts apply it, with the policy that team's **own usual release path** implies (its repository, its usual workflow, its usual ref: vX.Y.Z tags or its main branch pinned exactly, its usual runner). Results ([fixtures/replay.json](../fixtures/replay.json), `numbers.json` `replay`):

| | |
|---|---|
| Contract histories lockable as they release today | **111** of 151 (53 repositories) |
| ... that contain at least one upgrade (a later, different build) | **45** |
| ... of those, histories where every upgrade would have passed with no refusal | **36** of 45 (109 upgrades in all lockable histories) |
| Builds the contract would have refused | 70: 43 built by a different workflow than the team's usual one, 19 from another ref (tag builds of a main-branch project, or the reverse), 8 pre-release tags (`v1.1.3-0`) |
| Histories that tag releases another way (`contracts-v0.3.0`, `v1.1`) | 40 contracts in 14 repositories (93 builds): they would release from vX.Y.Z tags or pin their branch first |

Each team's policy is derived from that team's own history (its most common workflow, ref kind and runner), and each history's first build is the starting point, so this measures how often a team's release path would have tripped the lock, not how strong the policy is. 66 of the lockable histories have a single build and could not trip it; of the 45 with a real upgrade, 36 never would have. None of these histories contains a known malicious release; the refusals are the cost side, places where a team's release path changed.

