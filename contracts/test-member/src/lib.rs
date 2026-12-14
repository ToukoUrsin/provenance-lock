#![no_std]
use soroban_sdk::{contract, contractimpl};

#[contract]
pub struct TestMember;

#[contractimpl]
impl TestMember {
    pub fn version() -> u32 {
        1
    }
}
