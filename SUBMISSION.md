# Provenance Lock

**Steal a Soroban contract's admin key: you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

Keys get stolen: in 2024 malware made Radiant Capital's multisig signers sign a malicious upgrade; $50M was lost. On Stellar, a contract's admin key can replace its code with anything.

Provenance Lock adds what a thief cannot fake: new wasm needs a GitHub Actions build attestation from the right repository, ref, workflow and artifact, logged in Sigstore's Rekor, newer than the installed one. The contract checks the whole proof itself with Soroban's SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these proofs; here the contract enforces them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the admin key, install a backdoor, forge GitHub's cert, borrow another repo's proof, roll back, push a hacked-laptop release or repoint the policy: each fails on-chain, or never runs without the guardian. A real release switches all 200 in one transaction. Or lock your own contract with a browser-made key.

**Strict mode:** pin the protected main branch and the contract alone refuses unmerged builds, no guardian. Live with RedStone's real adapter builds.

**Already deployed?** Make a Provenance Account the admin, no code change. Reflector's attested oracle on testnet: a backdoor fails, its real next release installs.

**Measured** (numbers.json): 533 of 533 real attestations from 66 repos verify; 67,140 tampered and 1066 forged copies refused; one check costs 12-13% of a transaction's CPU; 94 attested builds are on mainnet. Replaying 502 real builds: 102 of 111 lockable release histories pass unchanged.

Limits: trusts GitHub, Fulcio, Rekor; merged code passes; guards code, not all admin calls. Demo: fleet releases use a self-hosted runner (GitHub-hosted is billing-locked here); one server holds the demo keys.
