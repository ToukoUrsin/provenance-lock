# Provenance Lock

**Steal a Soroban contract's admin key: you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In 2024 malware made Radiant Capital's signers hand control to an attacker, who upgraded its contracts; $50M was lost. On Stellar, a contract's admin key can replace its code with anything.

Provenance Lock adds what a thief cannot fake: new wasm needs a GitHub Actions build attestation from the right repository, ref, workflow and artifact, logged in Sigstore's Rekor, newer than the installed one. Contracts check the proof themselves with Soroban's SHA-256 and secp256r1 host functions; SEP-55 only lets explorers do it.

**Same stolen key, two vaults** (5,000 testnet XLM each): the plain one is drained by a backdoor upgrade; the locked one refuses it.

**Try it:** 200 contracts share a CAP-85 executable. With the admin key, install a backdoor, forge GitHub's cert, borrow another repo's proof, roll back, push a hacked-laptop release or repoint the policy: each fails on-chain or never runs without the guardian. A real release switches all 200 in one transaction. Or use your browser's own key.

**Strict mode:** pin the protected main branch; the contract alone refuses other refs, no guardian. Shown with RedStone's builds.

**Already deployed?** Make a Provenance Account the admin, no code change. Our testnet copy of Reflector's oracle: a backdoor fails, its real next release installs.

**Measured** (numbers.json): 533 of 533 real attestations (502 from 65 other teams' repos) verify; 67,140 tampered and 1066 forged copies refused; a check costs 12-13% of a transaction's CPU. Replaying 502 real builds under each team's own release path: 36 of 45 upgrade histories pass unchanged.

Limits: trusts GitHub, Fulcio, Rekor; merged code passes; guards code, not all admin calls. Demo: fleet releases use a self-hosted runner (hosted runners are billing-locked here); one server holds the demo keys.
