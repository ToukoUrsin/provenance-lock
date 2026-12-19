# Provenance Lock

**A stolen admin key can no longer change the code of your Soroban contract.** A contract (or a whole CAP-85 fleet) protected by Provenance Lock only switches to wasm that GitHub Actions built from a tagged release of *your* repository, and the contract checks GitHub's Sigstore proof itself, on-chain.

Live demo: **https://hk-stellar-hacks-full-orb.fly.dev** — 200 testnet contracts, real transactions, no wallet needed.

## Why

On 2 November 2026 Mercado Bitcoin, Brazil's largest crypto exchange, halted withdrawals after more than $40 million left its wallets; about 6.7 million XLM of it was found on Stellar. Per Hypernative's preliminary analysis "the movements were ordinary cryptocurrency transfers, signed as if authorized by the source wallets themselves" and "it is still unclear how the attacker obtained that signing capability" ([Yahoo Finance](https://finance.yahoo.com/markets/crypto/articles/brazil-largest-crypto-exchange-mercado-151710285.html), [CoinGape](https://coingape.com/brazils-largest-crypto-exchange-mercado-bitcoin-hacked-for-over-40m/), [Coinpaper](https://coinpaper.com/38264/stellar-hack-alert-6-7-million-xlm-traced-to-attacker-after-40-million-mercado-bitcoin-breach); the exchange has not published the cause). That was not a contract, but it is the pattern: whoever holds a signing key passes every check that only asks for a signature. We found no public case of a Soroban contract's code being replaced with a stolen admin key; the clearest such case is on EVM:

On 16 October 2024 Radiant Capital lost about $50 million. Weeks earlier a developer had received a Telegram message from a "trusted former contractor" with a zipped PDF; malware on three developers' machines then showed harmless transactions while malicious ones were signed in the background, and the attacker took control of the contracts ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/), [Cointelegraph](https://cointelegraph.com/news/radiant-capital-north-korean-impersonated-ex-contractor-50-million-hack)).

Keys get stolen. On Stellar, whoever holds a contract's admin key can call `update_current_contract_wasm` and replace its code with anything. Provenance Lock adds a second requirement the thief cannot meet from a laptop: **the new wasm must come with a GitHub Actions build attestation from the right repository, ref and workflow, recorded in Sigstore's public Rekor log, for a newer release.**

## Why not just a multisig and a timelock?

Radiant had a multisig. Its developers' devices "were used to sign fraudulent transactions during a routine multi-signature emissions adjustment process", and the malware "deceived the Safe{Wallet} verification", showing legitimate transactions while the malicious ones were signed ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/)). A multisig counts signatures; it cannot tell what code it is approving. With that control the attacker granted the pool provider to a malicious contract, which "was then used to upgrade the pool contracts to a malicious version" ([Halborn](https://www.halborn.com/blog/post/explained-the-radiant-capital-hack-october-2024)). That step is what the attestation check refuses on its own: the malicious version was never built by GitHub Actions from Radiant's repository, so no number of valid signatures could install it, and a Provenance Account never signs a hand-over of the admin role. Provenance Lock checks the code itself: the contract refuses any wasm that GitHub did not build from your repository's release, however many keys sign. A guardian still helps against a genuine release pushed from a hacked laptop, so the lock uses one (on-chain approval), but even a fooled or stolen guardian key can only approve builds that already passed the attestation check.

## Same stolen key, two vaults

[scripts/two-vaults.mjs](scripts/two-vaults.mjs) deploys lock-demo-vault's real attested release v2.0.0 twice on testnet and puts **5,000 testnet XLM** in each. The plain vault [CD54POZN…](https://stellar.expert/explorer/testnet/contract/CD54POZNTYQ463PZQPYBLIMI6VOFVBGONEIV7GT5MOQXTAOYVFNVZGHP) has the owner's key as admin, as most Soroban contracts do today; the locked vault [CBIEAS76…](https://stellar.expert/explorer/testnet/contract/CBIEAS76URWTT6CCKBTSUI7PUX2B5NRBC4REVAZOAU7SPA5BUP447SUQ) has a Provenance Account owned by **the same key**. The thief holds that key and a laptop build with one extra function, `withdraw_all` ([contracts/vault-drainer](contracts/vault-drainer/src/lib.rs)):

| | plain vault | locked vault |
|---|---|---|
| `upgrade(laptop build)` signed with the stolen key | succeeded [8182f7ed…](https://stellar.expert/explorer/testnet/tx/8182f7ed727cb125bb9dca85d1a924b8ba170468f7f052a6d5e77d3f9af8d700) | refused, `#31` NotStaged [a86a6724…](https://stellar.expert/explorer/testnet/tx/a86a67245c66b1ac6824bbc30f3448d2546f74b65468a125ac339cc5300a3af0) |
| `withdraw_all` | 5,000 XLM sent to the thief [3229334c…](https://stellar.expert/explorer/testnet/tx/3229334c2a60533a79b68f0e6d8593198d64682b1b49b964ae3fe40399c622fc) | the function does not exist |
| balance after | **0** | **5,000 XLM** |

## Measured

From [numbers.json](numbers.json) (`make measure`, measured 2026-12-14):

| | |
|---|---|
| Real GitHub attestations of Soroban release wasms that verify on-chain | **533 of 533**, from 66 repositories (31 of them are this demo's own lock-demo-vault releases; 502 come from 65 other teams' repositories) (every public build attestation we found; 13 timestamp-only bundles without a Rekor proof and 7 SBOM attestations were skipped) |
| Same attestation, swapped wasm (a laptop build) | refused 533 of 533 |
| Genuine attestation from another repository | refused 533 of 533 |
| Look-alike certificate: a real one with the attacker's key, statement re-signed | refused 533 of 533 |
| Real certificate with its repository id rewritten | refused 533 of 533 |
| One flipped byte in any signed field (cert, statement, signature, log entry, checkpoint, proof) | **67,140 of 67,140** refused |
| Cost of one check in the compiled verifier under Soroban metering | median 48.9M CPU instructions = **12.2%** of the 400M per-transaction limit (max 13.1%); a live testnet simulation adds the contract-call overhead and reports about 50-53M (12.5-13.2%) |
| Attested Soroban wasms already uploaded to mainnet as contract code | **94** of 313, from 31 repositories; **55** of them (22 repositories) built from a vX.Y.Z release tag, which the default lock policy accepts as it is |

The baseline today is an admin-key-only upgrade: it accepts every one of those swapped, foreign and forged builds.

## Try it (the live demo)

The demo fleet on testnet: [fleet contract](https://stellar.expert/explorer/testnet/contract/CAMCYU4NPUKPLYCRB6IKXYI6EIP3X3OKTTSGCMCF5WP6WUOUUPSP6ZOZ), [verifier](https://stellar.expert/explorer/testnet/contract/CBFXKRLBFXXQ3LX63RFRJM75SD2TKJ5CJTIFDXE7SCTEIBXT6J5WMLQH), 200 member contracts (ids in [deploy/testnet.json](deploy/testnet.json)). The demo has a fixed list of attested releases (v1.0.0 to v2.15.0); when visitors have installed them all, the server deploys a fresh fleet on v1.0.0 (its address is in `/api/state`; the fleet above is the one at submission, earlier ones in [deploy/history](deploy/history)). stellar.expert shows a member's code as of its last state change; members follow the fleet's executable ref, which the site's Check reads directly. All visitors share this fleet and one admin key, so actions run one after another. The server holds the fleet's admin key and signs whatever you pick:

| Button | What it sends | Result (example transaction) |
|---|---|---|
| Install my backdoor | `upgrade(backdoor_wasm, genuine attestation of the installed release)` | failed, `Error(Contract, #5)` SubjectMismatch [328ea8a3…](https://stellar.expert/explorer/testnet/tx/328ea8a3642d3f4096ea9ccb46228009987ced7cdc0907465b20698c194b3049) |
| Forge GitHub's certificate | a copy of the release's real Fulcio certificate with the attacker's key, and a statement for the backdoor signed with it | failed, the CT log signature check (`Error(Crypto)`, NotFromFulcio) [9adcccb2…](https://stellar.expert/explorer/testnet/tx/9adcccb2b8edc129c8d6c584b3b458a942e0c9a70b4513bcc8a70cca716a81ad) |
| Borrow a real proof | a genuine attestation from another repository (Reflector's) | failed, `#3` WrongRepo [1f4fcaa8…](https://stellar.expert/explorer/testnet/tx/1f4fcaa85c171bb00bbce4dda683e29bd5709eae3faef39ac53e3c74f1ebbb4e) |
| Roll back to an older release (here v1.0.0) | the genuine, older release | failed, `#10` Downgrade [a9af61a4…](https://stellar.expert/explorer/testnet/tx/a9af61a4ca8cd7b63e3b1d66b0615a473fb5752fae11da5510263d6c4e8be390) |
| Change the rules | `propose_policy` pointing at another repo | only a *pending* change that waits 17280 ledgers (about a day) in public and applies only with the guardian's on-chain approval; here the guardian cancels it [f1daa0af…](https://stellar.expert/explorer/testnet/tx/f1daa0af7b567c8b000fe7e21291a0eb096eb598018025b3a238755b3d25fa0d), [734b5fa0…](https://stellar.expert/explorer/testnet/tx/734b5fa01ebec16b180611a0148527b26f9ce3ee2e3c52b561c0b4d46405d684) |
| Push a release from a hacked laptop | v99.0.0, tagged on an unmerged branch and really built and attested by GitHub staged [180cb402…](https://stellar.expert/explorer/testnet/tx/180cb4024e4697f6f5887552c08f85de3ed1c39404a4615dc5c8d7152200c743); run as soon as the delay is over, without the guardian's approval: failed, `#26` NotApproved [9b803839…](https://stellar.expert/explorer/testnet/tx/9b8038390609866f50ec9bbc5f07e7e02f3a58d7bf4960d73b4559e9cfcecef8); the guardian bot sees the commit is not on main and vetoes it [b179d700…](https://stellar.expert/explorer/testnet/tx/b179d70020244820cfd7e4e840ef78eab14445f58f735ac7696d8b4c100a7beb) |
| Install the next release | the next tag of [lock-demo-vault](https://github.com/ToukoUrsin/lock-demo-vault), built and attested by its [release workflow](https://github.com/ToukoUrsin/lock-demo-vault/blob/main/.github/workflows/release.yml) staged [68a62ee7…](https://stellar.expert/explorer/testnet/tx/68a62ee725a7c05c9ad8ae8b7675124fdb07233fba60f7f0d1c1d2a5ff377fe7), approved by the guardian on-chain [c4040d3e…](https://stellar.expert/explorer/testnet/tx/c4040d3e43aaa602daeb3af666b949bd25dd3f68ac956ef7914b478a744265be), then after 2 ledgers one transaction switches all 200 contracts [fe07e3d7…](https://stellar.expert/explorer/testnet/tx/fe07e3d7a38d757981efa197055d1385d3b3eb9b5ab1dd8c49e7e82189f220d7) |

Refusals are submitted on purpose (not just simulated), so each one is a failed transaction anyone can open on stellar.expert. "Verify any release" on the site is the one read-only part: it runs the deployed verifier as a simulation (no fee, no transaction) on any public GitHub release you name. The transactions in the film were made on the previous fleet ([CDVOK3XO…](https://stellar.expert/explorer/testnet/contract/CDVOK3XORBEQDPM4CA7EGZDNJ3BHOMPHOZ5FTFWMHF2BSMPYEGCKH6PN), same verifier, all 47 demo releases installed by visitors; [deploy/history/testnet-2026-12-19.json](deploy/history/testnet-2026-12-19.json)) (backdoor refused [fd95d5cc…](https://stellar.expert/explorer/testnet/tx/fd95d5cc39e7a534830acb77edb60839278fbbd1aa2363d663278f2c9be769ec), forge refused [9adcccb2…](https://stellar.expert/explorer/testnet/tx/9adcccb2b8edc129c8d6c584b3b458a942e0c9a70b4513bcc8a70cca716a81ad), v1.5.0 to all 200 [d07885c5…](https://stellar.expert/explorer/testnet/tx/d07885c51335b346934d69a32783a8f8de8db47eaf7b3baf254646849ebcd3e2)). Earlier deployments of the same contracts are in [deploy/history](deploy/history).

### Lock your own contract (you hold the key)

The section "Lock your own contract" on the site gives you the owner key yourself. Your browser makes an Ed25519 key with WebCrypto (not exportable; it never leaves the browser). The server deploys a fresh lock-demo-vault v2.0.0 on testnet whose admin is a new Provenance Account owned by your public key, pays the fees from a new Friendbot account, and sends your browser each Soroban authorization to sign ([web/api.mjs](web/api.mjs), `/api/own/*`). The browser does not sign blind: it receives the authorization preimage, hashes it itself, checks the hash is the payload, decodes the call and signs only a testnet call on your own vault or account, showing what it signed. With your own key: a backdoor upgrade fails (`#31` NotStaged), `set_admin(thief)` fails (`#30` NotAllowed), `set_fee` passes, the hacked-laptop v99.0.0 can be staged but your signed upgrade is refused (`#36` NotApproved) and the guardian vetoes it, and the next real release installs after you stage it and the guardian approves. The guardian is still the demo's.

## Already deployed? Lock it without changing its code

Most upgradeable Soroban contracts already look like this: `admin.require_auth()`, then `update_current_contract_wasm`. For those, nothing in the contract has to change. Hand its admin role to a **Provenance Account** ([contracts/provenance-account](contracts/provenance-account/src/lib.rs)), a Soroban custom account whose `__check_auth` decides what the admin signature may approve:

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

## Strict mode: only merged code, and the contract alone enforces it

The guardian above answers a compromised developer who can push a release tag. A team that releases from its **protected main branch** does not need it: pin the branch instead of a tag prefix. The verifier then requires the certificate's source ref to be exactly `refs/heads/main` (a branch called `main-x` or any tag is `#4` WrongRef), and orders builds of the branch by the time Sigstore's Certificate Transparency log signed the certificate (the verified SCT timestamp, read on-chain as version `0.YYYYMMDD.HHMMSS`), so an older build is `#10` Downgrade. Code that never got through the branch's review rule cannot be built from that ref, so it cannot be installed, whoever holds the keys and with no guardian online. [crates/lock-core/src/verify.rs](crates/lock-core/src/verify.rs); the real-bundle test checks the exact pin and the ordering on all 169 branch builds in the fixtures.

Live on testnet with **verifier v2** [CCFZ7X7F…](https://stellar.expert/explorer/testnet/contract/CCFZ7X7FH7C2KA4LKEGAMVDYJ4FMVUYFNAX7T4SV4HXQ7RQUBFBVZK3Z) and two fleets with `upgrade_delay` 0 (no guardian step), each pinned to a real project's main branch, its release workflow and GitHub-hosted runners. Every build is that project's real, recorded GitHub attestation (this account's own GitHub Actions are billing-locked, re-checked 16 December 2026 on a fresh public repository, so the demo repo cannot produce GitHub-hosted builds):

- **RedStone's Stellar price-feed adapter** (`redstone-finance/redstone-public-contracts`, subject `redstone-adapter_v1.0.0.wasm`): fleet [CC42N567…](https://stellar.expert/explorer/testnet/contract/CC42N567KMJQDN6H3KTHK2DPXZ7S3V557RBLNKUHSJ5AO4FASZXUVE4S) started on RedStone's main build of 23 September 2025; the newer main build installed [b4b68c16…](https://stellar.expert/explorer/testnet/tx/b4b68c16b21a79d14ce6841874d7943560189dc010d78d37b0654f6fb884733c); the older build again: refused, `#10` Downgrade [6b7931b7…](https://stellar.expert/explorer/testnet/tx/6b7931b7d684b6b94ec7e2b29146424260ba25b39632eada1a56845df4711cab); RedStone's own price-feed contract from the same commit: refused, `#18` WrongArtifact [bd3d0d09…](https://stellar.expert/explorer/testnet/tx/bd3d0d0953275f5e4abf83515bc69e480711ff4db4e2d990acae4b5746fb6209).
- **fnando/stellar-hello**, which builds the same workflow from both `main` and tags: fleet [CDLBPDZE…](https://stellar.expert/explorer/testnet/contract/CDLBPDZEZNJHHIODJIM55PQJLIAF64KU5DN6ABR77XJWB2MWGYN2C4PR); newest main build installed [48505cec…](https://stellar.expert/explorer/testnet/tx/48505cec004287ec78e8dd282b8919615a48a0dc21fe2cee141e1e3af6423199); a genuine tag build (refs/tags/v0.0.16): refused, `#4` WrongRef [710a3191…](https://stellar.expert/explorer/testnet/tx/710a3191a0bb8b4117820781d19a700f95e74fcbe0d3273c4ab1ceefdc912c63); an older main build: refused, `#10` Downgrade [df2c3271…](https://stellar.expert/explorer/testnet/tx/df2c327196023f2240b28d784bfb83c085ffb5e1202297f2e9fe81d8110848d3).

`node scripts/deploy-strict.mjs` re-creates both. Limits: branch protection is GitHub's (an admin who bypasses it, or a re-run of an old commit's workflow, which gets a fresh timestamp, still passes; the guardian's "descendant of the installed commit" rule covers the re-run); the demo fleet above stays on tags and a self-hosted runner because of the billing lock.

## Replay: what the lock would have done to real release histories

[scripts/replay.mjs](scripts/replay.mjs) takes every public attested build in the fixtures (502 builds, 151 contracts, 65 repositories; our own demo repo excluded), orders each contract's builds by their CT timestamp, and replays them as upgrades: each build's attestation is checked by the deployed verifier v2 (a testnet simulation, no transaction) and the version rule is applied exactly as the contracts apply it, with the policy that team's **own usual release path** implies (its repository, its usual workflow, its usual ref: vX.Y.Z tags or its main branch pinned exactly, its usual runner). Results ([fixtures/replay.json](fixtures/replay.json), `numbers.json` `replay`):

| | |
|---|---|
| Contract histories lockable as they release today | **111** of 151 (53 repositories) |
| ... that contain at least one upgrade (a later, different build) | **45** |
| ... of those, histories where every upgrade would have passed with no refusal | **36** of 45 (109 upgrades in all lockable histories) |
| Builds the contract would have refused | 70: 43 built by a different workflow than the team's usual one, 19 from another ref (tag builds of a main-branch project, or the reverse), 8 pre-release tags (`v1.1.3-0`) |
| Histories that tag releases another way (`contracts-v0.3.0`, `v1.1`) | 40 contracts in 14 repositories (93 builds): they would release from vX.Y.Z tags or pin their branch first |

Each team's policy is derived from that team's own history (its most common workflow, ref kind and runner), and each history's first build is the starting point, so this measures how often a team's release path would have tripped the lock, not how strong the policy is. 66 of the lockable histories have a single build and could not trip it; of the 45 with a real upgrade, 36 never would have. None of these histories contains a known malicious release; the refusals are the cost side, places where a team's release path changed.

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

The [fleet](contracts/fleet/src/lib.rs) owns the CAP-85 executable ref. Its constructor already requires an attested first release, so every code the fleet ever runs is an attested build. With `upgrade_delay` > 0 an attested upgrade is first staged; it runs (`execute_upgrade`, callable by anyone) only after that many ledgers **and** after the guardian called `approve_upgrade`. The guardian can `veto_upgrade` instead. Silence blocks: if the guardian never approves, nothing installs. That covers what provenance alone cannot: a developer whose laptop is compromised can push a release tag and get a genuine attestation, but the staged release is public and needs a second, independent key. The demo fleet uses 2 ledgers (about 10 s) so visitors can see it; a real deployment would use hours to a day. Members are deployed with `ContractExecutable::ExternalRef(fleet, "fleet")` and have no other code path. Policy changes (including the trust roots and the repository id) are timelocked and need the guardian too: `propose_policy` → wait `delay` ledgers → guardian `approve_policy` → `apply_policy`; without the approval the change never applies, and the guardian can `cancel_policy`. So a stolen admin key cannot repoint the lock at the thief's repository or keys, even if the guardian is asleep. A stolen admin key can also be retired: `propose_admin(new)` → wait → guardian `approve_admin` → `apply_admin`; the guardian can rotate itself with `set_guardian`. Use a multisig (or a Provenance-style custom account) as the guardian: a single stolen guardian key could rotate the role away and freeze upgrades, though it can never install code GitHub did not build. If the guardian key is lost, upgrades stop: silence blocks by design. The Provenance Account has the same path for its owner key (`propose_owner` / `approve_owner` / `apply_owner`).

## Who can change the lock itself

Nobody. The shared verifier ([contracts/verifier](contracts/verifier/src/lib.rs)) has no admin, no storage and no upgrade function: its code is fixed at deployment. The fleet contract ([contracts/fleet](contracts/fleet/src/lib.rs)) and the Provenance Account have no function that replaces their own code; they can change only their policy, rules, admin or owner key, each through the delay and the guardian's on-chain approval. A policy that points at another verifier is such a policy change. To check: the exported functions of each wasm are listed by `stellar contract info interface --wasm out/<name>.wasm`.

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
- Trust roots: GitHub's OIDC issuer, Fulcio (through its Certificate Transparency log) and Rekor, plus the workflow file the policy pins: a team that builds with a shared reusable workflow (for example `stellar-expert/soroban-build-workflow`, used by Reflector and Blend) also trusts that workflow's repository; pin it at a tag or commit (`...release.yml@refs/tags/v22.8.1`) rather than a branch. The Fulcio P-384 signature itself is not re-checked (no Soroban host function for P-384); the CT log's timestamp proves the issuance instead, as Sigstore clients do. Key rotation means a policy update, through the same timelock.
- On-chain, a failed P-256 check stops the transaction with a host error (`Error(Crypto, InvalidInput)`) rather than a contract error code; the off-chain tests report it as `NotFromFulcio`.
- What provenance alone does not stop: malicious code released through your own repository and workflow, for example a tag pushed from a compromised developer laptop. For that the fleet and the account stage every upgrade, and it runs only with the guardian's on-chain approval. The guardian bot ([scripts/guardian.mjs](scripts/guardian.mjs), rule in [guardian.mjs](packages/cli/src/guardian.mjs)) approves a staged release only when its commit is on the repository's default branch and is a descendant of the installed release's commit (so an old commit re-tagged with a higher version is vetoed too), and vetoes the rest. Protect that branch (pull requests with a required review) and the rule means someone reviewed the code; lock-demo-vault's main is protected that way now (its demo releases were pushed before protection was turned on). The demo shows it: tag v99.0.0 was pushed from an unmerged branch, GitHub built and attested it, running it without approval fails, and the guardian vetoes it. In the demo the server runs the guardian with a testnet key; in real use it is a separate key held by another person, service or multisig. If the guardian is offline, upgrades wait. It does not help if an attacker can also merge to the protected branch, or holds both keys. Teams that release from their protected main branch can drop the guardian for this case: see [Strict mode](#strict-mode-only-merged-code-and-the-contract-alone-enforces-it), where the contract itself refuses an unmerged build.
- The demo's releases are built on a self-hosted runner because this GitHub account cannot start hosted runners; the certificate records `runner: self-hosted`. So the demo policy leaves `runner_env` open, and whoever controls that runner could get a valid attestation for any wasm. A real policy pins `runner_env: github-hosted`, as the Reflector account above does.
- Rekor v2 (tile-based) bundles are not supported yet; every GitHub bundle we found uses Rekor v1.
- The demo's admin and guardian keys are testnet keys held by the same server, so in the demo they are not independent (in real use they must be); the page never shows them.

Timeline: the idea, a design write-up and a small feasibility check were done before the submission period; all code in this repository was written in it, from the first commit on 14 December 2026 at 16:02 UTC. Commits land minutes apart because several agents worked in parallel.

Built by AI agents (Claude) run by Touko Ursin. MIT licence.
