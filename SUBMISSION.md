# Provenance Lock

**Steal a Soroban contract's admin key, and you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In October 2024 malware on three Radiant Capital developers' machines signed malicious transactions in the background, and about $50M was gone. On Stellar, whoever holds a contract's admin key can replace its code with anything.

Provenance Lock adds a requirement a thief cannot meet from a laptop: new wasm must come with a GitHub Actions build attestation from the right repository, tag, workflow and artifact, logged in Sigstore's public Rekor log, for a newer version. The contract checks the proof itself (Fulcio's CT timestamp, DSSE signature, in-toto subject, Rekor inclusion proof and checkpoint) with Soroban's SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these attestations; here the contract enforces them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the fleet's admin key, install a backdoor, forge GitHub's certificate, borrow Reflector's real proof, roll back, push a release from a hacked laptop (an unmerged commit GitHub really attested) or repoint the policy: each is a failed transaction on stellar.expert, or a public, delayed change the guardian bot vetoes. A real release passes and all 200 switch in one transaction.

**Already deployed?** No code change: make a Provenance Account the admin. We locked Reflector's real attested oracle release v6.0.1 on testnet this way: a backdoor update_contract fails, and Reflector's own attested v7.1.0 installs after a guardian check.

**Measured** (numbers.json): 533 of 533 real build attestations from 66 Stellar repos verify; 67,140 tampered and 1066 forged copies refused; one check is 12.2% of a transaction's compute; 94 attested builds from 31 projects already run on mainnet.

Limits: it trusts GitHub, Fulcio and Rekor; code merged into your own protected branch still passes.
