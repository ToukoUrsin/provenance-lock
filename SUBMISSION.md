# Provenance Lock

**On Stellar mainnet today, one on-chain signer can replace the code of the contract that can mint PYUSD, and of the SolvBTC, deJTRSY and deJAAA token contracts. Steal a key like that and you can install any code. Provenance Lock stops you.**

It is for teams with an upgradeable contract on Stellar: lending pools, oracles, vaults, token issuers.

- Try it: https://hk-stellar-hacks-full-orb.fly.dev (200 live testnet contracts, no wallet needed)
- Film: https://youtu.be/0lFxa8ILPks (2:34)
- Code: https://github.com/ToukoUrsin/provenance-lock
- Run it yourself: clone the repository, then `npm install && npm run demo` (Node 22.12+ only; about a minute)

## The problem

We simulated upgrades on mainnet with another project's code and read whose signature they asked for. PYUSD's admin contract, which can mint the token (101.8 million on Stellar) and sets its mint limits, asks for one signer. So do SolvBTC, deJTRSY and deJAAA. USDC's asks for 2 of 4. Of the 942 contracts with their own code active on mainnet in 24 hours, one signer can replace the code of **101** in one call.

This is what the network would accept, not a flaw or a theft, and the chain cannot show how a key is kept. **Paste any contract address into the site** and it answers live: who can replace this code?

It has gone wrong elsewhere. In October 2024 malware fooled Radiant Capital's signers. The attacker took control of the contracts, upgraded the lending pools to a malicious version and took about $50 million ([SecurityWeek](https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/), [Halborn](https://www.halborn.com/blog/post/explained-the-radiant-capital-hack-october-2024)). They had a multisig. A multisig counts signatures; it cannot tell what code it is approving. That was on EVM chains; we found no public case on Soroban yet.

## What it does

A locked contract asks for one more thing: GitHub's signed proof that the new wasm was built by your repository's release workflow. The contract checks that proof itself, on-chain.

We gave the same stolen key to two testnet vaults holding 5,000 test XLM each. The [plain vault](https://stellar.expert/explorer/testnet/contract/CD54POZNTYQ463PZQPYBLIMI6VOFVBGONEIV7GT5MOQXTAOYVFNVZGHP) took the backdoor and was emptied. The [locked vault](https://stellar.expert/explorer/testnet/contract/CBIEAS76URWTT6CCKBTSUI7PUX2B5NRBC4REVAZOAU7SPA5BUP447SUQ) refused it and still holds every coin.

## Lock a contract you already run

```
npx provenance-lock lock --contract C... --repo OWNER/REPO --guardian G...
npx provenance-lock handover
```

Run them inside a clone of the repository, after `npm install`; the package is not on npm. They work on testnet today. The first reads your newest release and its proof, and creates an account that accepts only builds like it. The second makes that account your contract's admin. Your code does not change, and your old admin key can no longer install anything alone.

The site shows the plan and the command for any contract you paste in. For PYUSD's admin contract, SolvBTC, deJTRSY and deJAAA we also made new contracts from exactly their mainnet code on a local test network and locked them: a backdoor signed with the admin key was refused, and an approved release installed. In a second count, simulation found a way to lock 62 of 95 one-signer contracts as they are.

`npx provenance-lock practice` gives you a testnet contract to try it on. The whole path took 60 seconds from a fresh clone.

## Try to break it

The site hands you the admin key of 200 contracts. Every button is a real transaction you can open on stellar.expert:

- Install a backdoor: refused.
- Forge GitHub's certificate with every field copied: refused.
- Borrow another project's real proof: refused.
- Roll back to an old release: refused.
- Push a real release from a hacked laptop: it waits for a second key, the guardian, and is vetoed.
- Install the next real release: the proof passes, the guardian approves, one transaction updates all 200.

You can also hold the key yourself: your browser makes it, you get your own locked contract, and your own signature still cannot install the backdoor.

## How a team uses it

- **New contract:** add one call to `upgrade`.
- **Already deployed:** the two commands above. A contract with no call that hands its admin role over needs one ordinary upgrade first. On mainnet the command prints the plan and sends nothing, because the lock is not audited.
- **Releasing:** tag as usual, with GitHub's attestation step in the workflow. Then `stage`, the guardian's `approve`, and `upgrade`.

## What is new for Stellar

More signers decide who may approve an upgrade. This decides what they can approve: only code with a proof that the team's own release built it.

SEP-55 uses these GitHub proofs so an explorer can show where deployed code came from. Here the contract itself checks the proof before its code can change: the certificate log's signature, the signed build statement, the Rekor inclusion proof and checkpoint, the repository, the workflow and the version. It uses Soroban's SHA-256 and secp256r1 host functions and takes about 12% of one transaction's CPU limit. The 200 contracts share one executable through CAP-85 from this year's Protocol 28, close to the Ideas tab's "One update, whole fleet".

## Does it fit how teams release today?

We collected every public proof of a Soroban build we could find: **502 of 502 from 65 other projects pass.** Replaying them as upgrades under each team's own release habits, 36 of the 45 contracts with an upgrade would have passed with no change. These teams make the proof already; none of them uses this project yet.

## Contracts on testnet

- Verifier: `CBFXKRLBFXXQ3LX63RFRJM75SD2TKJ5CJTIFDXE7SCTEIBXT6J5WMLQH`
- Demo fleet: `CAMCYU4NPUKPLYCRB6IKXYI6EIP3X3OKTTSGCMCF5WP6WUOUUPSP6ZOZ`
- Backdoor refused by the locked vault: `a86a67245c66b1ac6824bbc30f3448d2546f74b65468a125ac339cc5300a3af0`
- Locked from the command line: `CBKWDJUWNE3LQV7BRPNTUW7S67ZZOR4ICACIXWWWRSBCGRCHMPPHQOLZ`, backdoor refused in `d415684d92d051f1cc7a4168932242406b02d2414724f3f5212105470a22b216`
- Release installed to all 200: `41f40c31a187e2af7ba81153f4586c050fa447965ba62feb75a439f53659859d`

## Limits

The lock is on testnet only and not audited; the mainnet part only reads. It trusts GitHub, Sigstore and the workflow you pin. It guards the code, not every admin power, and it cannot stop bad code your team merges. In this demo one server holds both the admin and the guardian key, and our demo releases come from a self-hosted runner, because this GitHub account cannot start hosted ones. In real use the guardian is someone else's key and the policy requires GitHub's own runners.
