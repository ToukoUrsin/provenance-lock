//! Provenance Account: lock a contract that is already deployed, without changing its code.
//!
//! Most upgradeable Soroban contracts check `admin.require_auth()` before
//! `update_current_contract_wasm`. Make this account their admin (one `set_admin` call) and the
//! admin signature itself carries the rule: the account's `__check_auth` approves
//!
//! - an upgrade call (`upgrade` by default) only for a wasm hash that was *staged* here with a
//!   valid GitHub Actions / Sigstore attestation for a newer release, only after the staging
//!   delay, and only once the guardian approved it (silence blocks; the guardian can also veto);
//! - a short allow-list of everyday admin calls (for example `set_fee`) with the owner's key;
//! - nothing else: handing the admin role away, deploying contracts, or any call not listed.
//!
//! A thief with the owner's key can therefore pause nothing, steal nothing and install nothing
//! that GitHub Actions did not build from the pinned repository, and every staged release is
//! public for the delay. Changing the account's own rules is timelocked and needs the guardian's
//! approval the same way.
#![no_std]
use provenance_lock::{require_newer, Bundle, Claims, LockError, Policy, VerifierClient, Version};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, Address, BytesN, Env, Symbol, TryFromVal, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    /// The call is not an upgrade and not on the allow-list (for example `set_admin`).
    NotAllowed = 30,
    /// The upgrade's wasm hash was not staged for this contract.
    NotStaged = 31,
    /// The staged upgrade's delay has not passed.
    TooEarly = 32,
    /// The upgrade call has no wasm hash as its first argument.
    BadUpgradeCall = 33,
    /// Nothing is pending.
    NothingPending = 34,
    /// A rules change is already pending.
    AlreadyPending = 35,
    /// The staged upgrade has no approval from the guardian yet.
    NotApproved = 36,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Owner,
    Guardian,
    Verifier,
    Rules,
    Pending,
    Staged(Address),
    Version(Address),
    PendingOwner,
}

/// A change of owner key waiting for its delay and the guardian's approval.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingOwner {
    pub owner: BytesN<32>,
    pub ready_at: u32,
    pub approved: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerChanged {
    pub owner: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianChanged {
    pub guardian: Address,
}

/// Everything the account enforces, changed only through propose -> delay -> apply.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rules {
    pub policy: Policy,
    /// Function names that replace code (`upgrade`).
    pub upgrade_fns: Vec<Symbol>,
    /// Everyday admin functions the owner may call directly (`set_fee`).
    pub allowed_fns: Vec<Symbol>,
    /// Ledgers a staged upgrade waits; the guardian can veto meanwhile.
    pub delay: u32,
    /// Ledgers a change of these rules waits (should be much longer than `delay`).
    pub rules_delay: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Staged {
    pub wasm_hash: BytesN<32>,
    pub claims: Claims,
    pub ready_at: u32,
    /// Set by the guardian; the upgrade signature is refused until then.
    pub approved: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRules {
    pub rules: Rules,
    pub ready_at: u32,
    /// Set by the guardian; `apply_rules` refuses until then.
    pub approved: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeStaged {
    #[topic]
    pub target: Address,
    pub wasm_hash: BytesN<32>,
    pub git_ref: soroban_sdk::String,
    pub ready_at: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeApproved {
    #[topic]
    pub target: Address,
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeVetoed {
    #[topic]
    pub target: Address,
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeSigned {
    #[topic]
    pub target: Address,
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RulesProposed {
    pub ready_at: u32,
    pub allowed_fns: Vec<Symbol>,
    pub upgrade_fns: Vec<Symbol>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RulesApplied {
    pub allowed_fns: Vec<Symbol>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RulesApproved {
    pub ready_at: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RulesCancelled {
    pub ready_at: u32,
}

fn bump(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max / 2, max);
}

fn rules(env: &Env) -> Rules {
    env.storage().instance().get(&Key::Rules).unwrap()
}

#[contract]
pub struct ProvenanceAccount;

#[contractimpl]
impl ProvenanceAccount {
    pub fn __constructor(env: Env, owner: BytesN<32>, guardian: Address, verifier: Address, rules: Rules) {
        let s = env.storage().instance();
        s.set(&Key::Owner, &owner);
        s.set(&Key::Guardian, &guardian);
        s.set(&Key::Verifier, &verifier);
        s.set(&Key::Rules, &rules);
        bump(&env);
    }

    /// Checks an attestation for `wasm_hash` (a newer release than `target` runs now) and starts
    /// its delay. Needs this account's own authorization (the owner's key).
    pub fn stage_upgrade(env: Env, target: Address, wasm_hash: BytesN<32>, bundle: Bundle) -> Staged {
        env.current_contract_address().require_auth();
        let r = rules(&env);
        let claims = VerifierClient::new(&env, &env.storage().instance().get(&Key::Verifier).unwrap()).verify(&r.policy, &wasm_hash, &bundle);
        require_newer(&env, &claims.version, env.storage().persistent().get(&Key::Version(target.clone())));
        let s = Staged { wasm_hash: wasm_hash.clone(), claims: claims.clone(), ready_at: env.ledger().sequence() + r.delay, approved: false };
        env.storage().persistent().set(&Key::Staged(target.clone()), &s);
        UpgradeStaged { target, wasm_hash, git_ref: claims.git_ref, ready_at: s.ready_at }.publish(&env);
        bump(&env);
        s
    }

    /// The guardian approves a staged upgrade after checking it. Without this it never runs.
    pub fn approve(env: Env, target: Address) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        let key = Key::Staged(target.clone());
        let mut s: Staged = env.storage().persistent().get(&key).unwrap_or_else(|| panic_with_error!(&env, AccountError::NotStaged));
        s.approved = true;
        env.storage().persistent().set(&key, &s);
        UpgradeApproved { target, wasm_hash: s.wasm_hash }.publish(&env);
        bump(&env);
    }

    /// The guardian stops a staged upgrade.
    pub fn veto(env: Env, target: Address) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        let s: Staged = env.storage().persistent().get(&Key::Staged(target.clone())).unwrap_or_else(|| panic_with_error!(&env, AccountError::NotStaged));
        env.storage().persistent().remove(&Key::Staged(target.clone()));
        UpgradeVetoed { target, wasm_hash: s.wasm_hash }.publish(&env);
        bump(&env);
    }

    pub fn propose_rules(env: Env, new_rules: Rules) -> PendingRules {
        env.current_contract_address().require_auth();
        if env.storage().instance().has(&Key::Pending) {
            panic_with_error!(&env, AccountError::AlreadyPending);
        }
        let p = PendingRules { rules: new_rules, ready_at: env.ledger().sequence() + rules(&env).rules_delay.max(1), approved: false };
        env.storage().instance().set(&Key::Pending, &p);
        RulesProposed { ready_at: p.ready_at, allowed_fns: p.rules.allowed_fns.clone(), upgrade_fns: p.rules.upgrade_fns.clone() }.publish(&env);
        bump(&env);
        p
    }

    /// The guardian approves a pending rules change. Without this it never applies.
    pub fn approve_rules(env: Env) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        let mut p: PendingRules = env.storage().instance().get(&Key::Pending).unwrap_or_else(|| panic_with_error!(&env, AccountError::NothingPending));
        p.approved = true;
        env.storage().instance().set(&Key::Pending, &p);
        RulesApproved { ready_at: p.ready_at }.publish(&env);
        bump(&env);
    }

    pub fn apply_rules(env: Env) {
        let p: PendingRules = env.storage().instance().get(&Key::Pending).unwrap_or_else(|| panic_with_error!(&env, AccountError::NothingPending));
        if env.ledger().sequence() < p.ready_at {
            panic_with_error!(&env, AccountError::TooEarly);
        }
        if !p.approved {
            panic_with_error!(&env, AccountError::NotApproved);
        }
        env.storage().instance().set(&Key::Rules, &p.rules);
        env.storage().instance().remove(&Key::Pending);
        RulesApplied { allowed_fns: p.rules.allowed_fns }.publish(&env);
        bump(&env);
    }

    pub fn cancel_rules(env: Env) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        let p: PendingRules = env.storage().instance().get(&Key::Pending).unwrap_or_else(|| panic_with_error!(&env, AccountError::NothingPending));
        env.storage().instance().remove(&Key::Pending);
        RulesCancelled { ready_at: p.ready_at }.publish(&env);
        bump(&env);
    }

    pub fn pending_rules(env: Env) -> Option<PendingRules> {
        env.storage().instance().get(&Key::Pending)
    }

    pub fn staged(env: Env, target: Address) -> Option<Staged> {
        env.storage().persistent().get(&Key::Staged(target))
    }
    pub fn version_of(env: Env, target: Address) -> Option<Version> {
        env.storage().persistent().get(&Key::Version(target))
    }
    pub fn rules(env: Env) -> Rules {
        rules(&env)
    }
    /// Starts replacing the owner key (retire a stolen key). Needs the owner's signature, waits
    /// `rules_delay` ledgers and applies only with the guardian's approval.
    pub fn propose_owner(env: Env, new_owner: BytesN<32>) -> PendingOwner {
        env.current_contract_address().require_auth();
        if env.storage().instance().has(&Key::PendingOwner) {
            panic_with_error!(&env, AccountError::AlreadyPending);
        }
        let p = PendingOwner { owner: new_owner, ready_at: env.ledger().sequence() + rules(&env).rules_delay.max(1), approved: false };
        env.storage().instance().set(&Key::PendingOwner, &p);
        bump(&env);
        p
    }

    pub fn approve_owner(env: Env) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        let mut p: PendingOwner = env.storage().instance().get(&Key::PendingOwner).unwrap_or_else(|| panic_with_error!(&env, AccountError::NothingPending));
        p.approved = true;
        env.storage().instance().set(&Key::PendingOwner, &p);
        bump(&env);
    }

    pub fn cancel_owner(env: Env) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        if !env.storage().instance().has(&Key::PendingOwner) {
            panic_with_error!(&env, AccountError::NothingPending);
        }
        env.storage().instance().remove(&Key::PendingOwner);
        bump(&env);
    }

    pub fn apply_owner(env: Env) {
        let p: PendingOwner = env.storage().instance().get(&Key::PendingOwner).unwrap_or_else(|| panic_with_error!(&env, AccountError::NothingPending));
        if env.ledger().sequence() < p.ready_at {
            panic_with_error!(&env, AccountError::TooEarly);
        }
        if !p.approved {
            panic_with_error!(&env, AccountError::NotApproved);
        }
        env.storage().instance().set(&Key::Owner, &p.owner);
        env.storage().instance().remove(&Key::PendingOwner);
        OwnerChanged { owner: p.owner }.publish(&env);
        bump(&env);
    }

    /// The guardian hands its role to a new address.
    pub fn set_guardian(env: Env, new_guardian: Address) {
        let g: Address = env.storage().instance().get(&Key::Guardian).unwrap();
        g.require_auth();
        env.storage().instance().set(&Key::Guardian, &new_guardian);
        GuardianChanged { guardian: new_guardian }.publish(&env);
        bump(&env);
    }

    pub fn owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&Key::Owner).unwrap()
    }
}

/// What the owner signs with: an ed25519 signature over the authorization payload.
#[contracttype]
#[derive(Clone)]
pub struct OwnerSignature {
    pub signature: BytesN<64>,
}

/// The account's own functions the owner may authorize (each is staged or timelocked).
const SELF_FNS: [&str; 3] = ["stage_upgrade", "propose_rules", "propose_owner"];

#[contractimpl]
impl CustomAccountInterface for ProvenanceAccount {
    type Signature = OwnerSignature;
    type Error = AccountError;

    fn __check_auth(env: Env, payload: Hash<32>, sig: OwnerSignature, contexts: Vec<Context>) -> Result<(), AccountError> {
        let owner: BytesN<32> = env.storage().instance().get(&Key::Owner).unwrap();
        env.crypto().ed25519_verify(&owner, &payload.clone().into(), &sig.signature);
        let r = rules(&env);
        let me = env.current_contract_address();
        for ctx in contexts.iter() {
            let c = match ctx {
                Context::Contract(c) => c,
                _ => return Err(AccountError::NotAllowed),
            };
            if c.contract == me {
                if SELF_FNS.iter().any(|f| c.fn_name == Symbol::new(&env, f)) {
                    continue;
                }
                return Err(AccountError::NotAllowed);
            }
            if r.upgrade_fns.contains(&c.fn_name) {
                let first = c.args.get(0).ok_or(AccountError::BadUpgradeCall)?;
                let wasm = BytesN::<32>::try_from_val(&env, &first).map_err(|_| AccountError::BadUpgradeCall)?;
                let key = Key::Staged(c.contract.clone());
                let s: Staged = env.storage().persistent().get(&key).ok_or(AccountError::NotStaged)?;
                if s.wasm_hash != wasm {
                    return Err(AccountError::NotStaged);
                }
                if env.ledger().sequence() < s.ready_at {
                    return Err(AccountError::TooEarly);
                }
                if !s.approved {
                    return Err(AccountError::NotApproved);
                }
                env.storage().persistent().remove(&key);
                env.storage().persistent().set(&Key::Version(c.contract.clone()), &s.claims.version);
                UpgradeSigned { target: c.contract.clone(), wasm_hash: wasm }.publish(&env);
                continue;
            }
            if r.allowed_fns.contains(&c.fn_name) {
                continue;
            }
            return Err(AccountError::NotAllowed);
        }
        Ok(())
    }
}

// Keep the LockError codes visible in this contract's spec for clients.
#[allow(dead_code)]
fn _codes(_: LockError) {}

#[cfg(test)]
mod test;
