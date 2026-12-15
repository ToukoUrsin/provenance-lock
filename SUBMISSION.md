# Provenance Lock

**Steal a Soroban contract's admin key, and you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In October 2024 malware on three Radiant Capital developers' machines signed malicious transactions in the background, and about $50M was gone. On Stellar, whoever holds a contract's admin key can replace its code with anything.

Provenance Lock adds a requirement a thief cannot meet from a laptop: new wasm must come with a GitHub Actions build attestation from the right repository, tag, workflow and artifact, logged in Sigstore's public Rekor log, for a newer version. The contract checks the proof itself (Fulcio's CT timestamp, DSSE signature, in-toto subject, Rekor inclusion proof and checkpoint) with Soroban's SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these attestations after deployment; here the contract enforces them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the fleet's admin key, install a backdoor, forge GitHub's certificate, borrow Reflector's real proof, roll back, push a release from a hacked laptop or repoint the policy: each is a failed transaction on stellar.expert or a public, delayed change the guardian stops. A real release passes and all 200 switch in one transaction.

**Already deployed?** No code change: make a Provenance Account the contract's admin. It signs upgrades only for staged, attested releases, signs allow-listed calls like set_fee, and refuses set_admin.

**Measured** (numbers.json): 533 of 533 real build attestations from 66 Stellar repos verify; 67,140 tampered and 1066 forged copies refused; one check is 12.2% of a transaction's compute; 94 attested builds from 31 teams already run on mainnet.

Limits: it trusts GitHub, Fulcio and Rekor, and cannot stop malicious code released through your own repository; the delay and guardian veto give watchers a window.
