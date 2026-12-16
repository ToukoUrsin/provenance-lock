extern crate std;
use super::*;
use ed25519_dalek::{Signer, SigningKey};
use provenance_lock::VerifierApi;
use soroban_sdk::{
    auth::ContractContext, contract, contractimpl, symbol_short, testutils::{Address as _, BytesN as _, Ledger}, vec, Bytes, IntoVal, String,
};

#[contract]
struct FakeVerifier;

#[contractimpl]
impl VerifierApi for FakeVerifier {
    fn verify(env: Env, _policy: Policy, wasm_hash: BytesN<32>, _bundle: Bundle) -> Claims {
        let ok: BytesN<32> = env.storage().instance().get(&symbol_short!("ok")).unwrap();
        if wasm_hash != ok {
            panic_with_error!(&env, LockError::SubjectMismatch);
        }
        let v: (u32, u32, u32) = env.storage().instance().get(&symbol_short!("v")).unwrap();
        let s = |x: &str| String::from_str(&env, x);
        Claims { repo_id: s("1"), repo_uri: s("u"), git_ref: s("refs/tags/v"), workflow: s("w"), commit: s("c"), runner: s("r"), version: Version { major: v.0, minor: v.1, patch: v.2 }, leaf_index: 1 }
    }
}

fn bundle(env: &Env) -> Bundle {
    Bundle { cert: Bytes::new(env), payload_type: Bytes::new(env), payload: Bytes::new(env), sig: Bytes::new(env), body: Bytes::new(env), leaf_index: 0, tree_size: 1, proof: Vec::new(env), root: BytesN::from_array(env, &[0; 32]), checkpoint: Bytes::new(env) }
}

fn policy(env: &Env) -> Policy {
    Policy {
        issuer: Bytes::new(env), repo_id: Bytes::from_slice(env, b"1"), ref_prefix: Bytes::new(env), workflow_prefix: Bytes::new(env), runner_env: Bytes::new(env), subject_name: Bytes::new(env),
        rekor_key: BytesN::from_array(env, &[4; 65]), ct_log_key: BytesN::from_array(env, &[4; 65]), fulcio_key_hash: BytesN::from_array(env, &[0; 32]),
    }
}

struct T {
    env: Env,
    acc: Address,
    client: ProvenanceAccountClient<'static>,
    fake: Address,
    key: SigningKey,
    target: Address,
}

fn setup() -> T {
    let env = Env::default();
    let key = SigningKey::generate(&mut rand::thread_rng());
    let fake = env.register(FakeVerifier, ());
    let rules = Rules {
        policy: policy(&env),
        upgrade_fns: vec![&env, Symbol::new(&env, "upgrade")],
        allowed_fns: vec![&env, Symbol::new(&env, "set_fee")],
        delay: 10,
        rules_delay: 1000,
    };
    let acc = env.register(ProvenanceAccount, (BytesN::from_array(&env, &key.verifying_key().to_bytes()), Address::generate(&env), fake.clone(), rules));
    let client = ProvenanceAccountClient::new(&env, &acc);
    T { target: Address::generate(&env), env, acc, client, fake, key }
}

fn allow(t: &T, hash: &BytesN<32>, v: (u32, u32, u32)) {
    t.env.as_contract(&t.fake, || {
        t.env.storage().instance().set(&symbol_short!("ok"), hash);
        t.env.storage().instance().set(&symbol_short!("v"), &v);
    });
}

fn call(t: &T, fn_name: &str, args: soroban_sdk::Vec<soroban_sdk::Val>) -> Result<(), AccountError> {
    let payload = BytesN::<32>::random(&t.env);
    let sig = OwnerSignature { signature: BytesN::from_array(&t.env, &t.key.sign(&payload.to_array()).to_bytes()) };
    let ctx = Context::Contract(ContractContext { contract: t.target.clone(), fn_name: Symbol::new(&t.env, fn_name), args });
    t.env.try_invoke_contract_check_auth::<AccountError>(&t.acc, &payload, sig.into_val(&t.env), &vec![&t.env, ctx]).map_err(|e| e.unwrap())
}

#[test]
fn backdoor_upgrade_is_refused_even_with_the_owner_key() {
    let t = setup();
    let wasm = BytesN::<32>::random(&t.env);
    assert_eq!(call(&t, "upgrade", vec![&t.env, wasm.into_val(&t.env)]), Err(AccountError::NotStaged));
}

#[test]
fn handing_the_admin_role_away_is_refused() {
    let t = setup();
    let thief = Address::generate(&t.env);
    assert_eq!(call(&t, "set_admin", vec![&t.env, thief.into_val(&t.env)]), Err(AccountError::NotAllowed));
}

#[test]
fn everyday_admin_calls_on_the_allow_list_pass() {
    let t = setup();
    assert_eq!(call(&t, "set_fee", vec![&t.env, 25u32.into_val(&t.env)]), Ok(()));
}

#[test]
fn staged_attested_release_passes_only_after_the_delay_with_approval_and_once() {
    let t = setup();
    t.env.mock_all_auths();
    let wasm = BytesN::<32>::random(&t.env);
    allow(&t, &wasm, (2, 1, 0));
    t.client.stage_upgrade(&t.target, &wasm, &bundle(&t.env));
    t.env.set_auths(&[]);
    assert_eq!(call(&t, "upgrade", vec![&t.env, wasm.into_val(&t.env)]), Err(AccountError::TooEarly));
    t.env.ledger().with_mut(|l| l.sequence_number += 10);
    // silence blocks: no guardian approval yet
    assert_eq!(call(&t, "upgrade", vec![&t.env, wasm.into_val(&t.env)]), Err(AccountError::NotApproved));
    t.env.mock_all_auths();
    t.client.approve(&t.target);
    t.env.set_auths(&[]);
    let other = BytesN::<32>::random(&t.env);
    assert_eq!(call(&t, "upgrade", vec![&t.env, other.into_val(&t.env)]), Err(AccountError::NotStaged));
    assert_eq!(call(&t, "upgrade", vec![&t.env, wasm.into_val(&t.env)]), Ok(()));
    assert_eq!(t.client.version_of(&t.target), Some(Version { major: 2, minor: 1, patch: 0 }));
    // consumed: a replay of the same authorization fails
    assert_eq!(call(&t, "upgrade", vec![&t.env, wasm.into_val(&t.env)]), Err(AccountError::NotStaged));
}

#[test]
fn guardian_veto_and_downgrade() {
    let t = setup();
    t.env.mock_all_auths();
    let w1 = BytesN::<32>::random(&t.env);
    allow(&t, &w1, (2, 1, 0));
    t.client.stage_upgrade(&t.target, &w1, &bundle(&t.env));
    t.client.veto(&t.target);
    assert_eq!(t.client.staged(&t.target), None);
    t.client.stage_upgrade(&t.target, &w1, &bundle(&t.env));
    t.client.approve(&t.target);
    t.env.ledger().with_mut(|l| l.sequence_number += 10);
    t.env.set_auths(&[]);
    assert_eq!(call(&t, "upgrade", vec![&t.env, w1.into_val(&t.env)]), Ok(()));
    // an older genuine release cannot even be staged
    t.env.mock_all_auths();
    let w0 = BytesN::<32>::random(&t.env);
    allow(&t, &w0, (2, 0, 9));
    assert!(t.client.try_stage_upgrade(&t.target, &w0, &bundle(&t.env)).is_err());
}

#[test]
fn a_wrong_owner_signature_fails() {
    let t = setup();
    let payload = BytesN::<32>::random(&t.env);
    let other = SigningKey::generate(&mut rand::thread_rng());
    let sig = OwnerSignature { signature: BytesN::from_array(&t.env, &other.sign(&payload.to_array()).to_bytes()) };
    let ctx = Context::Contract(ContractContext { contract: t.target.clone(), fn_name: Symbol::new(&t.env, "set_fee"), args: vec![&t.env, 1u32.into_val(&t.env)] });
    assert!(t.env.try_invoke_contract_check_auth::<AccountError>(&t.acc, &payload, sig.into_val(&t.env), &vec![&t.env, ctx]).is_err());
}

#[test]
fn rules_change_waits_the_long_delay_and_cannot_be_overwritten() {
    let t = setup();
    t.env.mock_all_auths();
    let mut r = t.client.rules();
    r.allowed_fns.push_back(Symbol::new(&t.env, "set_admin"));
    t.client.propose_rules(&r);
    assert!(t.client.try_propose_rules(&r).is_err());
    t.env.ledger().with_mut(|l| l.sequence_number += 999);
    assert!(t.client.try_apply_rules().is_err());
    t.env.ledger().with_mut(|l| l.sequence_number += 1);
    // after the delay, still blocked without the guardian's approval
    assert_eq!(t.client.try_apply_rules().err().unwrap().unwrap(), AccountError::NotApproved.into());
    t.client.cancel_rules();
    assert_eq!(t.client.pending_rules(), None);
    t.env.set_auths(&[]);
    let thief = Address::generate(&t.env);
    assert_eq!(call(&t, "set_admin", vec![&t.env, thief.into_val(&t.env)]), Err(AccountError::NotAllowed));
}

#[test]
fn owner_key_rotation_waits_and_needs_the_guardian() {
    let t = setup();
    t.env.mock_all_auths();
    let new_owner = BytesN::<32>::random(&t.env);
    t.client.propose_owner(&new_owner);
    assert!(t.client.try_propose_owner(&new_owner).is_err());
    t.env.ledger().with_mut(|l| l.sequence_number += 1000);
    assert_eq!(t.client.try_apply_owner().err().unwrap().unwrap(), AccountError::NotApproved.into());
    t.client.approve_owner();
    t.client.apply_owner();
    assert_eq!(t.client.owner(), new_owner);
    // the old key no longer signs anything
    t.env.set_auths(&[]);
    let payload = BytesN::<32>::random(&t.env);
    let sig = OwnerSignature { signature: BytesN::from_array(&t.env, &t.key.sign(&payload.to_array()).to_bytes()) };
    let ctx = Context::Contract(ContractContext { contract: t.target.clone(), fn_name: Symbol::new(&t.env, "set_fee"), args: vec![&t.env, 3u32.into_val(&t.env)] });
    assert!(t.env.try_invoke_contract_check_auth::<AccountError>(&t.acc, &payload, sig.into_val(&t.env), &vec![&t.env, ctx]).is_err());
}
