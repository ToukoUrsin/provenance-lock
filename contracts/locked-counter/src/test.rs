extern crate std;
use super::*;
use provenance_lock::{LockError, VerifierApi, Version};
use soroban_sdk::{contract, contractimpl, panic_with_error, symbol_short, testutils::Address as _, Bytes, String, Vec};

const NEXT_WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/test_member.wasm");

#[contract]
struct FakeVerifier;

#[contractimpl]
impl VerifierApi for FakeVerifier {
    fn verify(env: Env, _policy: Policy, wasm_hash: BytesN<32>, _bundle: Bundle) -> Claims {
        let ok: BytesN<32> = env.storage().instance().get(&symbol_short!("ok")).unwrap();
        if wasm_hash != ok {
            panic_with_error!(&env, LockError::SubjectMismatch);
        }
        let s = |x: &str| String::from_str(&env, x);
        Claims { repo_id: s("1"), repo_uri: s("u"), git_ref: s("refs/tags/v1.0.0"), workflow: s("w"), commit: s("c"), runner: s("r"), version: Version { major: 1, minor: 0, patch: 0 }, leaf_index: 1 }
    }
}

fn bundle(env: &Env) -> Bundle {
    Bundle { cert: Bytes::new(env), payload_type: Bytes::new(env), payload: Bytes::new(env), sig: Bytes::new(env), body: Bytes::new(env), leaf_index: 0, tree_size: 1, proof: Vec::new(env), root: BytesN::from_array(env, &[0; 32]), checkpoint: Bytes::new(env) }
}

#[test]
fn attested_upgrade_replaces_code_and_refuses_the_rest() {
    let env = Env::default();
    env.mock_all_auths();
    let fake = env.register(FakeVerifier, ());
    let policy = Policy {
        issuer: Bytes::new(&env), repo_id: Bytes::new(&env), ref_prefix: Bytes::new(&env), workflow_prefix: Bytes::new(&env), runner_env: Bytes::new(&env), subject_name: Bytes::new(&env),
        rekor_key: BytesN::from_array(&env, &[4; 65]),
        ct_log_key: BytesN::from_array(&env, &[4; 65]),
        fulcio_key_hash: BytesN::from_array(&env, &[0; 32]),
    };
    let id = env.register(LockedCounter, (Address::generate(&env), fake.clone(), policy));
    let c = LockedCounterClient::new(&env, &id);
    assert_eq!(c.increment(), 1);
    let next = env.deployer().upload_contract_wasm(NEXT_WASM);
    env.as_contract(&fake, || env.storage().instance().set(&symbol_short!("ok"), &next));
    // A build the verifier does not vouch for is refused.
    let r = c.try_upgrade(&BytesN::from_array(&env, &[7; 32]), &bundle(&env));
    assert_eq!(r.err().unwrap().unwrap(), LockError::SubjectMismatch.into());
    // The attested one replaces the code (the new code has a version() function).
    c.upgrade(&next, &bundle(&env));
    let v: u32 = env.invoke_contract(&id, &soroban_sdk::Symbol::new(&env, "version"), Vec::new(&env));
    assert_eq!(v, 1);
}
