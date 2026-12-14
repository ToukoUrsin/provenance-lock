//! RFC 9162 section 2.1.3.2: recompute a Merkle tree root from an inclusion proof.
use crate::Crypto;

pub fn leaf_hash<C: Crypto>(c: &C, leaf: &[u8]) -> [u8; 32] {
    let mut buf = alloc::vec::Vec::with_capacity(leaf.len() + 1);
    buf.push(0u8);
    buf.extend_from_slice(leaf);
    c.sha256(&buf)
}

fn node<C: Crypto>(c: &C, l: &[u8; 32], r: &[u8; 32]) -> [u8; 32] {
    let mut buf = [0u8; 65];
    buf[0] = 1;
    buf[1..33].copy_from_slice(l);
    buf[33..].copy_from_slice(r);
    c.sha256(&buf)
}

pub fn root_from_proof<C: Crypto>(c: &C, index: u64, size: u64, leaf: [u8; 32], proof: &[[u8; 32]]) -> Option<[u8; 32]> {
    if index >= size {
        return None;
    }
    let (mut f, mut s) = (index, size - 1);
    let mut r = leaf;
    for p in proof {
        if s == 0 {
            return None;
        }
        if f & 1 == 1 || f == s {
            r = node(c, p, &r);
            if f & 1 == 0 {
                loop {
                    f >>= 1;
                    s >>= 1;
                    if f & 1 == 1 || f == 0 {
                        break;
                    }
                }
            }
        } else {
            r = node(c, &r, p);
        }
        f >>= 1;
        s >>= 1;
    }
    if s == 0 {
        Some(r)
    } else {
        None
    }
}
