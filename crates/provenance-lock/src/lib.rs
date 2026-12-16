//! Provenance Lock for Soroban contracts.
//!
//! Add one line before you change your code and a stolen admin key stops being enough:
//!
//! ```ignore
//! pub fn upgrade(env: Env, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
//!     admin(&env).require_auth();
//!     provenance_lock::require_attested_upgrade(&env, &verifier(&env), &policy(&env), &wasm_hash, &bundle)
//! }
//! ```
//!
//! The shared verifier contract checks that GitHub Actions built `wasm_hash` in the repository,
//! from the ref and with the workflow your [`Policy`] pins, and that the attestation is in
//! Sigstore's public Rekor log. Release versions must go up.
#![no_std]
use soroban_sdk::{contractclient, contracterror, contractevent, contracttype, panic_with_error, symbol_short, Address, Bytes, BytesN, ContractExecutable, Env, String, Vec};

/// Emitted by [`require_attested_upgrade`] when a contract replaces its own code.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttestedUpgrade {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub git_ref: String,
    pub rekor_leaf_index: u64,
}

/// Contract errors. 1-16 are lock_core::Error with the same numbers (the verifier maps them).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum LockError {
    BadCert = 1,
    WrongIssuer = 2,
    WrongRepo = 3,
    WrongRef = 4,
    SubjectMismatch = 5,
    BadSignature = 6,
    BodyMismatch = 7,
    NotInLog = 8,
    BadCheckpoint = 9,
    Downgrade = 10,
    WrongWorkflow = 11,
    WrongRunner = 12,
    BadStatement = 13,
    BadBundle = 14,
    WrongPredicate = 15,
    NotATag = 16,
    NotFromFulcio = 17,
    WrongArtifact = 18,
    /// No policy change is waiting.
    NothingPending = 21,
    /// The policy change's waiting time has not passed yet.
    TooEarly = 22,
    /// Another policy change is already waiting.
    AlreadyPending = 23,
    /// No upgrade is staged.
    NothingStaged = 24,
    /// An upgrade is already staged.
    AlreadyStaged = 25,
    /// A staged upgrade has no approval from the guardian yet.
    NotApproved = 26,
}

/// What a contract owner pins (see lock_core::Policy). Empty bytes in `workflow_prefix` or
/// `runner_env` accept any value.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub issuer: Bytes,
    pub repo_id: Bytes,
    pub ref_prefix: Bytes,
    pub workflow_prefix: Bytes,
    pub runner_env: Bytes,
    /// The artifact's file name in the attestation subject (`pool.wasm`), or empty for any.
    pub subject_name: Bytes,
    pub rekor_key: BytesN<65>,
    /// Sigstore's Certificate Transparency log key (proves Fulcio issued the certificate).
    pub ct_log_key: BytesN<65>,
    /// SHA-256 of the Fulcio intermediate's public key (SubjectPublicKeyInfo).
    pub fulcio_key_hash: BytesN<32>,
}

/// A Sigstore bundle, flattened (the CLI's pack step builds this from GitHub's API).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bundle {
    pub cert: Bytes,
    pub payload_type: Bytes,
    pub payload: Bytes,
    pub sig: Bytes,
    pub body: Bytes,
    pub leaf_index: u64,
    pub tree_size: u64,
    pub proof: Vec<BytesN<32>>,
    pub root: BytesN<32>,
    pub checkpoint: Bytes,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Version {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl Version {
    pub const NONE: Version = Version { major: 0, minor: 0, patch: 0 };
    pub fn newer_than(&self, o: &Version) -> bool {
        (self.major, self.minor, self.patch) > (o.major, o.minor, o.patch)
    }
}

/// What the verified certificate says about the build.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claims {
    pub repo_id: String,
    pub repo_uri: String,
    pub git_ref: String,
    pub workflow: String,
    pub commit: String,
    pub runner: String,
    /// 0.0.0 when the ref is not a release tag.
    pub version: Version,
    pub leaf_index: u64,
}

/// The shared verifier contract's interface.
#[contractclient(name = "VerifierClient")]
pub trait VerifierApi {
    /// Panics with a [`LockError`] unless `bundle` proves GitHub Actions built `wasm_hash`
    /// under `policy` and the attestation is in Rekor.
    fn verify(env: Env, policy: Policy, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims;
}

const LAST: soroban_sdk::Symbol = symbol_short!("pl_ver");

/// Verify, require a newer release tag than the last one installed, then replace this
/// contract's own code. Call it after your own admin check.
pub fn require_attested_upgrade(env: &Env, verifier: &Address, policy: &Policy, wasm_hash: &BytesN<32>, bundle: &Bundle) -> Claims {
    let claims = VerifierClient::new(env, verifier).verify(policy, wasm_hash, bundle);
    require_newer(env, &claims.version, env.storage().instance().get(&LAST));
    env.storage().instance().set(&LAST, &claims.version);
    env.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash.clone()));
    AttestedUpgrade { wasm_hash: wasm_hash.clone(), git_ref: claims.git_ref.clone(), rekor_leaf_index: claims.leaf_index }.publish(env);
    claims
}

/// Panics with NotATag or Downgrade unless `v` is a release version newer than `last`.
pub fn require_newer(env: &Env, v: &Version, last: Option<Version>) {
    if *v == Version::NONE {
        panic_with_error!(env, LockError::NotATag);
    }
    if let Some(l) = last {
        if !v.newer_than(&l) {
            panic_with_error!(env, LockError::Downgrade);
        }
    }
}
