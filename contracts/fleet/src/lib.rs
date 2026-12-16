//! A fleet of contracts that all run one executable (CAP-85 `ExternalRef`), owned by this
//! contract. The executable changes only through [`Fleet::upgrade`]: the admin's signature AND a
//! GitHub Actions attestation that the shared verifier accepts under the fleet's policy, for a
//! newer release tag. One transaction moves every member.
//!
//! Changing the policy itself is slow on purpose: the admin proposes, everyone can see it for
//! `delay` ledgers, and it applies only once the guardian has approved it (silence blocks; the
//! guardian can also cancel). A stolen admin
//! key therefore cannot quietly point the fleet at the thief's own repository.
//!
//! Optional upgrade delay (`upgrade_delay` > 0): an attested upgrade is first *staged* and runs
//! only after that many ledgers, and the guardian can veto it meanwhile. That covers the case a
//! provenance check cannot: a compromised developer who can push a release tag gets a genuine
//! attestation, but the staged release is public for the whole delay and runs only once the
//! guardian has approved it. Silence blocks: without the guardian's approval nothing installs.
#![no_std]
use provenance_lock::{require_newer, Bundle, Claims, LockError, Policy, VerifierClient, Version};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, panic_with_error, Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, String, Vec,
};

/// New members were deployed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MembersDeployed {
    pub count: u32,
}

/// The whole fleet now runs `wasm_hash`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub git_ref: String,
    pub commit: String,
    pub rekor_leaf_index: u64,
}

/// A policy change started its waiting period.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyProposed {
    pub repo_id: Bytes,
    pub ready_at: u32,
}

/// An attested upgrade waits its delay; the guardian may veto it.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeStaged {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub git_ref: String,
    pub commit: String,
    pub ready_at: u32,
}

/// The guardian approved a staged upgrade.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeApproved {
    #[topic]
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeVetoed {
    #[topic]
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyApplied {
    pub repo_id: Bytes,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyApproved {
    pub repo_id: Bytes,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyCancelled {
    pub repo_id: Bytes,
}

pub const TAG: &str = "fleet";

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Guardian,
    Verifier,
    Policy,
    Version,
    Pending,
    Delay,
    Members,
    Upgrades,
    UpgradeDelay,
    Staged,
    PendingAdmin,
}

/// A change of admin key waiting for its delay and the guardian's approval.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingAdmin {
    pub admin: Address,
    pub ready_at: u32,
    pub approved: bool,
}

/// The admin key is being replaced (for example after it was stolen).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub admin: Address,
    pub ready_at: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianChanged {
    pub guardian: Address,
}

/// An attested upgrade waiting for its delay.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StagedUpgrade {
    pub wasm_hash: BytesN<32>,
    pub claims: Claims,
    /// First ledger at which `execute_upgrade` succeeds.
    pub ready_at: u32,
    /// Set by the guardian; `execute_upgrade` refuses until then.
    pub approved: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingPolicy {
    pub policy: Policy,
    /// First ledger at which `apply_policy` succeeds.
    pub ready_at: u32,
    /// Set by the guardian; `apply_policy` refuses until then.
    pub approved: bool,
}

fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, k: Key) -> T {
    env.storage().instance().get(&k).unwrap()
}

fn bump(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max / 2, max);
}

fn tag(env: &Env) -> String {
    String::from_str(env, TAG)
}

#[contract]
pub struct Fleet;

#[contractimpl]
impl Fleet {
    /// The fleet starts on `initial_wasm`, which must already pass the policy: every code the
    /// fleet ever runs is an attested release.
    pub fn __constructor(env: Env, admin: Address, guardian: Address, verifier: Address, policy: Policy, initial_wasm: BytesN<32>, bundle: Bundle, delay_ledgers: u32, upgrade_delay: u32) {
        let claims = VerifierClient::new(&env, &verifier).verify(&policy, &initial_wasm, &bundle);
        require_newer(&env, &claims.version, None);
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Guardian, &guardian);
        s.set(&Key::Verifier, &verifier);
        s.set(&Key::Policy, &policy);
        s.set(&Key::Delay, &delay_ledgers);
        s.set(&Key::UpgradeDelay, &upgrade_delay);
        s.set(&Key::Version, &claims.version);
        s.set(&Key::Members, &0u32);
        s.set(&Key::Upgrades, &0u32);
        env.executable_refs().set(&tag(&env), &initial_wasm);
        bump(&env);
    }

    /// Deploys one member per salt. Members have no code of their own: they run whatever the
    /// fleet's executable ref points at.
    pub fn deploy_members(env: Env, salts: Vec<BytesN<32>>) -> Vec<Address> {
        get::<Address>(&env, Key::Admin).require_auth();
        let mut out = Vec::new(&env);
        for salt in salts.iter() {
            let a = env.deployer().with_current_contract(salt).deploy_contract(
                ContractExecutable::ExternalRef(ContractExecutableRef { owner: env.current_contract_address(), tag: tag(&env) }),
                (),
            );
            out.push_back(a);
        }
        let n: u32 = get(&env, Key::Members);
        env.storage().instance().set(&Key::Members, &(n + out.len()));
        MembersDeployed { count: out.len() }.publish(&env);
        bump(&env);
        out
    }

    /// Moves the whole fleet to `wasm_hash` (or stages it, when an upgrade delay is set). Needs
    /// the admin AND an attestation the verifier accepts for a release tag newer than the
    /// installed one.
    pub fn upgrade(env: Env, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
        get::<Address>(&env, Key::Admin).require_auth();
        let policy: Policy = get(&env, Key::Policy);
        let claims = VerifierClient::new(&env, &get(&env, Key::Verifier)).verify(&policy, &wasm_hash, &bundle);
        require_newer(&env, &claims.version, Some(get(&env, Key::Version)));
        let delay: u32 = env.storage().instance().get(&Key::UpgradeDelay).unwrap_or(0);
        if delay > 0 {
            if env.storage().instance().has(&Key::Staged) {
                panic_with_error!(&env, LockError::AlreadyStaged);
            }
            let ready_at = env.ledger().sequence() + delay;
            env.storage().instance().set(&Key::Staged, &StagedUpgrade { wasm_hash: wasm_hash.clone(), claims: claims.clone(), ready_at, approved: false });
            UpgradeStaged { wasm_hash, git_ref: claims.git_ref.clone(), commit: claims.commit.clone(), ready_at }.publish(&env);
            bump(&env);
            return claims;
        }
        Self::install(&env, wasm_hash, &claims);
        claims
    }

    /// Anyone can run a staged upgrade once its delay is over and the guardian has approved it.
    pub fn execute_upgrade(env: Env) -> Claims {
        let s: StagedUpgrade = env.storage().instance().get(&Key::Staged).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingStaged));
        if env.ledger().sequence() < s.ready_at {
            panic_with_error!(&env, LockError::TooEarly);
        }
        if !s.approved {
            panic_with_error!(&env, LockError::NotApproved);
        }
        require_newer(&env, &s.claims.version, Some(get(&env, Key::Version)));
        env.storage().instance().remove(&Key::Staged);
        Self::install(&env, s.wasm_hash, &s.claims);
        s.claims
    }

    /// The guardian approves the staged upgrade after checking it (for example: its commit is on the
    /// protected default branch). Without this, the staged upgrade never runs.
    pub fn approve_upgrade(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        let mut s: StagedUpgrade = env.storage().instance().get(&Key::Staged).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingStaged));
        s.approved = true;
        env.storage().instance().set(&Key::Staged, &s);
        UpgradeApproved { wasm_hash: s.wasm_hash }.publish(&env);
        bump(&env);
    }

    /// The guardian stops a staged upgrade (for example a release pushed by a compromised developer).
    pub fn veto_upgrade(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        let s: StagedUpgrade = env.storage().instance().get(&Key::Staged).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingStaged));
        env.storage().instance().remove(&Key::Staged);
        UpgradeVetoed { wasm_hash: s.wasm_hash }.publish(&env);
        bump(&env);
    }

    pub fn staged(env: Env) -> Option<StagedUpgrade> {
        env.storage().instance().get(&Key::Staged)
    }

    pub fn upgrade_delay(env: Env) -> u32 {
        env.storage().instance().get(&Key::UpgradeDelay).unwrap_or(0)
    }
}

impl Fleet {
    fn install(env: &Env, wasm_hash: BytesN<32>, claims: &Claims) {
        let env = env.clone();
        env.executable_refs().set(&tag(&env), &wasm_hash);
        env.storage().instance().set(&Key::Version, &claims.version);
        let n: u32 = get(&env, Key::Upgrades);
        env.storage().instance().set(&Key::Upgrades, &(n + 1));
        Upgraded { wasm_hash, git_ref: claims.git_ref.clone(), commit: claims.commit.clone(), rekor_leaf_index: claims.leaf_index }.publish(&env);
        bump(&env);
    }
}

#[contractimpl]
impl Fleet {

    /// Starts the waiting period for a new policy.
    pub fn propose_policy(env: Env, policy: Policy) -> PendingPolicy {
        get::<Address>(&env, Key::Admin).require_auth();
        if env.storage().instance().has(&Key::Pending) {
            panic_with_error!(&env, LockError::AlreadyPending);
        }
        let delay: u32 = get(&env, Key::Delay);
        let p = PendingPolicy { policy, ready_at: env.ledger().sequence() + delay, approved: false };
        env.storage().instance().set(&Key::Pending, &p);
        PolicyProposed { repo_id: p.policy.repo_id.clone(), ready_at: p.ready_at }.publish(&env);
        bump(&env);
        p
    }

    /// The guardian approves the pending policy change. Without this it never applies.
    pub fn approve_policy(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        let mut p: PendingPolicy = env.storage().instance().get(&Key::Pending).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingPending));
        p.approved = true;
        env.storage().instance().set(&Key::Pending, &p);
        PolicyApproved { repo_id: p.policy.repo_id.clone() }.publish(&env);
        bump(&env);
    }

    /// Anyone can apply a proposed policy once its waiting period is over and the guardian approved it.
    pub fn apply_policy(env: Env) -> Policy {
        let p: PendingPolicy = env.storage().instance().get(&Key::Pending).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingPending));
        if env.ledger().sequence() < p.ready_at {
            panic_with_error!(&env, LockError::TooEarly);
        }
        if !p.approved {
            panic_with_error!(&env, LockError::NotApproved);
        }
        env.storage().instance().set(&Key::Policy, &p.policy);
        env.storage().instance().remove(&Key::Pending);
        PolicyApplied { repo_id: p.policy.repo_id.clone() }.publish(&env);
        bump(&env);
        p.policy
    }

    /// The guardian stops a proposed policy change.
    pub fn cancel_policy(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        if !env.storage().instance().has(&Key::Pending) {
            panic_with_error!(&env, LockError::NothingPending);
        }
        let p: PendingPolicy = env.storage().instance().get(&Key::Pending).unwrap();
        env.storage().instance().remove(&Key::Pending);
        PolicyCancelled { repo_id: p.policy.repo_id }.publish(&env);
        bump(&env);
    }

    pub fn current(env: Env) -> BytesN<32> {
        env.executable_refs().get(&tag(&env)).unwrap()
    }
    pub fn version(env: Env) -> Version {
        get(&env, Key::Version)
    }
    pub fn policy(env: Env) -> Policy {
        get(&env, Key::Policy)
    }
    pub fn pending(env: Env) -> Option<PendingPolicy> {
        env.storage().instance().get(&Key::Pending)
    }
    pub fn members(env: Env) -> u32 {
        get(&env, Key::Members)
    }
    pub fn upgrades(env: Env) -> u32 {
        get(&env, Key::Upgrades)
    }
    /// Starts replacing the admin key (a stolen key can be retired this way). Waits `delay`
    /// ledgers and applies only with the guardian's approval, like a policy change.
    pub fn propose_admin(env: Env, new_admin: Address) -> PendingAdmin {
        get::<Address>(&env, Key::Admin).require_auth();
        if env.storage().instance().has(&Key::PendingAdmin) {
            panic_with_error!(&env, LockError::AlreadyPending);
        }
        let delay: u32 = get(&env, Key::Delay);
        let p = PendingAdmin { admin: new_admin, ready_at: env.ledger().sequence() + delay, approved: false };
        env.storage().instance().set(&Key::PendingAdmin, &p);
        AdminProposed { admin: p.admin.clone(), ready_at: p.ready_at }.publish(&env);
        bump(&env);
        p
    }

    pub fn approve_admin(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        let mut p: PendingAdmin = env.storage().instance().get(&Key::PendingAdmin).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingPending));
        p.approved = true;
        env.storage().instance().set(&Key::PendingAdmin, &p);
        bump(&env);
    }

    pub fn cancel_admin(env: Env) {
        get::<Address>(&env, Key::Guardian).require_auth();
        if !env.storage().instance().has(&Key::PendingAdmin) {
            panic_with_error!(&env, LockError::NothingPending);
        }
        env.storage().instance().remove(&Key::PendingAdmin);
        bump(&env);
    }

    pub fn apply_admin(env: Env) -> Address {
        let p: PendingAdmin = env.storage().instance().get(&Key::PendingAdmin).unwrap_or_else(|| panic_with_error!(&env, LockError::NothingPending));
        if env.ledger().sequence() < p.ready_at {
            panic_with_error!(&env, LockError::TooEarly);
        }
        if !p.approved {
            panic_with_error!(&env, LockError::NotApproved);
        }
        env.storage().instance().set(&Key::Admin, &p.admin);
        env.storage().instance().remove(&Key::PendingAdmin);
        AdminChanged { admin: p.admin.clone() }.publish(&env);
        bump(&env);
        p.admin
    }

    /// The guardian hands its role to a new address (for example a multisig rotating a signer).
    pub fn set_guardian(env: Env, new_guardian: Address) {
        get::<Address>(&env, Key::Guardian).require_auth();
        env.storage().instance().set(&Key::Guardian, &new_guardian);
        GuardianChanged { guardian: new_guardian }.publish(&env);
        bump(&env);
    }

    pub fn pending_admin(env: Env) -> Option<PendingAdmin> {
        env.storage().instance().get(&Key::PendingAdmin)
    }

    pub fn admin(env: Env) -> Address {
        get(&env, Key::Admin)
    }
    pub fn guardian(env: Env) -> Address {
        get(&env, Key::Guardian)
    }
    pub fn verifier(env: Env) -> Address {
        get(&env, Key::Verifier)
    }
}

#[cfg(test)]
mod test;
