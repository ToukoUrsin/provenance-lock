# Provenance Lock

**Steal a Soroban contract's admin key, and you still cannot change its code.**

Live: https://hk-stellar-hacks-full-orb.fly.dev · Code: https://github.com/ToukoUrsin/provenance-lock

In October 2024 malware on three Radiant Capital developers' machines signed malicious transactions in the background, and about $50M was gone. Keys get stolen. On Stellar, whoever holds a contract's admin key can replace its code with anything.

Provenance Lock adds a second requirement a thief cannot meet from a laptop: new wasm must come with a GitHub Actions build attestation from the right repository, release tag and workflow, recorded in Sigstore's public Rekor log, for a newer version. The contract checks that proof itself with Soroban's SHA-256 and secp256r1 host functions: the Certificate Transparency timestamp that proves Fulcio issued the certificate, the certificate's GitHub fields, the DSSE signature, the in-toto subject, the Rekor entry, its RFC 9162 inclusion proof and the signed checkpoint.

**Try it:** 200 testnet contracts share one CAP-85 executable owned by a fleet contract. The site signs with the fleet's admin key. Install a backdoor build, forge GitHub's certificate, borrow Reflector's real attestation, roll back to an older genuine release, push a release from a hacked laptop, or repoint the policy: each lands as a failed transaction on stellar.expert, or as a public, delayed change the guardian stops. Then install the next real release: the fleet checks the proof, waits a short public delay in which a guardian could veto, and one transaction switches all 200 contracts.

**Measured** (numbers.json): 533 of 533 real GitHub build attestations of Soroban release wasms from 66 repositories verify on-chain; 67,140 tampered and 1066 forged copies are all refused; one check costs 12.2% of a transaction's compute budget; 94 attested builds from 31 teams already run on mainnet.

**Already deployed?** No code change: hand the contract's admin role to a Provenance Account, a custom account that signs upgrades only for staged, attested releases and refuses `set_admin`.

**Use it:** one call in your upgrade function (`provenance_lock::require_attested_upgrade`), or own a CAP-85 fleet. Unlike SEP-55, which lets explorers check these attestations after deployment, the contract itself enforces them. Limits: it trusts GitHub, Fulcio and Rekor; it does not stop malicious code released through your own repository and workflow.
