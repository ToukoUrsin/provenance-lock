//! lock-core: the rules Provenance Lock applies to a GitHub Actions build attestation.
//!
//! Everything here is `no_std` + `alloc` and takes its hashing and P-256 signature check from a
//! [`Crypto`] implementation, so the same code runs inside the Soroban verifier contract (host
//! functions) and in plain Rust tests (RustCrypto).
#![no_std]
extern crate alloc;

pub mod b64;
pub mod der;
pub mod json;
pub mod merkle;
pub mod verify;

pub use verify::{verify, Bundle, Claims, Policy};

/// Hashing and signature checks supplied by the environment.
pub trait Crypto {
    fn sha256(&self, data: &[u8]) -> [u8; 32];
    /// ECDSA P-256 / SHA-256 over `msg`. `sig` is r||s with s already in low form.
    /// On-chain this traps on a bad signature instead of returning false.
    fn p256_verify(&self, public_key: &[u8; 65], msg: &[u8], sig: &[u8; 64]) -> bool;
}

/// Why a bundle was refused. The numbers are the contract error codes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    /// The certificate is not a well-formed Fulcio leaf with a P-256 key.
    BadCert = 1,
    /// The OIDC issuer in the certificate is not the one the policy pins.
    WrongIssuer = 2,
    /// The build ran in another GitHub repository.
    WrongRepo = 3,
    /// The build was not made from a ref the policy allows (for example a release tag).
    WrongRef = 4,
    /// The attestation does not name this wasm hash.
    SubjectMismatch = 5,
    /// The DSSE signature does not verify under the certificate key.
    BadSignature = 6,
    /// The Rekor log entry is for another envelope or another certificate.
    BodyMismatch = 7,
    /// The inclusion proof does not lead to the checkpoint root.
    NotInLog = 8,
    /// The checkpoint is malformed or not signed by the pinned Rekor key.
    BadCheckpoint = 9,
    /// The release version is not newer than the installed one.
    Downgrade = 10,
    /// The build ran another workflow than the policy pins.
    WrongWorkflow = 11,
    /// The build ran on another runner type than the policy pins.
    WrongRunner = 12,
    /// The signed payload is not an in-toto statement.
    BadStatement = 13,
    /// A field of the bundle is malformed.
    BadBundle = 14,
    /// The statement is not SLSA provenance v1.
    WrongPredicate = 15,
    /// The ref is not a release tag of the form refs/tags/vMAJOR.MINOR.PATCH.
    NotATag = 16,
    /// No valid Certificate Transparency timestamp shows Fulcio issued the certificate
    /// (for example a self-signed certificate that copies GitHub's fields).
    NotFromFulcio = 17,
    /// The attestation is for this wasm, but under another artifact name than the policy pins.
    WrongArtifact = 18,
}

pub(crate) fn hex_lower(data: &[u8]) -> alloc::vec::Vec<u8> {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut out = alloc::vec::Vec::with_capacity(data.len() * 2);
    for b in data {
        out.push(H[(b >> 4) as usize]);
        out.push(H[(b & 15) as usize]);
    }
    out
}
