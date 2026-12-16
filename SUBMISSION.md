# Provenance Lock

**Steal a Soroban contract's admin key: you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In October 2024 malware made Radiant Capital's multisig signers sign malicious transactions; $50M was lost. On Stellar, a contract's admin key can replace its code with anything.

Provenance Lock adds what a thief cannot fake from a laptop: new wasm needs a GitHub Actions build attestation from the right repository, tag, workflow and artifact, logged in Sigstore's Rekor, for a newer version. The contract checks the whole proof itself with Soroban's SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these proofs; here the contract enforces them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the admin key, install a backdoor, forge GitHub's cert, borrow another repo's proof, roll back, push a hacked-laptop release (unmerged, really attested) or repoint the policy: each is a failed transaction on stellar.expert, or a staged change that never runs without the guardian. A real release passes; all 200 switch in one transaction. Or lock your own contract with a browser-made key.

**Already deployed?** No code change: make a Provenance Account the admin. We locked Reflector's attested oracle v6.0.1 on testnet: a backdoor update_contract fails, and Reflector's own attested v7.1.0 installs after the guardian approves it on-chain.

**Measured** (numbers.json): 533 of 533 real build attestations from 66 Stellar repos verify; 67,140 tampered and 1066 forged copies refused; one check costs 12-13% of a transaction's CPU; 94 attested builds from 31 projects are on mainnet.

Limits: it trusts GitHub, Fulcio and Rekor; code merged into your protected branch passes; it guards the code path, not all admin calls. Demo: fleet releases use a self-hosted runner (the Reflector lock pins GitHub-hosted); one server holds the demo's admin and guardian keys.
