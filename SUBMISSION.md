# Provenance Lock

**Steal a Soroban contract's admin key, and you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In October 2024 malware made Radiant Capital's multisig signers approve malicious transactions; about $50M was gone. On Stellar, a contract's admin key can replace its code with anything.

Provenance Lock adds a requirement a thief cannot meet from a laptop: new wasm needs a GitHub Actions build attestation from the right repository, tag, workflow and artifact, logged in Sigstore's Rekor log, for a newer version. The contract checks the proof itself (CT timestamp, DSSE signature, in-toto subject, Rekor inclusion proof, checkpoint) with SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these attestations; here the contract enforces them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the fleet's admin key, install a backdoor, forge GitHub's cert, borrow another repo's real proof, roll back, push a hacked-laptop release (unmerged, really attested) or repoint the policy: each is a failed transaction on stellar.expert, or a staged change that never runs without the guardian's approval. A real release passes; all 200 switch in one transaction. Or lock your own contract with a browser-made key.

**Already deployed?** No code change: make a Provenance Account the admin. We locked Reflector's real attested oracle v6.0.1 on testnet: a backdoor update_contract fails, and Reflector's own attested v7.1.0 installs after the guardian approves it on-chain.

**Measured** (numbers.json): 533 of 533 real build attestations from 66 Stellar repos verify; 67,140 tampered, 1066 forged copies refused; one check is 12.2% of a transaction's compute; 94 attested builds from 31 projects are already on mainnet.

Limits: it trusts GitHub, Fulcio and Rekor; code merged into your protected branch still passes; it guards the code path, not all admin calls.
