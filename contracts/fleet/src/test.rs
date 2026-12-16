//! Fleet logic against a stand-in verifier (the real verifier is tested on real bundles in
//! contracts/verifier). The stand-in returns whatever claims the test stored.
extern crate std;
use super::*;
use provenance_lock::VerifierApi;
use soroban_sdk::{bytes, contract, contractimpl, symbol_short, testutils::{Address as _, Ledger}, Bytes, Env};

#[contract]
struct FakeVerifier;

#[contractimpl]
impl VerifierApi for FakeVerifier {
    fn verify(env: Env, _policy: Policy, wasm_hash: BytesN<32>, _bundle: Bundle) -> Claims {
        let allowed: BytesN<32> = env.storage().instance().get(&symbol_short!("ok")).unwrap();
        if wasm_hash != allowed {
            panic_with_error!(&env, LockError::SubjectMismatch);
        }
        env.storage().instance().get(&symbol_short!("claims")).unwrap()
    }
}

fn policy(env: &Env, repo: &str) -> Policy {
    Policy {
        issuer: Bytes::from_slice(env, b"https://token.actions.githubusercontent.com"),
        repo_id: Bytes::from_slice(env, repo.as_bytes()),
        ref_prefix: Bytes::from_slice(env, b"refs/tags/v"),
        workflow_prefix: Bytes::new(env),
        runner_env: Bytes::new(env),
        subject_name: Bytes::new(env),
        rekor_key: BytesN::from_array(env, &[4u8; 65]),
        ct_log_key: BytesN::from_array(env, &[4u8; 65]),
        fulcio_key_hash: BytesN::from_array(env, &[0u8; 32]),
    }
}

fn bundle(env: &Env) -> Bundle {
    Bundle {
        cert: bytes!(env, 0x00),
        payload_type: Bytes::new(env),
        payload: Bytes::new(env),
        sig: Bytes::new(env),
        body: Bytes::new(env),
        leaf_index: 1,
        tree_size: 2,
        proof: Vec::new(env),
        root: BytesN::from_array(env, &[0; 32]),
        checkpoint: Bytes::new(env),
    }
}

fn claims(env: &Env, v: (u32, u32, u32)) -> Claims {
    let s = |x: &str| String::from_str(env, x);
    Claims {
        repo_id: s("1"),
        repo_uri: s("https://github.com/o/r"),
        git_ref: s("refs/tags/v"),
        workflow: s("w"),
        commit: s("c"),
        runner: s("self-hosted"),
        version: Version { major: v.0, minor: v.1, patch: v.2 },
        leaf_index: 7,
    }
}

/// Real wasm for the executable ref (built by `make wasm` before the tests).
const MEMBER_WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/test_member.wasm");
const OTHER_WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/locked_counter.wasm");

struct T {
    env: Env,
    fleet: FleetClient<'static>,
    fake: Address,
    w1: BytesN<32>,
    w2: BytesN<32>,
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    let fake = env.register(FakeVerifier, ());
    let w1 = env.deployer().upload_contract_wasm(MEMBER_WASM);
    let w2 = env.deployer().upload_contract_wasm(OTHER_WASM);
    set_claims(&env, &fake, &w1, (0, 9, 0));
    let fleet_id = env.register(
        Fleet,
        (Address::generate(&env), Address::generate(&env), fake.clone(), policy(&env, "1"), w1.clone(), bundle(&env), 100u32, 0u32),
    );
    let fleet = FleetClient::new(&env, &fleet_id);
    T { env, fleet, fake, w1, w2 }
}

fn set_claims(env: &Env, fake: &Address, hash: &BytesN<32>, v: (u32, u32, u32)) {
    env.as_contract(fake, || {
        env.storage().instance().set(&symbol_short!("ok"), hash);
        env.storage().instance().set(&symbol_short!("claims"), &claims(env, v));
    });
}

fn allow(t: &T, hash: &BytesN<32>, v: (u32, u32, u32)) {
    set_claims(&t.env, &t.fake, hash, v);
}

#[test]
fn upgrade_moves_ref_and_version() {
    let t = setup();
    assert_eq!(t.fleet.version(), Version { major: 0, minor: 9, patch: 0 });
    allow(&t, &t.w2.clone(), (1, 0, 0));
    t.fleet.upgrade(&t.w2, &bundle(&t.env));
    assert_eq!(t.fleet.current(), t.w2.clone());
    assert_eq!(t.fleet.version(), Version { major: 1, minor: 0, patch: 0 });
    assert_eq!(t.fleet.upgrades(), 1);
}

#[test]
fn unattested_hash_is_refused() {
    let t = setup();
    allow(&t, &t.w2.clone(), (1, 0, 0));
    let r = t.fleet.try_upgrade(&BytesN::from_array(&t.env, &[9; 32]), &bundle(&t.env));
    assert_eq!(r.err().unwrap().unwrap(), LockError::SubjectMismatch.into());
    assert_eq!(t.fleet.current(), t.w1);
}

#[test]
fn downgrade_and_same_version_are_refused() {
    let t = setup();
    allow(&t, &t.w2.clone(), (1, 2, 0));
    t.fleet.upgrade(&t.w2, &bundle(&t.env));
    allow(&t, &BytesN::from_array(&t.env, &[3; 32]), (1, 1, 9));
    let r = t.fleet.try_upgrade(&BytesN::from_array(&t.env, &[3; 32]), &bundle(&t.env));
    assert_eq!(r.err().unwrap().unwrap(), LockError::Downgrade.into());
    allow(&t, &BytesN::from_array(&t.env, &[4; 32]), (1, 2, 0));
    let r = t.fleet.try_upgrade(&BytesN::from_array(&t.env, &[4; 32]), &bundle(&t.env));
    assert_eq!(r.err().unwrap().unwrap(), LockError::Downgrade.into());
}

#[test]
fn branch_builds_are_refused() {
    let t = setup();
    allow(&t, &t.w2.clone(), (0, 0, 0));
    let r = t.fleet.try_upgrade(&t.w2, &bundle(&t.env));
    assert_eq!(r.err().unwrap().unwrap(), LockError::NotATag.into());
}

#[test]
fn policy_change_waits_needs_the_guardians_approval_and_can_be_cancelled() {
    let t = setup();
    let evil = policy(&t.env, "666");
    let p = t.fleet.propose_policy(&evil);
    assert_eq!(p.ready_at, t.env.ledger().sequence() + 100);
    assert_eq!(t.fleet.try_apply_policy().err().unwrap().unwrap(), LockError::TooEarly.into());
    assert_eq!(t.fleet.try_propose_policy(&evil).err().unwrap().unwrap(), LockError::AlreadyPending.into());
    t.fleet.cancel_policy();
    assert_eq!(t.fleet.pending(), None);
    assert_eq!(t.fleet.try_apply_policy().err().unwrap().unwrap(), LockError::NothingPending.into());
    // Silence blocks: after the delay it still needs the guardian's approval.
    t.fleet.propose_policy(&evil);
    t.env.ledger().with_mut(|l| l.sequence_number += 100);
    assert_eq!(t.fleet.try_apply_policy().err().unwrap().unwrap(), LockError::NotApproved.into());
    assert_eq!(t.fleet.policy(), policy(&t.env, "1"));
    t.fleet.approve_policy();
    t.fleet.apply_policy();
    assert_eq!(t.fleet.policy(), evil);
}

#[test]
fn upgrade_needs_the_admin() {
    let env = Env::default();
    let fake = env.register(FakeVerifier, ());
    let admin = Address::generate(&env);
    let w1 = env.deployer().upload_contract_wasm(MEMBER_WASM);
    env.mock_all_auths();
    set_claims(&env, &fake, &w1, (1, 0, 0));
    let fleet_id = env.register(Fleet, (admin, Address::generate(&env), fake, policy(&env, "1"), w1, bundle(&env), 10u32, 0u32));
    env.set_auths(&[]);
    let fleet = FleetClient::new(&env, &fleet_id);
    assert!(fleet.try_upgrade(&BytesN::from_array(&env, &[2; 32]), &bundle(&env)).is_err());
    assert!(fleet.try_propose_policy(&policy(&env, "2")).is_err());
}

#[test]
fn members_run_the_shared_code_and_switch_together() {
    let t = setup();
    let salts = Vec::from_array(&t.env, [BytesN::from_array(&t.env, &[1; 32]), BytesN::from_array(&t.env, &[2; 32]), BytesN::from_array(&t.env, &[3; 32])]);
    let members = t.fleet.deploy_members(&salts);
    assert_eq!(members.len(), 3);
    assert_eq!(t.fleet.members(), 3);
    for m in members.iter() {
        let v: u32 = t.env.invoke_contract(&m, &soroban_sdk::Symbol::new(&t.env, "version"), Vec::new(&t.env));
        assert_eq!(v, 1);
    }
    allow(&t, &t.w2.clone(), (1, 0, 0));
    t.fleet.upgrade(&t.w2, &bundle(&t.env));
    // Every member now runs the counter code.
    for m in members.iter() {
        let n: u32 = t.env.invoke_contract(&m, &soroban_sdk::Symbol::new(&t.env, "increment"), Vec::new(&t.env));
        assert_eq!(n, 1);
    }
}

#[test]
#[should_panic]
fn an_unattested_first_release_cannot_start_a_fleet() {
    let env = Env::default();
    let fake = env.register(FakeVerifier, ());
    let w1 = env.deployer().upload_contract_wasm(MEMBER_WASM);
    set_claims(&env, &fake, &BytesN::from_array(&env, &[9; 32]), (1, 0, 0));
    env.register(Fleet, (Address::generate(&env), Address::generate(&env), fake, policy(&env, "1"), w1, bundle(&env), 10u32, 0u32));
}

#[test]
fn with_an_upgrade_delay_a_genuine_release_waits_and_runs_only_with_the_guardians_approval() {
    let env = Env::default();
    env.mock_all_auths();
    let fake = env.register(FakeVerifier, ());
    let w1 = env.deployer().upload_contract_wasm(MEMBER_WASM);
    let w2 = env.deployer().upload_contract_wasm(OTHER_WASM);
    set_claims(&env, &fake, &w1, (1, 0, 0));
    let id = env.register(Fleet, (Address::generate(&env), Address::generate(&env), fake.clone(), policy(&env, "1"), w1.clone(), bundle(&env), 100u32, 50u32));
    let f = FleetClient::new(&env, &id);
    set_claims(&env, &fake, &w2, (1, 1, 0));
    // A release pushed by a compromised developer: genuine attestation, so it stages.
    f.upgrade(&w2, &bundle(&env));
    assert_eq!(f.current(), w1);
    assert_eq!(f.staged().unwrap().ready_at, env.ledger().sequence() + 50);
    assert_eq!(f.try_execute_upgrade().err().unwrap().unwrap(), LockError::TooEarly.into());
    assert_eq!(f.try_upgrade(&w2, &bundle(&env)).err().unwrap().unwrap(), LockError::AlreadyStaged.into());
    f.veto_upgrade();
    assert_eq!(f.staged(), None);
    assert_eq!(f.try_execute_upgrade().err().unwrap().unwrap(), LockError::NothingStaged.into());
    // Silence blocks: after the delay it still needs the guardian's approval.
    f.upgrade(&w2, &bundle(&env));
    env.ledger().with_mut(|l| l.sequence_number += 50);
    assert_eq!(f.try_execute_upgrade().err().unwrap().unwrap(), LockError::NotApproved.into());
    assert_eq!(f.current(), w1);
    f.approve_upgrade();
    assert!(f.staged().unwrap().approved);
    f.execute_upgrade();
    assert_eq!(f.current(), w2);
    assert_eq!(f.version(), Version { major: 1, minor: 1, patch: 0 });
}

#[test]
fn a_stolen_admin_key_is_retired_only_with_delay_and_guardian_approval() {
    let t = setup();
    let new_admin = Address::generate(&t.env);
    let p = t.fleet.propose_admin(&new_admin);
    assert_eq!(p.ready_at, t.env.ledger().sequence() + 100);
    assert_eq!(t.fleet.try_propose_admin(&new_admin).err().unwrap().unwrap(), LockError::AlreadyPending.into());
    assert_eq!(t.fleet.try_apply_admin().err().unwrap().unwrap(), LockError::TooEarly.into());
    t.env.ledger().with_mut(|l| l.sequence_number += 100);
    assert_eq!(t.fleet.try_apply_admin().err().unwrap().unwrap(), LockError::NotApproved.into());
    t.fleet.approve_admin();
    t.fleet.apply_admin();
    assert_eq!(t.fleet.admin(), new_admin);
    let g2 = Address::generate(&t.env);
    t.fleet.set_guardian(&g2);
    assert_eq!(t.fleet.guardian(), g2);
}
