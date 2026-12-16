# Provenance Lock

**Steal a Soroban contract's admin key: you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In 2024 malware made Radiant Capital's signers hand control to an attacker, who upgraded its contracts; $50M was lost. On Stellar, a contract's admin key can replace its code with anything.

Provenance Lock adds what a thief cannot fake: new wasm needs a GitHub Actions build attestation from the right repository, ref, workflow and artifact, logged in Sigstore's Rekor, newer than the installed one. Contracts check the proof themselves with Soroban's SHA-256 and secp256r1 host functions. SEP-55 lets explorers check these proofs; here contracts enforce them.

**Try it:** 200 testnet contracts share one CAP-85 executable. With the admin key, install a backdoor, forge GitHub's cert, borrow another repo's proof, roll back, push a hacked-laptop release or repoint the policy: each fails on-chain, or never runs without the guardian. A real release switches all 200 in one transaction. Or try it with your browser's own key.

**Strict mode:** pin the protected main branch and the contract alone refuses unmerged builds, no guardian. Shown on our testnet with RedStone's real builds.

**Already deployed?** Make a Provenance Account the admin, no code change. Our testnet copy of Reflector's attested oracle: a backdoor fails, its real next release installs.

**Measured** (numbers.json): 533 of 533 real attestations from 66 repos verify; 67,140 tampered and 1066 forged copies refused; a check costs 12-13% of a transaction's CPU; 94 attested builds are on mainnet. Adoption cost: replaying 502 real builds under each team's own release path, 36 of 45 upgrade histories pass unchanged.

Limits: trusts GitHub, Fulcio, Rekor; merged code passes; guards code, not all admin calls. Demo: fleet releases use a self-hosted runner (GitHub-hosted is billing-locked here); one server holds the demo keys.
