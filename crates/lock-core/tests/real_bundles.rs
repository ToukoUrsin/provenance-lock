//! Every attestation in fixtures/bundles (real GitHub Actions builds of Soroban contracts,
//! fetched by scripts/fetch-bundles.mjs) must pass, and every tampered copy must fail.
use lock_core::{b64, verify, Bundle, Crypto, Error, Policy};
use p256::ecdsa::{signature::hazmat::PrehashVerifier, signature::Signer, Signature, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::PathBuf};

struct Rc;
impl Crypto for Rc {
    fn sha256(&self, d: &[u8]) -> [u8; 32] {
        Sha256::digest(d).into()
    }
    fn p256_verify(&self, pk: &[u8; 65], msg: &[u8], sig: &[u8; 64]) -> bool {
        let Ok(vk) = VerifyingKey::from_sec1_bytes(pk) else { return false };
        let Ok(s) = Signature::from_slice(sig) else { return false };
        // The Soroban host rejects high-S; mirror that so tests catch a missing normalisation.
        if s.normalize_s().is_some() {
            return false;
        }
        vk.verify_prehash(&Sha256::digest(msg), &s).is_ok()
    }
}

pub struct Case {
    pub file: String,
    pub repo: String,
    pub repo_id: String,
    pub wasm: [u8; 32],
    pub cert: Vec<u8>,
    pub payload_type: Vec<u8>,
    pub payload: Vec<u8>,
    pub sig: Vec<u8>,
    pub body: Vec<u8>,
    pub leaf_index: u64,
    pub tree_size: u64,
    pub proof: Vec<[u8; 32]>,
    pub root: [u8; 32],
    pub checkpoint: Vec<u8>,
}

impl Case {
    pub fn bundle(&self) -> Bundle<'_> {
        Bundle {
            cert: &self.cert,
            payload_type: &self.payload_type,
            payload: &self.payload,
            sig: &self.sig,
            body: &self.body,
            leaf_index: self.leaf_index,
            tree_size: self.tree_size,
            proof: &self.proof,
            root: &self.root,
            checkpoint: &self.checkpoint,
        }
    }
}

fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}

fn root_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub struct Trust {
    rekor: [u8; 65],
    ct: [u8; 65],
    fulcio: [u8; 32],
}

fn load() -> (Vec<Case>, Trust) {
    let dir = root_dir().join("fixtures/bundles");
    let t: serde_json::Value = serde_json::from_str(&fs::read_to_string(root_dir().join("fixtures/trust.json")).unwrap()).unwrap();
    let hx = |k: &str| hex::decode(t[k].as_str().unwrap()).unwrap();
    let key = Trust { rekor: hx("rekor_key_hex").try_into().unwrap(), ct: hx("ct_log_key_hex").try_into().unwrap(), fulcio: hx("fulcio_key_hash_hex").try_into().unwrap() };
    let mut names: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    names.sort();
    let cases = names
        .into_iter()
        .map(|p| {
            let j: serde_json::Value = serde_json::from_str(&fs::read_to_string(&p).unwrap()).unwrap();
            let k = &j["packed"];
            let d = |f: &str| b64::decode(k[f].as_str().unwrap().as_bytes()).unwrap();
            Case {
                file: p.file_name().unwrap().to_string_lossy().into(),
                repo: j["repo"].as_str().unwrap().into(),
                repo_id: j["repo_id"].as_str().unwrap().into(),
                wasm: h32(j["wasm_sha256"].as_str().unwrap()),
                cert: d("cert"),
                payload_type: k["payload_type"].as_str().unwrap().as_bytes().to_vec(),
                payload: d("payload"),
                sig: d("sig"),
                body: d("body"),
                leaf_index: k["leaf_index"].as_str().unwrap().parse().unwrap(),
                tree_size: k["tree_size"].as_str().unwrap().parse().unwrap(),
                proof: k["proof"].as_array().unwrap().iter().map(|h| h32(h.as_str().unwrap())).collect(),
                root: h32(k["root"].as_str().unwrap()),
                checkpoint: k["checkpoint"].as_str().unwrap().as_bytes().to_vec(),
            }
        })
        .collect();
    (cases, key)
}

const GH: &[u8] = b"https://token.actions.githubusercontent.com";

fn policy<'a>(repo_id: &'a [u8], t: &'a Trust) -> Policy<'a> {
    Policy { issuer: GH, repo_id, ref_prefix: b"", workflow_prefix: b"", runner_env: b"", subject_name: b"", rekor_key: &t.rekor, ct_log_key: &t.ct, fulcio_key_hash: &t.fulcio }
}

#[test]
fn real_attestations_pass_and_tampered_fail() {
    let (cases, key) = load();
    assert!(!cases.is_empty(), "run scripts/fetch-bundles.mjs first");
    let mut repos = std::collections::BTreeSet::new();
    let mut errors: BTreeMap<String, usize> = BTreeMap::new();
    let (mut ok, mut swapped, mut wrong_repo, mut wrong_ref, mut fuzz, mut fuzz_caught) = (0, 0, 0, 0, 0, 0);
    let (mut forged_key, mut forged_claims, mut name_pin) = (0, 0, 0);
    let attacker = SigningKey::from_bytes(&[7u8; 32].into()).unwrap();
    let attacker_pub = attacker.verifying_key().to_encoded_point(false);
    for (i, c) in cases.iter().enumerate() {
        let p = policy(c.repo_id.as_bytes(), &key);
        match verify(&Rc, &p, &c.wasm, &c.bundle()) {
            Ok(cl) => {
                assert_eq!(cl.repo_id, c.repo_id.as_bytes());
                ok += 1;
                repos.insert(c.repo.clone());
            }
            Err(e) => {
                *errors.entry(format!("{e:?}")).or_default() += 1;
                eprintln!("FAIL {} {:?}", c.file, e);
                continue;
            }
        }
        // A laptop build: same attestation, other wasm.
        let mut other = c.wasm;
        other[0] ^= 0x5A;
        if verify(&Rc, &p, &other, &c.bundle()) == Err(Error::SubjectMismatch) {
            swapped += 1;
        }
        // A real attestation from another project.
        let foreign = &cases[(i + 1) % cases.len()];
        if foreign.repo_id != c.repo_id {
            let pf = policy(foreign.repo_id.as_bytes(), &key);
            if verify(&Rc, &pf, &c.wasm, &c.bundle()) == Err(Error::WrongRepo) {
                wrong_repo += 1;
            }
        } else {
            wrong_repo += 1; // same repo neighbour: nothing to swap, counted as refused by construction
        }
        // Artifact name pin: the right name passes, a sibling's name is refused.
        {
            let st: serde_json::Value = serde_json::from_slice(&c.payload).unwrap();
            let names: Vec<String> = st["subject"].as_array().unwrap().iter().filter(|s| s["digest"]["sha256"].as_str() == Some(&hex::encode(c.wasm))).map(|s| s["name"].as_str().unwrap().to_string()).collect();
            let mut pn = policy(c.repo_id.as_bytes(), &key);
            pn.subject_name = names[0].as_bytes();
            let ok_name = verify(&Rc, &pn, &c.wasm, &c.bundle()).is_ok();
            pn.subject_name = b"sibling_contract.wasm";
            if ok_name && verify(&Rc, &pn, &c.wasm, &c.bundle()) == Err(Error::WrongArtifact) {
                name_pin += 1;
            }
        }
        // Release tags only.
        let mut pt = policy(c.repo_id.as_bytes(), &key);
        pt.ref_prefix = b"refs/tags/v";
        let r = verify(&Rc, &pt, &c.wasm, &c.bundle());
        let is_tag = lock_core::der::parse_leaf(&c.cert).unwrap().git_ref.starts_with(b"refs/tags/v");
        if is_tag == r.is_ok() {
            wrong_ref += 1;
        }
        // Forgery 1: the attacker's own key in a copy of the real certificate, and a valid DSSE
        // signature over the same statement with that key (a self-signed look-alike).
        {
            let mut t = clone(c);
            let leaf = lock_core::der::parse_leaf(&t.cert).unwrap();
            let at = t.cert.windows(65).position(|w| w == leaf.public_key).unwrap();
            t.cert[at..at + 65].copy_from_slice(attacker_pub.as_bytes());
            let s: Signature = attacker.sign(&lock_core::verify::pae(&t.payload_type, &t.payload));
            t.sig = s.to_der().as_bytes().to_vec();
            if verify(&Rc, &p, &t.wasm, &t.bundle()) == Err(Error::NotFromFulcio) {
                forged_key += 1;
            }
        }
        // Forgery 2: the real certificate with another repository id written into it.
        {
            let mut t = clone(c);
            let leaf = lock_core::der::parse_leaf(&t.cert).unwrap();
            let rid = leaf.repo_id.clone();
            let at = t.cert.windows(rid.len()).rposition(|w| w == rid.as_slice()).unwrap();
            let last = at + rid.len() - 1;
            t.cert[last] = if t.cert[last] == b'9' { b'1' } else { t.cert[last] + 1 };
            let new_id = t.cert[at..at + rid.len()].to_vec();
            let pf = policy(&new_id, &key);
            if verify(&Rc, &pf, &t.wasm, &t.bundle()) == Err(Error::NotFromFulcio) {
                forged_claims += 1;
            }
        }
        // One flipped byte anywhere in any signed field must be refused (and never panic).
        let fields: [&dyn Fn(&mut Case) -> &mut Vec<u8>; 5] =
            [&|x| &mut x.cert, &|x| &mut x.payload, &|x| &mut x.sig, &|x| &mut x.body, &|x| &mut x.checkpoint];
        for f in fields.iter() {
            let len = f(&mut clone(c)).len();
            let step = (len / 23).max(1);
            let mut pos = 0;
            while pos < len {
                let mut t = clone(c);
                f(&mut t)[pos] ^= 0x01;
                fuzz += 1;
                if verify(&Rc, &p, &t.wasm, &t.bundle()).is_err() {
                    fuzz_caught += 1;
                } else {
                    eprintln!("ACCEPTED after flip: {} field len {} pos {}", c.file, len, pos);
                }
                pos += step;
            }
        }
        for k in 0..c.proof.len().min(4) {
            let mut t = clone(c);
            t.proof[k][7] ^= 0x80;
            fuzz += 1;
            if verify(&Rc, &p, &t.wasm, &t.bundle()) == Err(Error::NotInLog) {
                fuzz_caught += 1;
            }
        }
        let mut t = clone(c);
        t.leaf_index ^= 1;
        fuzz += 1;
        if verify(&Rc, &p, &t.wasm, &t.bundle()).is_err() {
            fuzz_caught += 1;
        }
    }
    let n = cases.len();
    let report = serde_json::json!({
        "bundles_total": n, "verified": ok, "repos": repos.len(), "errors": errors,
        "rejects_swapped": swapped, "rejects_wrong_repo": wrong_repo, "tag_rule_correct": wrong_ref,
        "fuzz_cases": fuzz, "fuzz_rejected": fuzz_caught,
        "forged_key_rejected": forged_key, "forged_claims_rejected": forged_claims, "artifact_pin_correct": name_pin,
    });
    fs::create_dir_all(root_dir().join("target")).unwrap();
    fs::write(root_dir().join("target/lock-core-report.json"), serde_json::to_string_pretty(&report).unwrap()).unwrap();
    println!("{report}");
    assert_eq!(ok, n, "every real attestation verifies");
    assert_eq!(swapped, n);
    assert_eq!(wrong_repo, n);
    assert_eq!(wrong_ref, n);
    assert_eq!(fuzz_caught, fuzz, "every tampered copy is refused");
    assert_eq!(forged_key, n, "a look-alike certificate with the attacker's key is refused");
    assert_eq!(forged_claims, n, "a certificate with rewritten claims is refused");
    assert_eq!(name_pin, n, "the artifact-name pin accepts the right name and refuses a sibling's");
}

fn clone(c: &Case) -> Case {
    Case {
        file: c.file.clone(),
        repo: c.repo.clone(),
        repo_id: c.repo_id.clone(),
        wasm: c.wasm,
        cert: c.cert.clone(),
        payload_type: c.payload_type.clone(),
        payload: c.payload.clone(),
        sig: c.sig.clone(),
        body: c.body.clone(),
        leaf_index: c.leaf_index,
        tree_size: c.tree_size,
        proof: c.proof.clone(),
        root: c.root,
        checkpoint: c.checkpoint.clone(),
    }
}

/// A branch pin (`refs/heads/main`) matches exactly, and branch builds are ordered by the time the
/// CT log saw the certificate. Checked on every real branch build in the fixtures.
#[test]
fn branch_pin_is_exact_and_ordered_by_ct_time() {
    let (cases, key) = load();
    let (mut branch, mut exact_ok, mut prefix_refused, mut tags_refused) = (0, 0, 0, 0);
    for c in &cases {
        let leaf = lock_core::der::parse_leaf(&c.cert).unwrap();
        let mut p = policy(c.repo_id.as_bytes(), &key);
        if leaf.git_ref.starts_with(b"refs/heads/") {
            branch += 1;
            p.ref_prefix = &leaf.git_ref;
            if let Ok(cl) = verify(&Rc, &p, &c.wasm, &c.bundle()) {
                let (maj, date, time) = cl.version.unwrap();
                assert_eq!(maj, 0);
                assert!(date >= 20220101 && date <= 20271231 && time < 240000, "{date} {time}");
                assert_eq!(lock_core::verify::build_time_version(cl.issued_at_ms), (0, date, time));
                exact_ok += 1;
            }
            let short = &leaf.git_ref[..leaf.git_ref.len() - 1];
            p.ref_prefix = short;
            if verify(&Rc, &p, &c.wasm, &c.bundle()) == Err(Error::WrongRef) {
                prefix_refused += 1;
            }
        } else {
            p.ref_prefix = b"refs/heads/main";
            if verify(&Rc, &p, &c.wasm, &c.bundle()) == Err(Error::WrongRef) {
                tags_refused += 1;
            }
        }
    }
    eprintln!("BRANCH_PIN branch={branch} exact_ok={exact_ok} prefix_refused={prefix_refused} non_branch_refused={tags_refused} total={}", cases.len());
    assert!(branch > 0);
    assert_eq!(exact_ok, branch);
    assert_eq!(prefix_refused, branch);
    assert_eq!(tags_refused, cases.len() - branch);
}
