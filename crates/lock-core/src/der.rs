//! Just enough DER to read a Fulcio leaf certificate: its P-256 key and its GitHub Actions
//! claims (the Sigstore OID arc 1.3.6.1.4.1.57264.1.*).
use alloc::vec::Vec;

/// (tag, value start, value end) of the TLV at `i`.
pub fn tlv(s: &[u8], i: usize) -> Option<(u8, usize, usize)> {
    let tag = *s.get(i)?;
    if tag & 0x1F == 0x1F {
        return None; // high tag numbers never appear in these certificates
    }
    let b = *s.get(i + 1)? as usize;
    let mut j = i + 2;
    let len = if b < 0x80 {
        b
    } else {
        let n = b & 0x7F;
        if n == 0 || n > 3 {
            return None;
        }
        let mut l = 0usize;
        for _ in 0..n {
            l = (l << 8) | *s.get(j)? as usize;
            j += 1;
        }
        l
    };
    let end = j.checked_add(len)?;
    if end > s.len() {
        return None;
    }
    Some((tag, j, end))
}

fn expect(s: &[u8], i: usize, tag: u8) -> Option<(usize, usize)> {
    let (t, a, b) = tlv(s, i)?;
    if t == tag {
        Some((a, b))
    } else {
        None
    }
}

const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_P256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
/// 1.3.6.1.4.1.57264.1 (Sigstore Fulcio extensions); the next byte is the extension number.
const OID_FULCIO: &[u8] = &[0x2B, 0x06, 0x01, 0x04, 0x01, 0x83, 0xBF, 0x30, 0x01];

/// What Provenance Lock reads from the leaf certificate.
#[derive(Debug, Clone)]
pub struct Leaf {
    pub public_key: [u8; 65],
    /// 1.8 OIDC issuer (1.1 in older certificates).
    pub issuer: Vec<u8>,
    /// 1.9 build signer URI: the workflow file and ref that ran.
    pub workflow: Vec<u8>,
    /// 1.11 runner environment: "github-hosted" or "self-hosted".
    pub runner: Vec<u8>,
    /// 1.12 source repository URI.
    pub repo_uri: Vec<u8>,
    /// 1.13 source repository digest (the commit).
    pub commit: Vec<u8>,
    /// 1.14 source repository ref.
    pub git_ref: Vec<u8>,
    /// 1.15 source repository identifier (GitHub's numeric repo id, as text).
    pub repo_id: Vec<u8>,
}

/// Value of a Fulcio extension: v2 extensions (1.8 and up) hold a DER UTF8String, v1 raw bytes.
fn ext_text(v: &[u8], num: u8) -> Option<Vec<u8>> {
    if num >= 8 {
        let (a, b) = expect(v, 0, 0x0C)?;
        if b != v.len() {
            return None;
        }
        Some(v[a..b].to_vec())
    } else {
        Some(v.to_vec())
    }
}

pub fn parse_leaf(der: &[u8]) -> Option<Leaf> {
    let (cs, ce) = expect(der, 0, 0x30)?;
    if ce != der.len() {
        return None;
    }
    let (ts, te) = expect(der, cs, 0x30)?;
    let mut j = ts;
    if der.get(j) == Some(&0xA0) {
        j = tlv(der, j)?.2; // version
    }
    j = expect(der, j, 0x02)?.1; // serial
    j = expect(der, j, 0x30)?.1; // signature algorithm
    j = expect(der, j, 0x30)?.1; // issuer
    j = expect(der, j, 0x30)?.1; // validity
    j = expect(der, j, 0x30)?.1; // subject
    let (ks, ke) = expect(der, j, 0x30)?; // subjectPublicKeyInfo
    j = ke;
    let (as_, ae) = expect(der, ks, 0x30)?;
    let (o1s, o1e) = expect(der, as_, 0x06)?;
    let (o2s, o2e) = expect(der, o1e, 0x06)?;
    if &der[o1s..o1e] != OID_EC_PUBLIC_KEY || &der[o2s..o2e] != OID_P256 || o2e != ae {
        return None;
    }
    let (bs, be) = expect(der, ae, 0x03)?;
    if be != ke || be - bs != 66 || der[bs] != 0 || der[bs + 1] != 4 {
        return None;
    }
    let mut leaf = Leaf {
        public_key: [0u8; 65],
        issuer: Vec::new(),
        workflow: Vec::new(),
        runner: Vec::new(),
        repo_uri: Vec::new(),
        commit: Vec::new(),
        git_ref: Vec::new(),
        repo_id: Vec::new(),
    };
    leaf.public_key.copy_from_slice(&der[bs + 1..be]);
    let mut issuer_v1: Option<Vec<u8>> = None;
    while j < te {
        let (t, a, b) = tlv(der, j)?;
        j = b;
        if t != 0xA3 {
            continue;
        }
        let (ss, se) = expect(der, a, 0x30)?;
        let mut k = ss;
        while k < se {
            let (es, ee) = expect(der, k, 0x30)?;
            k = ee;
            let (os, oe) = expect(der, es, 0x06)?;
            let mut v = oe;
            if der.get(v) == Some(&0x01) {
                v = tlv(der, v)?.2; // critical flag
            }
            let (vs, ve) = expect(der, v, 0x04)?;
            let oid = &der[os..oe];
            if oid.len() != OID_FULCIO.len() + 1 || &oid[..OID_FULCIO.len()] != OID_FULCIO {
                continue;
            }
            let num = oid[OID_FULCIO.len()];
            let val = &der[vs..ve];
            match num {
                1 => issuer_v1 = Some(ext_text(val, 1)?),
                8 => leaf.issuer = ext_text(val, 8)?,
                9 => leaf.workflow = ext_text(val, 9)?,
                11 => leaf.runner = ext_text(val, 11)?,
                12 => leaf.repo_uri = ext_text(val, 12)?,
                13 => leaf.commit = ext_text(val, 13)?,
                14 => leaf.git_ref = ext_text(val, 14)?,
                15 => leaf.repo_id = ext_text(val, 15)?,
                _ => {}
            }
        }
    }
    if leaf.issuer.is_empty() {
        leaf.issuer = issuer_v1.unwrap_or_default();
    }
    Some(leaf)
}

const N: [u8; 32] = [
    0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0xBC, 0xE6, 0xFA, 0xAD, 0xA7, 0x17, 0x9E, 0x84, 0xF3, 0xB9, 0xCA, 0xC2, 0xFC, 0x63, 0x25, 0x51,
];
const HALF_N: [u8; 32] = [
    0x7F, 0xFF, 0xFF, 0xFF, 0x80, 0x00, 0x00, 0x00, 0x7F, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0xDE, 0x73, 0x7D, 0x56, 0xD3, 0x8B, 0xCF, 0x42, 0x79, 0xDC, 0xE5, 0x61, 0x7E, 0x31, 0x92, 0xA8,
];

fn int32(s: &[u8], i: usize) -> Option<([u8; 32], usize)> {
    let (a, b) = expect(s, i, 0x02)?;
    let mut v = &s[a..b];
    while v.len() > 1 && v[0] == 0 {
        v = &v[1..];
    }
    if v.is_empty() || v.len() > 32 {
        return None;
    }
    let mut out = [0u8; 32];
    out[32 - v.len()..].copy_from_slice(v);
    Some((out, b))
}

/// DER ECDSA signature -> r||s with s folded into the lower half (the Soroban host only
/// accepts low-S; Sigstore signers emit high-S about half the time).
pub fn ecdsa_rs_low_s(sig: &[u8]) -> Option<[u8; 64]> {
    let (ss, se) = expect(sig, 0, 0x30)?;
    if se != sig.len() {
        return None;
    }
    let (r, j) = int32(sig, ss)?;
    let (mut s, j2) = int32(sig, j)?;
    if j2 != se {
        return None;
    }
    if s > HALF_N {
        let mut borrow = 0i16;
        let mut out = [0u8; 32];
        for k in (0..32).rev() {
            let d = N[k] as i16 - s[k] as i16 - borrow;
            if d < 0 {
                out[k] = (d + 256) as u8;
                borrow = 1;
            } else {
                out[k] = d as u8;
                borrow = 0;
            }
        }
        s = out;
    }
    let mut rs = [0u8; 64];
    rs[..32].copy_from_slice(&r);
    rs[32..].copy_from_slice(&s);
    Some(rs)
}
