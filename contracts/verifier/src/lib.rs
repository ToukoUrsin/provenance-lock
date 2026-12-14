//! The shared verifier: lock_core's checks with Soroban's host functions for SHA-256 and
//! secp256r1. Stateless; any contract can call it.
#![no_std]
extern crate alloc;
use alloc::vec::Vec as AVec;
use provenance_lock::{Bundle, Claims, LockError, Policy, VerifierApi, Version};
use soroban_sdk::{contract, contractimpl, panic_with_error, Bytes, BytesN, Env, String};

fn lock_error(e: lock_core::Error) -> LockError {
    use lock_core::Error as E;
    match e {
        E::BadCert => LockError::BadCert,
        E::WrongIssuer => LockError::WrongIssuer,
        E::WrongRepo => LockError::WrongRepo,
        E::WrongRef => LockError::WrongRef,
        E::SubjectMismatch => LockError::SubjectMismatch,
        E::BadSignature => LockError::BadSignature,
        E::BodyMismatch => LockError::BodyMismatch,
        E::NotInLog => LockError::NotInLog,
        E::BadCheckpoint => LockError::BadCheckpoint,
        E::Downgrade => LockError::Downgrade,
        E::WrongWorkflow => LockError::WrongWorkflow,
        E::WrongRunner => LockError::WrongRunner,
        E::BadStatement => LockError::BadStatement,
        E::BadBundle => LockError::BadBundle,
        E::WrongPredicate => LockError::WrongPredicate,
        E::NotATag => LockError::NotATag,
        E::NotFromFulcio => LockError::NotFromFulcio,
        E::WrongArtifact => LockError::WrongArtifact,
    }
}

struct Host<'a>(&'a Env);

impl lock_core::Crypto for Host<'_> {
    fn sha256(&self, d: &[u8]) -> [u8; 32] {
        self.0.crypto().sha256(&Bytes::from_slice(self.0, d)).to_array()
    }
    fn p256_verify(&self, pk: &[u8; 65], msg: &[u8], sig: &[u8; 64]) -> bool {
        let digest = self.0.crypto().sha256(&Bytes::from_slice(self.0, msg));
        // Traps (failing the transaction) on a bad signature.
        self.0.crypto().secp256r1_verify(&BytesN::from_array(self.0, pk), &digest, &BytesN::from_array(self.0, sig));
        true
    }
}

fn v(b: &Bytes) -> AVec<u8> {
    let mut out = alloc::vec![0u8; b.len() as usize];
    b.copy_into_slice(&mut out);
    out
}

#[contract]
pub struct Verifier;

#[contractimpl]
impl VerifierApi for Verifier {
    fn verify(env: Env, policy: Policy, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
        let (iss, rid, rp, wp, re, sn) = (v(&policy.issuer), v(&policy.repo_id), v(&policy.ref_prefix), v(&policy.workflow_prefix), v(&policy.runner_env), v(&policy.subject_name));
        let key = policy.rekor_key.to_array();
        let ct = policy.ct_log_key.to_array();
        let fk = policy.fulcio_key_hash.to_array();
        let (cert, pt, pl, sig, body, cp) = (v(&bundle.cert), v(&bundle.payload_type), v(&bundle.payload), v(&bundle.sig), v(&bundle.body), v(&bundle.checkpoint));
        let proof: AVec<[u8; 32]> = bundle.proof.iter().map(|h| h.to_array()).collect();
        let root = bundle.root.to_array();
        let p = lock_core::Policy { issuer: &iss, repo_id: &rid, ref_prefix: &rp, workflow_prefix: &wp, runner_env: &re, subject_name: &sn, rekor_key: &key, ct_log_key: &ct, fulcio_key_hash: &fk };
        let b = lock_core::Bundle {
            cert: &cert,
            payload_type: &pt,
            payload: &pl,
            sig: &sig,
            body: &body,
            leaf_index: bundle.leaf_index,
            tree_size: bundle.tree_size,
            proof: &proof,
            root: &root,
            checkpoint: &cp,
        };
        match lock_core::verify(&Host(&env), &p, &wasm_hash.to_array(), &b) {
            Ok(c) => Claims {
                repo_id: String::from_bytes(&env, &c.repo_id),
                repo_uri: String::from_bytes(&env, &c.repo_uri),
                git_ref: String::from_bytes(&env, &c.git_ref),
                workflow: String::from_bytes(&env, &c.workflow),
                commit: String::from_bytes(&env, &c.commit),
                runner: String::from_bytes(&env, &c.runner),
                version: c.version.map(|(major, minor, patch)| Version { major, minor, patch }).unwrap_or(Version::NONE),
                leaf_index: c.leaf_index,
            },
            Err(e) => panic_with_error!(&env, lock_error(e)),
        }
    }
}
