//! An ordinary upgradeable contract. The only Provenance Lock code is the last line of
//! `upgrade`.
#![no_std]
use provenance_lock::{Bundle, Claims, Policy};
use soroban_sdk::{contract, contractimpl, contracttype, Address, BytesN, Env};

#[contracttype]
enum Key {
    Admin,
    Verifier,
    Policy,
    Count,
}

#[contract]
pub struct LockedCounter;

#[contractimpl]
impl LockedCounter {
    pub fn __constructor(env: Env, admin: Address, verifier: Address, policy: Policy) {
        env.storage().instance().set(&Key::Admin, &admin);
        env.storage().instance().set(&Key::Verifier, &verifier);
        env.storage().instance().set(&Key::Policy, &policy);
    }

    pub fn increment(env: Env) -> u32 {
        let n: u32 = env.storage().instance().get(&Key::Count).unwrap_or(0) + 1;
        env.storage().instance().set(&Key::Count, &n);
        n
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>, bundle: Bundle) -> Claims {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        let (verifier, policy): (Address, Policy) =
            (env.storage().instance().get(&Key::Verifier).unwrap(), env.storage().instance().get(&Key::Policy).unwrap());
        provenance_lock::require_attested_upgrade(&env, &verifier, &policy, &wasm_hash, &bundle)
    }
}

#[cfg(test)]
mod test;
