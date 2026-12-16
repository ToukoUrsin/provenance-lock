//! The whole check, in the order it runs. Each step names the error it raises.
use crate::{b64, der, hex_lower, json, merkle, Crypto, Error};
use alloc::vec::Vec;

/// What the contract owner pins. Empty `workflow_prefix` / `runner_env` mean "any".
pub struct Policy<'a> {
    /// OIDC issuer, normally `https://token.actions.githubusercontent.com`.
    pub issuer: &'a [u8],
    /// GitHub's numeric repository id as text (stable across renames and transfers).
    pub repo_id: &'a [u8],
    /// Allowed source refs. A tag prefix such as `refs/tags/v` (release tags), or a branch
    /// `refs/heads/main`, which must then match exactly: only code on that (protected) branch.
    pub ref_prefix: &'a [u8],
    /// Allowed build signer URIs, for example
    /// `https://github.com/OWNER/REPO/.github/workflows/release.yml@`.
    pub workflow_prefix: &'a [u8],
    /// `github-hosted`, `self-hosted` or empty.
    pub runner_env: &'a [u8],
    /// The start of the artifact's file name in the in-toto subject (for example `pool` or
    /// `reflector-pulse-contract`; names often carry the version after it), or empty for any.
    /// Pin it when one repository releases several contracts, so a sibling contract's genuine
    /// build cannot be installed in place of this one.
    pub subject_name: &'a [u8],
    /// Rekor's P-256 public key (SEC1 uncompressed).
    pub rekor_key: &'a [u8; 65],
    /// The Certificate Transparency log Fulcio submits to (ctfe.sigstore.dev), P-256.
    pub ct_log_key: &'a [u8; 65],
    /// SHA-256 of the Fulcio intermediate's SubjectPublicKeyInfo (the leaf's issuer).
    pub fulcio_key_hash: &'a [u8; 32],
}

/// One attestation in the shape the contract takes it (see packages/cli/src/pack.ts).
pub struct Bundle<'a> {
    pub cert: &'a [u8],
    pub payload_type: &'a [u8],
    pub payload: &'a [u8],
    pub sig: &'a [u8],
    /// Rekor's canonicalized entry body (the log leaf).
    pub body: &'a [u8],
    pub leaf_index: u64,
    pub tree_size: u64,
    pub proof: &'a [[u8; 32]],
    pub root: &'a [u8; 32],
    /// The signed checkpoint note.
    pub checkpoint: &'a [u8],
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Claims {
    pub repo_id: Vec<u8>,
    pub repo_uri: Vec<u8>,
    pub git_ref: Vec<u8>,
    pub workflow: Vec<u8>,
    pub commit: Vec<u8>,
    pub runner: Vec<u8>,
    /// From `refs/tags/vMAJOR.MINOR.PATCH`. For a branch build, the time Fulcio issued the
    /// certificate (from the verified CT timestamp, UTC) as `0.YYYYMMDD.HHMMSS`, so later builds of
    /// the branch compare as newer. None for any other ref.
    pub version: Option<(u32, u32, u32)>,
    /// When Fulcio issued the certificate (ms since 1970), from the CT log's signed timestamp.
    pub issued_at_ms: u64,
    pub leaf_index: u64,
    pub tree_size: u64,
}

pub const IN_TOTO_TYPE: &[u8] = b"application/vnd.in-toto+json";
pub const STATEMENT_V1: &[u8] = b"https://in-toto.io/Statement/v1";
pub const SLSA_V1: &[u8] = b"https://slsa.dev/provenance/v1";

/// A branch build's order: (0, YYYYMMDD, HHMMSS) of the certificate's CT timestamp, UTC.
pub fn build_time_version(ms: u64) -> (u32, u32, u32) {
    let secs = ms / 1000;
    let days = (secs / 86400) as i64;
    let sod = (secs % 86400) as u32;
    // civil_from_days (Howard Hinnant), days since 1970-01-01
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (0, (y * 10_000 + m * 100 + d) as u32, (sod / 3600) * 10_000 + (sod / 60 % 60) * 100 + sod % 60)
}

/// `refs/tags/v1.2.3` -> (1, 2, 3). Pre-release or build suffixes are refused.
pub fn tag_version(r: &[u8]) -> Option<(u32, u32, u32)> {
    let v = r.strip_prefix(b"refs/tags/v")?;
    let mut parts = [0u32; 3];
    let mut n = 0;
    for p in v.split(|c| *c == b'.') {
        if n == 3 || p.is_empty() || p.len() > 9 || (p.len() > 1 && p[0] == b'0') {
            return None;
        }
        let mut x = 0u32;
        for c in p {
            if !c.is_ascii_digit() {
                return None;
            }
            x = x * 10 + (c - b'0') as u32;
        }
        parts[n] = x;
        n += 1;
    }
    if n == 3 {
        Some((parts[0], parts[1], parts[2]))
    } else {
        None
    }
}

fn check_statement(payload: &[u8], wasm_hash: &[u8; 32], subject_name: &[u8]) -> Result<(), Error> {
    let t = json::str_at(payload, 0, &[b"_type"]).map_err(|_| Error::BadStatement)?;
    if t != STATEMENT_V1 {
        return Err(Error::BadStatement);
    }
    let pt = json::str_at(payload, 0, &[b"predicateType"]).map_err(|_| Error::BadStatement)?;
    if pt != SLSA_V1 {
        return Err(Error::WrongPredicate);
    }
    let subj = json::get(payload, 0, b"subject").ok().flatten().ok_or(Error::BadStatement)?;
    let want = hex_lower(wasm_hash);
    let mut digest_found = false;
    for item in json::items(payload, subj).map_err(|_| Error::BadStatement)? {
        if let Ok(d) = json::str_at(payload, item, &[b"digest", b"sha256"]) {
            if d == want {
                if subject_name.is_empty() || json::str_at(payload, item, &[b"name"]).map(|n| n.starts_with(subject_name)).unwrap_or(false) {
                    return Ok(());
                }
                digest_found = true;
            }
        }
    }
    Err(if digest_found { Error::WrongArtifact } else { Error::SubjectMismatch })
}

/// DSSE pre-authentication encoding: what the signature covers.
pub fn pae(payload_type: &[u8], payload: &[u8]) -> Vec<u8> {
    fn dec(out: &mut Vec<u8>, mut n: usize) {
        let mut d = [0u8; 20];
        let mut k = d.len();
        loop {
            k -= 1;
            d[k] = b'0' + (n % 10) as u8;
            n /= 10;
            if n == 0 {
                break;
            }
        }
        out.extend_from_slice(&d[k..]);
    }
    let mut m = Vec::with_capacity(payload.len() + payload_type.len() + 32);
    m.extend_from_slice(b"DSSEv1 ");
    dec(&mut m, payload_type.len());
    m.push(b' ');
    m.extend_from_slice(payload_type);
    m.push(b' ');
    dec(&mut m, payload.len());
    m.push(b' ');
    m.extend_from_slice(payload);
    m
}

/// The DER inside a PEM text (header, base64 lines, footer).
fn pem_der(pem: &[u8]) -> Option<Vec<u8>> {
    const BEGIN: &[u8] = b"-----BEGIN CERTIFICATE-----";
    const END: &[u8] = b"-----END CERTIFICATE-----";
    let start = pem.windows(BEGIN.len()).position(|w| w == BEGIN)? + BEGIN.len();
    let stop = start + pem[start..].windows(END.len()).position(|w| w == END)?;
    let body: Vec<u8> = pem[start..stop].iter().copied().filter(|c| !matches!(c, b'\n' | b'\r')).collect();
    b64::decode(&body)
}

/// The Rekor dsse v0.0.1 entry must be about this payload, signed with this signature by this cert.
fn check_body<C: Crypto>(c: &C, b: &Bundle) -> Result<(), Error> {
    let body = b.body;
    let e = |_| Error::BodyMismatch;
    if json::str_at(body, 0, &[b"kind"]).map_err(e)? != b"dsse" {
        return Err(Error::BodyMismatch);
    }
    if json::str_at(body, 0, &[b"apiVersion"]).map_err(e)? != b"0.0.1" {
        return Err(Error::BodyMismatch);
    }
    if json::str_at(body, 0, &[b"spec", b"payloadHash", b"algorithm"]).map_err(e)? != b"sha256" {
        return Err(Error::BodyMismatch);
    }
    let ph = json::str_at(body, 0, &[b"spec", b"payloadHash", b"value"]).map_err(e)?;
    if ph != hex_lower(&c.sha256(b.payload)) {
        return Err(Error::BodyMismatch);
    }
    let sigs = json::path(body, 0, &[b"spec", b"signatures"]).map_err(e)?.ok_or(Error::BodyMismatch)?;
    let want_sig = b64::encode(b.sig);
    for item in json::items(body, sigs).map_err(e)? {
        let s = json::str_at(body, item, &[b"signature"]).map_err(e)?;
        if s != want_sig {
            continue;
        }
        let v = json::str_at(body, item, &[b"verifier"]).map_err(e)?;
        let pem = b64::decode(&v).ok_or(Error::BodyMismatch)?;
        if pem_der(&pem).as_deref() == Some(b.cert) {
            return Ok(());
        }
    }
    Err(Error::BodyMismatch)
}

const SPKI_P256: &[u8] = &[
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE,
    0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

fn spki_hash<C: Crypto>(c: &C, key: &[u8; 65]) -> [u8; 32] {
    let mut spki = Vec::with_capacity(91);
    spki.extend_from_slice(SPKI_P256);
    spki.extend_from_slice(key);
    c.sha256(&spki)
}

/// Proves Fulcio issued the certificate without checking Fulcio's P-384 signature: the leaf
/// carries a Signed Certificate Timestamp from Sigstore's CT log, and a CT log only accepts a
/// precertificate that chains to an accepted root (RFC 6962 sections 3.1-3.2). We rebuild the
/// precertificate the log signed (the TBS minus the SCT extension, with the issuer's key hash)
/// and verify the log's P-256 signature over it.
fn check_sct<C: Crypto>(c: &C, cert: &[u8], leaf: &der::Leaf, p: &Policy) -> Result<u64, Error> {
    let bad = Error::NotFromFulcio;
    let tbs = der::precert_tbs(cert, leaf).ok_or(bad)?;
    let log_id = spki_hash(c, p.ct_log_key);
    let l = &leaf.sct_list;
    if l.len() < 2 || ((l[0] as usize) << 8 | l[1] as usize) != l.len() - 2 {
        return Err(bad);
    }
    let mut k = 2;
    while k + 2 <= l.len() {
        let n = (l[k] as usize) << 8 | l[k + 1] as usize;
        let s = l.get(k + 2..k + 2 + n).ok_or(bad)?;
        k += 2 + n;
        // version(1) log_id(32) timestamp(8) ext_len(2) ext hash_alg(1) sig_alg(1) sig_len(2) sig
        if s.len() < 47 || s[0] != 0 || s[1..33] != log_id {
            continue;
        }
        let ext_len = (s[41] as usize) << 8 | s[42] as usize;
        let ext = s.get(43..43 + ext_len).ok_or(bad)?;
        let rest = &s[43 + ext_len..];
        if rest.len() < 4 || rest[0] != 4 || rest[1] != 3 {
            continue; // SHA-256 + ECDSA only
        }
        let sig_len = (rest[2] as usize) << 8 | rest[3] as usize;
        let sig = rest.get(4..4 + sig_len).ok_or(bad)?;
        let rs = der::ecdsa_rs_low_s(sig).ok_or(bad)?;
        let mut m = Vec::with_capacity(tbs.len() + 60);
        m.extend_from_slice(&[0, 0]); // v1, certificate_timestamp
        m.extend_from_slice(&s[33..41]); // timestamp
        m.extend_from_slice(&[0, 1]); // precert_entry
        m.extend_from_slice(p.fulcio_key_hash);
        m.extend_from_slice(&[(tbs.len() >> 16) as u8, (tbs.len() >> 8) as u8, tbs.len() as u8]);
        m.extend_from_slice(&tbs);
        m.extend_from_slice(&[(ext_len >> 8) as u8, ext_len as u8]);
        m.extend_from_slice(ext);
        if c.p256_verify(p.ct_log_key, &m, &rs) {
            let mut ts = 0u64;
            for b in &s[33..41] {
                ts = ts << 8 | *b as u64;
            }
            return Ok(ts);
        }
    }
    Err(bad)
}

/// Checkpoint note: "origin\nsize\nbase64(root)\n[extra lines]\n\n— name base64(keyhint||sig)\n".
fn check_checkpoint<C: Crypto>(c: &C, b: &Bundle, key: &[u8; 65]) -> Result<(), Error> {
    let cp = b.checkpoint;
    let bad = Error::BadCheckpoint;
    let split = cp.windows(2).position(|w| w == b"\n\n").ok_or(bad)?;
    let text = &cp[..split + 1];
    let mut lines = text[..text.len() - 1].split(|c| *c == b'\n');
    let origin = lines.next().ok_or(bad)?;
    let name = origin.split(|c| *c == b' ').next().ok_or(bad)?;
    let size = lines.next().ok_or(bad)?;
    let root = lines.next().ok_or(bad)?;
    let mut n: u64 = 0;
    if size.is_empty() || size.len() > 19 {
        return Err(bad);
    }
    for ch in size {
        if !ch.is_ascii_digit() {
            return Err(bad);
        }
        n = n * 10 + (ch - b'0') as u64;
    }
    if n != b.tree_size {
        return Err(bad);
    }
    if b64::decode(root).as_deref() != Some(&b.root[..]) {
        return Err(bad);
    }
    // The key hint is the first 4 bytes of sha256(SubjectPublicKeyInfo DER) of the signing key.
    let hint = spki_hash(c, key);
    const DASH: &[u8] = "\u{2014} ".as_bytes();
    for line in cp[split + 2..].split(|c| *c == b'\n') {
        let Some(rest) = line.strip_prefix(DASH) else { continue };
        let Some(sp) = rest.iter().rposition(|c| *c == b' ') else { continue };
        if &rest[..sp] != name {
            continue;
        }
        let Some(raw) = b64::decode(&rest[sp + 1..]) else { continue };
        if raw.len() < 5 || raw[..4] != hint[..4] {
            continue;
        }
        let Some(rs) = der::ecdsa_rs_low_s(&raw[4..]) else { continue };
        if c.p256_verify(key, text, &rs) {
            return Ok(());
        }
    }
    Err(bad)
}

/// Runs every check. On success returns what the certificate says about the build.
pub fn verify<C: Crypto>(c: &C, p: &Policy, wasm_hash: &[u8; 32], b: &Bundle) -> Result<Claims, Error> {
    // 1. Who built it: the Fulcio leaf certificate's GitHub Actions claims against the policy.
    let leaf = der::parse_leaf(b.cert).ok_or(Error::BadCert)?;
    // 1a. ... and it really is a Fulcio certificate (Certificate Transparency proof).
    let issued_at_ms = check_sct(c, b.cert, &leaf, p)?;
    if leaf.issuer != p.issuer {
        return Err(Error::WrongIssuer);
    }
    if leaf.repo_id != p.repo_id {
        return Err(Error::WrongRepo);
    }
    let branch_pin = p.ref_prefix.starts_with(b"refs/heads/");
    if (branch_pin && leaf.git_ref != p.ref_prefix) || !leaf.git_ref.starts_with(p.ref_prefix) {
        return Err(Error::WrongRef);
    }
    if !p.workflow_prefix.is_empty() && !leaf.workflow.starts_with(p.workflow_prefix) {
        return Err(Error::WrongWorkflow);
    }
    if !p.runner_env.is_empty() && leaf.runner != p.runner_env {
        return Err(Error::WrongRunner);
    }
    // 2. What was built: the in-toto statement names this exact wasm hash.
    if b.payload_type != IN_TOTO_TYPE {
        return Err(Error::BadStatement);
    }
    check_statement(b.payload, wasm_hash, p.subject_name)?;
    // 3. The certificate's key signed the statement (DSSE).
    let rs = der::ecdsa_rs_low_s(b.sig).ok_or(Error::BadSignature)?;
    if !c.p256_verify(&leaf.public_key, &pae(b.payload_type, b.payload), &rs) {
        return Err(Error::BadSignature);
    }
    // 4. The public log entry is about this statement, this signature and this certificate.
    check_body(c, b)?;
    // 5. That entry is in the log: inclusion proof up to the checkpoint root ...
    let lh = merkle::leaf_hash(c, b.body);
    let root = merkle::root_from_proof(c, b.leaf_index, b.tree_size, lh, b.proof).ok_or(Error::NotInLog)?;
    if &root != b.root {
        return Err(Error::NotInLog);
    }
    // 6. ... and the checkpoint is signed by the pinned Rekor key.
    check_checkpoint(c, b, p.rekor_key)?;
    let version = tag_version(&leaf.git_ref).or_else(|| if leaf.git_ref.starts_with(b"refs/heads/") { Some(build_time_version(issued_at_ms)) } else { None });
    Ok(Claims {
        repo_id: leaf.repo_id,
        repo_uri: leaf.repo_uri,
        git_ref: leaf.git_ref,
        workflow: leaf.workflow,
        commit: leaf.commit,
        runner: leaf.runner,
        version,
        leaf_index: b.leaf_index,
        tree_size: b.tree_size,
        issued_at_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions() {
        assert_eq!(tag_version(b"refs/tags/v1.2.3"), Some((1, 2, 3)));
        assert_eq!(tag_version(b"refs/tags/v10.0.12"), Some((10, 0, 12)));
        assert_eq!(tag_version(b"refs/tags/v1.2"), None);
        assert_eq!(tag_version(b"refs/tags/v1.2.3-rc1"), None);
        assert_eq!(tag_version(b"refs/tags/v01.2.3"), None);
        assert_eq!(tag_version(b"refs/heads/main"), None);
        assert_eq!(tag_version(b"refs/tags/v1.2.3.4"), None);
    }
    #[test]
    fn build_times() {
        // 2026-12-16T11:54:30Z
        assert_eq!(build_time_version(1_797_422_070_000), (0, 20261216, 115430));
        assert_eq!(build_time_version(0), (0, 19700101, 0));
        assert_eq!(build_time_version(951_782_400_000), (0, 20000229, 0));
        assert!(build_time_version(1_797_422_071_000) > build_time_version(1_797_422_070_000));
    }
    #[test]
    fn pae_format() {
        assert_eq!(pae(b"t", b"hello"), b"DSSEv1 1 t 5 hello".to_vec());
    }
}
