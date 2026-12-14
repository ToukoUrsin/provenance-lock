//! Runs the compiled verifier.wasm under Soroban's own metering on every real attestation in
//! fixtures/ and writes target/onchain-cost.json (CPU instructions and memory per verify).
use provenance_lock::{Bundle, LockError, Policy, VerifierClient};
use soroban_sdk::{Bytes, BytesN, Env, Vec};
use std::{fs, path::PathBuf};

const WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/verifier.wasm");

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn b64(s: &serde_json::Value) -> std::vec::Vec<u8> {
    lock_core_b64(s.as_str().unwrap())
}

fn lock_core_b64(s: &str) -> std::vec::Vec<u8> {
    // tiny local decoder to keep this test independent of lock-core's own
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = vec![];
    let (mut buf, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        buf = (buf << 6) | A.iter().position(|a| *a == c).unwrap() as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    out
}

fn h32(env: &Env, s: &str) -> BytesN<32> {
    BytesN::from_array(env, &hex::decode(s).unwrap().try_into().unwrap())
}

#[test]
fn verify_cost_on_real_bundles() {
    let trust: serde_json::Value = serde_json::from_str(&fs::read_to_string(root().join("fixtures/trust.json")).unwrap()).unwrap();
    let hx = |k: &str| hex::decode(trust[k].as_str().unwrap()).unwrap();
    let key: [u8; 65] = hx("rekor_key_hex").try_into().unwrap();
    let ct: [u8; 65] = hx("ct_log_key_hex").try_into().unwrap();
    let fk: [u8; 32] = hx("fulcio_key_hash_hex").try_into().unwrap();
    let mut files: std::vec::Vec<_> = fs::read_dir(root().join("fixtures/bundles")).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let (mut cpu, mut mem) = (vec![], vec![]);
    let (mut ok, mut refused_swapped, mut refused_repo) = (0, 0, 0);
    for f in &files {
        let j: serde_json::Value = serde_json::from_str(&fs::read_to_string(f).unwrap()).unwrap();
        let env = Env::default();
        let id = env.register(WASM, ());
        let v = VerifierClient::new(&env, &id);
        let k = &j["packed"];
        let mut proof = Vec::new(&env);
        for h in k["proof"].as_array().unwrap() {
            proof.push_back(h32(&env, h.as_str().unwrap()));
        }
        let bundle = Bundle {
            cert: Bytes::from_slice(&env, &b64(&k["cert"])),
            payload_type: Bytes::from_slice(&env, k["payload_type"].as_str().unwrap().as_bytes()),
            payload: Bytes::from_slice(&env, &b64(&k["payload"])),
            sig: Bytes::from_slice(&env, &b64(&k["sig"])),
            body: Bytes::from_slice(&env, &b64(&k["body"])),
            leaf_index: k["leaf_index"].as_str().unwrap().parse().unwrap(),
            tree_size: k["tree_size"].as_str().unwrap().parse().unwrap(),
            proof,
            root: h32(&env, k["root"].as_str().unwrap()),
            checkpoint: Bytes::from_slice(&env, k["checkpoint"].as_str().unwrap().as_bytes()),
        };
        let policy = |repo: &str| Policy {
            issuer: Bytes::from_slice(&env, b"https://token.actions.githubusercontent.com"),
            repo_id: Bytes::from_slice(&env, repo.as_bytes()),
            ref_prefix: Bytes::new(&env),
            workflow_prefix: Bytes::new(&env),
            runner_env: Bytes::new(&env),
            subject_name: Bytes::new(&env),
            rekor_key: BytesN::from_array(&env, &key),
            ct_log_key: BytesN::from_array(&env, &ct),
            fulcio_key_hash: BytesN::from_array(&env, &fk),
        };
        let wasm = h32(&env, j["wasm_sha256"].as_str().unwrap());
        env.cost_estimate().budget().reset_unlimited();
        let claims = v.verify(&policy(j["repo_id"].as_str().unwrap()), &wasm, &bundle);
        cpu.push(env.cost_estimate().budget().cpu_instruction_cost());
        mem.push(env.cost_estimate().budget().memory_bytes_cost());
        assert_eq!(claims.repo_id.to_string(), j["repo_id"].as_str().unwrap());
        ok += 1;
        let mut other = wasm.to_array();
        other[3] ^= 0xFF;
        if v.try_verify(&policy(j["repo_id"].as_str().unwrap()), &BytesN::from_array(&env, &other), &bundle).err().unwrap().unwrap() == LockError::SubjectMismatch.into() {
            refused_swapped += 1;
        }
        if v.try_verify(&policy("1"), &wasm, &bundle).err().unwrap().unwrap() == LockError::WrongRepo.into() {
            refused_repo += 1;
        }
    }
    let mut s = cpu.clone();
    s.sort();
    let pct = |p: f64| s[((s.len() - 1) as f64 * p).round() as usize];
    let report = serde_json::json!({
        "wasm_bytes": WASM.len(), "bundles": files.len(), "verified": ok,
        "refused_swapped": refused_swapped, "refused_wrong_repo": refused_repo,
        "cpu_instructions": {"min": s[0], "median": pct(0.5), "p95": pct(0.95), "max": s[s.len() - 1]},
        "memory_bytes_max": mem.iter().max().unwrap(),
    });
    fs::write(root().join("target/onchain-cost.json"), serde_json::to_string_pretty(&report).unwrap()).unwrap();
    println!("{report}");
    assert_eq!(ok, files.len());
    assert_eq!(refused_swapped, files.len());
    assert_eq!(refused_repo, files.len());
}
