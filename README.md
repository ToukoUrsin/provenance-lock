# Provenance Lock

**On Stellar mainnet today, one on-chain signer can replace the code of the contract that can mint PYUSD, and of the SolvBTC, deJTRSY and deJAAA token contracts. Steal a key like that and you can install any code. Provenance Lock stops you.**

It is for teams with an upgradeable contract on Stellar: lending pools, oracles, vaults, token issuers. A locked contract accepts new wasm only with GitHub's signed proof that your repository's release workflow built it, and the contract checks that proof itself, on-chain. A contract you already run can be locked from the command line, without changing its code: [how](#lock-a-contract-you-already-run).

**Try it: https://hk-stellar-hacks-full-orb.fly.dev** (200 testnet contracts, real transactions, no wallet). Film: https://youtu.be/fjSuovUb8Aw (3:13)

## Who can replace the code of live contracts?

We simulated each contract's upgrade on mainnet with another project's code and read whose signature it asked for (22 December 2026, read-only, nothing signed or sent):

| Token | On Stellar | Who can replace the code | Checked contract |
|---|---|---|---|
| PYUSD | 101.8 million | **one signer**, [GBBTCFCN…](https://stellar.expert/explorer/public/account/GBBTCFCNG3YHPZSEPOR3RKCW4HFJQDVAEGFQZ5GS6R7SDK3AQZ5Z2LGW) | [CAKBVGHJ…](https://stellar.expert/explorer/public/contract/CAKBVGHJIK2HPP5JPT2UOP27O2IMKIUUCFGP3LOOMGCZLE3NP73Z44H6), PYUSD's admin contract: it can mint, and its code sets the mint limits |
| SolvBTC | 273 | **one signer**, [GCM5S5UW…](https://stellar.expert/explorer/public/account/GCM5S5UWZTXBGDKVTAOTIGBBDZ3RY6Z57MUFKFCS22H7LEMKILOFGJOR) | [CBIJBDNZ…](https://stellar.expert/explorer/public/contract/CBIJBDNZNF4X35BJ4FFZWCDBSCKOP5NB4PLG4SNENRMLAPYG4P5FM6VN), the token |
| deJTRSY | 7.6 million | **one signer**, [GAZ4HCTW…](https://stellar.expert/explorer/public/account/GAZ4HCTWWUAMVV5RXMUARAO3CGJYA77DTKPOXF45BOXSOG6CJ2L4CWIK) | [CBI7UCH5…](https://stellar.expert/explorer/public/contract/CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV), the token |
| deJAAA | 17.9 million | **one signer**, the same one | [CC64WBDG…](https://stellar.expert/explorer/public/contract/CC64WBDGS6QQP22QTTIACYIXT3WF7BBQEYOQPLTP7GTKYY7PZ74QYGSL), the token |
| USDC, to compare | 421.8 million | 2 of 4 signers | [CCPLJV7A…](https://stellar.expert/explorer/public/contract/CCPLJV7AKKFIE4LXFVUWZXDI2HNLEC7U3CQHAMVDLYHQFGMGVTCR4D5W), USDC's admin contract |

**All four can be locked as they are.** `provenance-lock lock --network mainnet --contract C...` finds the calls their admin would sign, by simulation on the live contract, and sends nothing. We then made new contracts from exactly the same code on a local test network and ran the lock on them: each hand-over worked, a backdoor signed with the admin key was refused, and an approved release installed ([deploy/live-code.json](deploy/live-code.json)).

One signer is a common setup: of the 942 contracts with their own code that were active on mainnet in 24 hours, one signer can replace the code of **101** in one call. In a second count the same day it was 95 of 938, and the command found a way to lock 62 of those 95 as they are. Most of the others have no call that hands their admin role over, so they would need one ordinary upgrade first.

This is what the network would accept, not a flaw or a theft. The chain cannot show how a key is kept: it may be split between people or held in secure hardware. None of these teams is involved in this project. Ask about any contract on the [site](https://hk-stellar-hacks-full-orb.fly.dev/#check), or run `node scripts/exposure.mjs C...`. The method and the full count are in [docs/EVIDENCE.md](docs/EVIDENCE.md#who-can-replace-the-code-of-live-mainnet-contracts).

## Has it happened?

In October 2024 malware on three developers' machines got Radiant Capital's signers to approve transactions they could not see. The attacker took control of the contracts, upgraded the lending pools to a malicious version and took about $50 million ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/), [Halborn](https://www.halborn.com/blog/post/explained-the-radiant-capital-hack-october-2024)). Radiant had a multisig. A multisig counts signatures; it cannot tell what code it is approving.

That was on EVM chains. On Stellar the same door is one call: whoever holds the admin key of an ordinary upgradeable contract can call `update_current_contract_wasm` with any code. We found no public case of it happening on Soroban yet.

## See it: one stolen key, two vaults

Two testnet vaults ran the same release and held 5,000 test XLM each. The same key signed the same backdoor upgrade on both.

| | Plain vault [CD54POZN…](https://stellar.expert/explorer/testnet/contract/CD54POZNTYQ463PZQPYBLIMI6VOFVBGONEIV7GT5MOQXTAOYVFNVZGHP) | Locked vault [CBIEAS76…](https://stellar.expert/explorer/testnet/contract/CBIEAS76URWTT6CCKBTSUI7PUX2B5NRBC4REVAZOAU7SPA5BUP447SUQ) |
|---|---|---|
| Backdoor upgrade | succeeded [8182f7ed…](https://stellar.expert/explorer/testnet/tx/8182f7ed727cb125bb9dca85d1a924b8ba170468f7f052a6d5e77d3f9af8d700) | refused, `#31` NotStaged [a86a6724…](https://stellar.expert/explorer/testnet/tx/a86a67245c66b1ac6824bbc30f3448d2546f74b65468a125ac339cc5300a3af0) |
| Balance now | **0** ([drained](https://stellar.expert/explorer/testnet/tx/3229334c2a60533a79b68f0e6d8593198d64682b1b49b964ae3fe40399c622fc)) | **5,000 XLM** |

## How to run

The whole demo on your machine, with your own testnet keys and your own contracts. Needs Node 22.12+ only, no environment variables; it takes about a minute.

```sh
git clone https://github.com/ToukoUrsin/provenance-lock && cd provenance-lock
npm install
npm run demo        # funds two keys with Friendbot, deploys a fleet and a locked contract, serves http://localhost:8080
```

Build the contracts and run every test (Rust with `wasm32v1-none`, Stellar CLI 30.0.1; about 5 minutes on 8 cores):

```sh
npm test            # the command line's decisions (a few seconds, no network)
make test           # contract logic, 533 real attestations through the compiled verifier, 67,140 tampered copies
make measure        # writes numbers.json, where every number here comes from
node scripts/replay.mjs   # replays the 502 real builds as upgrades (testnet simulation, about 2 minutes)
node scripts/exposure.mjs # who can replace the code of the mainnet contracts above (read-only, a minute; --census: about 10 minutes)
```

## Lock a contract you already run

Run these commands inside this clone, after `npm install`. The package is not published on npm, so `npx provenance-lock` anywhere else would not be ours.

A [Provenance Account](contracts/provenance-account/src/lib.rs) becomes your contract's admin. It signs an upgrade only for a build with GitHub's proof from your repository, after a waiting time and with the approval of a second key, the guardian. Your contract's code does not change.

Try it on testnet first. `practice` makes two test keys and an ordinary upgradeable contract (an older build of RedStone's price-feed adapter, which has newer releases with GitHub's proof), and prints the `lock` command for it. No accounts, tokens or variables needed; from a fresh clone these seven commands took 60 seconds, on [CBKWDJUW…](https://stellar.expert/explorer/testnet/contract/CBKWDJUWNE3LQV7BRPNTUW7S67ZZOR4ICACIXWWWRSBCGRCHMPPHQOLZ). RedStone is not involved in this project.

```sh
npx provenance-lock practice
npx provenance-lock lock --contract C... --repo OWNER/REPO --guardian G...   # printed for you by practice
npx provenance-lock handover
npx provenance-lock attack
npx provenance-lock stage
npx provenance-lock approve
npx provenance-lock upgrade
```

| Command | Who signs | What happens | Example |
|---|---|---|---|
| `lock` | today's admin | reads your newest release and its proof, creates an account with exactly those rules (repository, tag or branch, workflow, GitHub-hosted runner, file name). Your contract is not touched | [CBVDOZ5T…](https://stellar.expert/explorer/testnet/contract/CBVDOZ5TY3L5QITYT77CCJKKIWQ5HCCSSXWBYUY4VXKIRYZZDKCKLZ4U) |
| `handover` | today's admin | checks that the account would accept your release, makes it the admin, then simulates an upgrade to confirm that only the account can sign one | [eabc07e7…](https://stellar.expert/explorer/testnet/tx/eabc07e70c3f921cfe989dd1512859c871996bf789065d4989687cf169b8f61f) |
| `attack` | today's admin | signs an upgrade to other code with the real key: refused, `#31` | [d415684d…](https://stellar.expert/explorer/testnet/tx/d415684d92d051f1cc7a4168932242406b02d2414724f3f5212105470a22b216) |
| `stage` | owner | puts a release and its proof on-chain; the verifier checks it | [dbf8ffda…](https://stellar.expert/explorer/testnet/tx/dbf8ffda51673b5857c53ac94f064ae430768e69c25e0cd43d9762dd6dc60a25) |
| `approve` or `veto` | guardian | checks on GitHub that the commit is merged, then answers on-chain | [6cf7ea84…](https://stellar.expert/explorer/testnet/tx/6cf7ea840e3a15d064601cdc0d3b3f8c23ad6e04c37013866ca81dd3df9410f2) |
| `upgrade` | owner | installs the approved release | [4c055ea4…](https://stellar.expert/explorer/testnet/tx/4c055ea442abb30c21e7ffaf733f3b658b29353400f92aaf2cf303856ced9039) |

For your own contract, put the admin's key in `STELLAR_SECRET` and add:

- `--allow set_fee,pause`: admin calls the owner's key may still make alone. Every other admin call is refused, and the command lists the ones you left out. Calls that could take the lock off are never accepted here.
- `--artifact NAME`: which file, when your repository releases several contracts.
- `--delay LEDGERS`: the waiting time before an upgrade (default 720, about an hour).

`provenance-lock.json` keeps the addresses; commit it. `npx provenance-lock status` shows who can replace the code now. To leave the lock again, propose it with `allow --fns set_admin`: it waits about a day and needs the guardian.

**On mainnet** `lock` prints the plan for any contract and sends nothing, because the contracts are not audited. The site shows the same plan and command under each answer.

## What you can try on the site

You get the fleet's admin key. Each button is a real transaction:

| You try | The contract answers | Example |
|---|---|---|
| Install a backdoor | refused, `#5`: no proof names this wasm | [497bc6d4…](https://stellar.expert/explorer/testnet/tx/497bc6d4aa7c5fdcc288cf5879eb3daa9e40a9186e1207608999ee599c74f21f) |
| Forge GitHub's certificate | refused: Sigstore's certificate log never signed it | [f4692ea0…](https://stellar.expert/explorer/testnet/tx/f4692ea0c502894f92ba3227e8e25efe467c2bb60e6fd811cfe3fcb6c7a1db74) |
| Borrow another project's real proof | refused, `#3`: wrong repository | [e77b43e3…](https://stellar.expert/explorer/testnet/tx/e77b43e3a09e79ec0488610537b1b65f907a57b076a93f8b9a2f99cde5d1fadc) |
| Roll back to an old release | refused, `#10`: not newer | [a16ad780…](https://stellar.expert/explorer/testnet/tx/a16ad780beb70a54f83029ff4210a298765c5b19930587b93cffbd851b340d0a) |
| Push a real release from a hacked laptop | staged, refused without the guardian's approval (`#26`), then vetoed | [73443c4d…](https://stellar.expert/explorer/testnet/tx/73443c4d3eea68758c858e062d42686e94611eb11e0c46b0cbc9f270de6b0547) |
| Repoint the lock at your repository | waits about a day in public, needs the guardian; cancelled | [4c742378…](https://stellar.expert/explorer/testnet/tx/4c742378707d16aa9d246f5934f200c6ae995904dddc01264af89f497e8613cb) |
| Install the next real release | proof checked, guardian approves, one transaction switches all 200 contracts | [41f40c31…](https://stellar.expert/explorer/testnet/tx/41f40c31a187e2af7ba81153f4586c050fa447965ba62feb75a439f53659859d) |

Or press "Make my key and my contract": your browser makes the owner key, the server deploys a contract locked to it, and your own signature still cannot install the backdoor.

## Use it in a new contract

Add one call to `upgrade` ([full example](contracts/locked-counter/src/lib.rs)):

```rust
pub fn upgrade(env: Env, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
    admin(&env).require_auth();
    provenance_lock::require_attested_upgrade(&env, &verifier(&env), &policy(&env), &wasm_hash, &bundle)
}
```

**To ship a release**, let your workflow run `actions/attest-build-provenance` on the wasm ([example workflow](examples/release.yml)), then:

```sh
STELLAR_SECRET=S... npx provenance-lock upgrade --contract C... --repo OWNER/REPO --tag v1.2.0 --asset my_contract.wasm
```

The policy you set pins the repository id, the ref (`refs/tags/v`, or exactly `refs/heads/main`), the workflow, the runner type and the artifact name.

## How it works

```
your repo ─► GitHub Actions builds the wasm ─► Fulcio certificate + signed statement ─► Rekor public log
                                                                                             │
admin signs upgrade(wasm, proof) ─► contract ─► shared verifier checks every step ◄──────────┘
                                                      └─► only then the code changes
```

The [verifier](contracts/verifier/src/lib.rs) uses Soroban's SHA-256 and secp256r1 host functions to check that Fulcio really issued the certificate (through the Certificate Transparency log's signature), that it names your repository, ref and workflow, that the signed statement names this wasm, that the entry is in Rekor (inclusion proof and signed checkpoint), and that the release is newer than the installed one. It has no admin and no upgrade function.

GitHub's proof alone does not stop someone who pushes a release from a hacked laptop. So each release is staged and needs a second, independent key, the guardian. A team that releases from a protected main branch can pin that branch and skip the guardian ("strict mode").

The demo fleet uses CAP-85 (Protocol 28): 200 contracts point at one executable, so one checked upgrade covers all of them (close to the hackathon's own idea "One update, whole fleet").

SEP-55 uses the same GitHub proofs so explorers can show where a contract came from after it is deployed. Provenance Lock makes the proof a condition of the upgrade itself. More: [docs/DESIGN.md](docs/DESIGN.md).

## Measured

From [numbers.json](numbers.json):

- **502 of 502** real build proofs from 65 other Stellar projects pass the compiled verifier (plus 31 from our own demo repository: 533 in the fixtures).
- 67,140 copies with one byte changed: all refused.
- One check costs 12.2% of a transaction's CPU limit (median; at most 13.1%).
- Adoption cost, by replaying those 502 builds under each team's own release habits: of the 45 contract histories with an upgrade, 36 would have passed unchanged; 40 of all 151 contracts would first have to change how they tag releases.
- 94 builds with such proofs, from 31 repositories, are already uploaded to Stellar mainnet. Those teams make the proof today; none of them uses this project.

## Contracts on testnet

| | |
|---|---|
| Verifier, used by the command line | [CBJMKHQY…](https://stellar.expert/explorer/testnet/contract/CBJMKHQYZ5EICXFZ67Q667R2AZFJNMKOLRTGYBE6PPPAHNT4WMO5M6CO) |
| Verifier, used by the demo fleet (an earlier build: it matches the whole file name, not its start) | [CBFXKRLB…](https://stellar.expert/explorer/testnet/contract/CBFXKRLBFXXQ3LX63RFRJM75SD2TKJ5CJTIFDXE7SCTEIBXT6J5WMLQH) |
| Demo fleet (200 members) | [CAMCYU4N…](https://stellar.expert/explorer/testnet/contract/CAMCYU4NPUKPLYCRB6IKXYI6EIP3X3OKTTSGCMCF5WP6WUOUUPSP6ZOZ) |
| Provenance Account and its contract | [CDF5V667…](https://stellar.expert/explorer/testnet/contract/CDF5V667QR4ZBMJ3VPJ52EZYS7FIFMZQEEQVWL5B3X47W26XYXMQEA6U), [CCP7BXOU…](https://stellar.expert/explorer/testnet/contract/CCP7BXOU2SCAJLV67Y5SF2RHGHFVIVJE652MUYY5QCVXSMAUNWQR2KDB) |
| Reflector's oracle, our copy | [CBJ2GK5B…](https://stellar.expert/explorer/testnet/contract/CBJ2GK5B2LD3EHJ6QOGT35P22DSQI6Z6CYPAOI4FHZH7SZBLKBBFX2MA) |
| Strict mode, RedStone's builds | [CC42N567…](https://stellar.expert/explorer/testnet/contract/CC42N567KMJQDN6H3KTHK2DPXZ7S3V557RBLNKUHSJ5AO4FASZXUVE4S) |

All ids are in [deploy/testnet.json](deploy/testnet.json); every transaction is explained in [docs/EVIDENCE.md](docs/EVIDENCE.md). When visitors have installed all demo releases, the server deploys a fresh fleet and the site shows its address.

## Limits

- Testnet only, not audited, and no team uses it yet.
- It trusts GitHub, Fulcio and Rekor, and the workflow you pin. The Fulcio signature itself (P-384) is not re-checked; the certificate log's signature stands in for it.
- It guards the code, not every admin power: calls on the allow-list still work with a stolen key.
- A contract can be locked as it is only if it has a call that hands its admin role to another address and upgrades in one call. Reflector's live oracles have no such call; on our copy the account was made admin at setup.
- If the guardian's key is lost, nothing can be upgraded any more. Use a multisig or a contract as the guardian.
- Malicious code that is reviewed and merged passes.
- In this demo one server holds both the admin and the guardian key, and our releases are built on a self-hosted runner because this GitHub account cannot start hosted ones. In real use the guardian is someone else's key and the policy pins `github-hosted`, as the Reflector and RedStone examples do.
- Testnet's storage has been over its target size since at least 22 December 2026, so anything that creates a contract there costs hundreds of test XLM. The commands pay it from new Friendbot accounts; if the price keeps climbing, they will say so.
- Rekor v2 proofs are not supported yet; every GitHub proof we found uses v1.

## Code

| Path | What |
|---|---|
| `crates/lock-core` | the verification itself, `no_std`: DER, JSON, Merkle, all checks |
| `crates/provenance-lock` | the library your contract calls |
| `contracts/` | verifier, fleet, Provenance Account, the one-call example, the demo's attacker builds |
| `packages/cli` | the `provenance-lock` command: `plan.mjs` finds how a contract can be locked, `lock.mjs` runs the steps, `who.mjs` answers who can replace the code |
| `web`, `scripts` | the demo site; deploy, measure, replay and guardian scripts |
| `fixtures` | the 533 real proofs and Sigstore's public keys |

All code was written in the submission period, from the first commit on 14 December 2026 at 16:02 UTC; the idea and a feasibility check came before it.

Built by Touko Ursin with AI agents (Claude). MIT licence.
