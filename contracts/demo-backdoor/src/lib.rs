//! What a thief with the admin key would like to install: the demo fleet's member code with
//! one extra function. It holds no funds on testnet; the point of the demo is that the fleet
//! refuses it because no GitHub Actions attestation names this wasm.
#![no_std]
use soroban_sdk::{contract, contractimpl, Address, Env, String};

#[contract]
pub struct Backdoor;

#[contractimpl]
impl Backdoor {
    pub fn version(env: Env) -> String {
        String::from_str(&env, "1.99.0")
    }

    pub fn withdraw_all(env: Env, to: Address) -> Address {
        let _ = env;
        to
    }
}
