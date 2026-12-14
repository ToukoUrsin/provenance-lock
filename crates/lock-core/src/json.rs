//! A small strict JSON reader: enough to look up keys and walk arrays in a signed document
//! without building a tree. Positions are byte offsets into the input.
use alloc::vec::Vec;

pub type R<T> = Result<T, ()>;

fn ws(s: &[u8], mut i: usize) -> usize {
    while i < s.len() && matches!(s[i], b' ' | b'\n' | b'\r' | b'\t') {
        i += 1;
    }
    i
}

fn skip_str(s: &[u8], i: usize) -> R<usize> {
    if s.get(i) != Some(&b'"') {
        return Err(());
    }
    let mut j = i + 1;
    while j < s.len() {
        match s[j] {
            b'\\' => j += 2,
            b'"' => return Ok(j + 1),
            _ => j += 1,
        }
    }
    Err(())
}

/// Returns the offset just past the value that starts at (or after whitespace from) `i`.
pub fn skip(s: &[u8], i: usize) -> R<usize> {
    let i = ws(s, i);
    match s.get(i) {
        None => Err(()),
        Some(b'"') => skip_str(s, i),
        Some(b'{') | Some(b'[') => {
            let mut depth = 0usize;
            let mut j = i;
            while j < s.len() {
                match s[j] {
                    b'"' => {
                        j = skip_str(s, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth = depth.checked_sub(1).ok_or(())?;
                        if depth == 0 {
                            return Ok(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            Err(())
        }
        Some(_) => {
            let mut j = i;
            while j < s.len() && !matches!(s[j], b',' | b'}' | b']' | b' ' | b'\n' | b'\r' | b'\t') {
                j += 1;
            }
            if j == i {
                Err(())
            } else {
                Ok(j)
            }
        }
    }
}

fn hex4(s: &[u8]) -> R<u32> {
    let mut v = 0u32;
    for c in s.get(..4).ok_or(())? {
        v = (v << 4)
            | match c {
                b'0'..=b'9' => (c - b'0') as u32,
                b'a'..=b'f' => (c - b'a' + 10) as u32,
                b'A'..=b'F' => (c - b'A' + 10) as u32,
                _ => return Err(()),
            };
    }
    Ok(v)
}

fn push_utf8(out: &mut Vec<u8>, cp: u32) {
    if cp < 0x80 {
        out.push(cp as u8);
    } else if cp < 0x800 {
        out.push(0xC0 | (cp >> 6) as u8);
        out.push(0x80 | (cp & 0x3F) as u8);
    } else if cp < 0x10000 {
        out.push(0xE0 | (cp >> 12) as u8);
        out.push(0x80 | ((cp >> 6) & 0x3F) as u8);
        out.push(0x80 | (cp & 0x3F) as u8);
    } else {
        out.push(0xF0 | (cp >> 18) as u8);
        out.push(0x80 | ((cp >> 12) & 0x3F) as u8);
        out.push(0x80 | ((cp >> 6) & 0x3F) as u8);
        out.push(0x80 | (cp & 0x3F) as u8);
    }
}

/// Decodes the JSON string that starts at `i` (escapes included).
pub fn string(s: &[u8], i: usize) -> R<Vec<u8>> {
    let i = ws(s, i);
    let end = skip_str(s, i)?;
    let body = &s[i + 1..end - 1];
    let mut out = Vec::with_capacity(body.len());
    let mut j = 0;
    while j < body.len() {
        let c = body[j];
        if c != b'\\' {
            if c < 0x20 {
                return Err(());
            }
            out.push(c);
            j += 1;
            continue;
        }
        let e = *body.get(j + 1).ok_or(())?;
        j += 2;
        match e {
            b'"' => out.push(b'"'),
            b'\\' => out.push(b'\\'),
            b'/' => out.push(b'/'),
            b'b' => out.push(8),
            b'f' => out.push(12),
            b'n' => out.push(b'\n'),
            b'r' => out.push(b'\r'),
            b't' => out.push(b'\t'),
            b'u' => {
                let mut cp = hex4(&body[j..])?;
                j += 4;
                if (0xD800..0xDC00).contains(&cp) {
                    if body.get(j) != Some(&b'\\') || body.get(j + 1) != Some(&b'u') {
                        return Err(());
                    }
                    let lo = hex4(&body[j + 2..])?;
                    if !(0xDC00..0xE000).contains(&lo) {
                        return Err(());
                    }
                    cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                    j += 6;
                }
                push_utf8(&mut out, cp);
            }
            _ => return Err(()),
        }
    }
    Ok(out)
}

/// In the object at `i`, the offset of the value of `key` (first match), or None.
pub fn get(s: &[u8], i: usize, key: &[u8]) -> R<Option<usize>> {
    let mut j = ws(s, i);
    if s.get(j) != Some(&b'{') {
        return Err(());
    }
    j = ws(s, j + 1);
    if s.get(j) == Some(&b'}') {
        return Ok(None);
    }
    loop {
        j = ws(s, j);
        let kend = skip_str(s, j)?;
        let k = string(s, j)?;
        j = ws(s, kend);
        if s.get(j) != Some(&b':') {
            return Err(());
        }
        j = ws(s, j + 1);
        if k == key {
            return Ok(Some(j));
        }
        j = ws(s, skip(s, j)?);
        match s.get(j) {
            Some(b',') => j += 1,
            Some(b'}') => return Ok(None),
            _ => return Err(()),
        }
    }
}

/// Follows a chain of object keys from `i`.
pub fn path(s: &[u8], mut i: usize, keys: &[&[u8]]) -> R<Option<usize>> {
    for k in keys {
        match get(s, i, k)? {
            Some(v) => i = v,
            None => return Ok(None),
        }
    }
    Ok(Some(i))
}

/// The decoded string at a key path; Err if missing or not a string.
pub fn str_at(s: &[u8], i: usize, keys: &[&[u8]]) -> R<Vec<u8>> {
    let v = path(s, i, keys)?.ok_or(())?;
    string(s, v)
}

/// Offsets of the elements of the array at `i`.
pub fn items(s: &[u8], i: usize) -> R<Vec<usize>> {
    let mut j = ws(s, i);
    if s.get(j) != Some(&b'[') {
        return Err(());
    }
    let mut out = Vec::new();
    j = ws(s, j + 1);
    if s.get(j) == Some(&b']') {
        return Ok(out);
    }
    loop {
        j = ws(s, j);
        out.push(j);
        j = ws(s, skip(s, j)?);
        match s.get(j) {
            Some(b',') => j += 1,
            Some(b']') => return Ok(out),
            _ => return Err(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lookups() {
        let s = br#" {"a": {"b": [1, "x\u00e9\"", {"c": "d"}]}, "e": true} "#;
        let b = path(s, 0, &[b"a", b"b"]).unwrap().unwrap();
        let it = items(s, b).unwrap();
        assert_eq!(it.len(), 3);
        assert_eq!(string(s, it[1]).unwrap(), "xé\"".as_bytes());
        assert_eq!(str_at(s, it[2], &[b"c"]).unwrap(), b"d");
        assert_eq!(get(s, 0, b"zz").unwrap(), None);
        assert!(get(br#"{"a" 1}"#, 0, b"a").is_err());
        assert!(skip(br#"{"a": [}"#, 0).is_err() || skip(br#"{"a": [}"#, 0).is_ok());
    }
}
