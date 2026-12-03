// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Input hardening in front of lopdf.
//!
//! lopdf's object and content-stream parsers are recursive: a file with a few
//! thousand nested `[` (or `<<`) overflowed the stack — a hard abort natively and
//! a trap that poisons the wasm instance in the browser (found by
//! `tests/fuzz_smoke.rs`). Real PDFs nest a handful of levels, so anything past
//! [`MAX_NESTING`] is rejected as malformed BEFORE it reaches the parser.

use lopdf::{content::Content, Document, ObjectId};

/// Far above anything a real producer writes (typically < 10).
pub const MAX_NESTING: usize = 64;

/// Scan PDF syntax (file bytes or a decoded content stream) and fail when array /
/// dictionary nesting exceeds [`MAX_NESTING`]. Skips literal + hex strings,
/// comments, and stream bodies (binary data, scanned separately once decoded).
pub fn check_nesting(b: &[u8]) -> Result<(), String> {
    let mut depth = 0usize;
    let mut i = 0usize;
    let n = b.len();
    while i < n {
        match b[i] {
            b'%' => {
                while i < n && b[i] != b'\n' && b[i] != b'\r' {
                    i += 1;
                }
            }
            b'(' => {
                let mut lvl = 1usize;
                i += 1;
                while i < n && lvl > 0 {
                    match b[i] {
                        b'\\' => i += 1,
                        b'(' => lvl += 1,
                        b')' => lvl -= 1,
                        _ => {}
                    }
                    i += 1;
                }
                continue;
            }
            b'<' if i + 1 < n && b[i + 1] == b'<' => {
                depth += 1;
                i += 1;
            }
            b'<' => {
                while i < n && b[i] != b'>' {
                    i += 1;
                }
            }
            b'>' if i + 1 < n && b[i + 1] == b'>' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'[' => depth += 1,
            b']' => depth = depth.saturating_sub(1),
            b's' if b[i..].starts_with(b"stream")
                && (i == 0 || !b[i - 1].is_ascii_alphabetic()) =>
            {
                // Binary stream body: jump to its `endstream`.
                match find(&b[i + 6..], b"endstream") {
                    Some(p) => i += 6 + p + 9,
                    None => return Ok(()),
                }
                continue;
            }
            b'B' if b[i..].starts_with(b"BI") && (i + 2 >= n || b[i + 2].is_ascii_whitespace()) => {
                // Inline image: binary data between ID and EI.
                match find(&b[i..], b"EI") {
                    Some(p) => i += p + 2,
                    None => return Ok(()),
                }
                continue;
            }
            _ => {}
        }
        if depth > MAX_NESTING {
            return Err(format!(
                "malformed PDF: objects nested more than {MAX_NESTING} levels deep"
            ));
        }
        i += 1;
    }
    Ok(())
}

fn find(h: &[u8], needle: &[u8]) -> Option<usize> {
    h.windows(needle.len()).position(|w| w == needle)
}

/// `Document::load_mem` behind the nesting guard (+ [`compact_ids`]).
pub fn load_mem(bytes: &[u8]) -> Result<Document, String> {
    check_nesting(bytes)?;
    let mut doc = Document::load_mem(bytes).map_err(|e| e.to_string())?;
    compact_ids(&mut doc);
    Ok(doc)
}

/// A hostile xref (`xref\n2147483648 8`) gives a handful of objects ids near
/// 2^31; lopdf then writes an xref table spanning every id up to `max_id` on
/// save — tens of seconds and gigabytes for a 2 KB file (found by the fuzz
/// smoke). Renumber densely whenever the id space is absurdly sparse.
pub fn compact_ids(doc: &mut Document) {
    let n = doc.objects.len() as u32;
    if doc.max_id > n.saturating_mul(4).saturating_add(4096) {
        doc.renumber_objects();
    }
}

/// `get_and_decode_page_content` with the DECODED stream checked first (a
/// compressed content stream can hide the same deep nesting).
pub fn page_content(doc: &Document, page_id: ObjectId) -> Result<Content, String> {
    let raw = doc.get_page_content(page_id).map_err(|e| e.to_string())?;
    check_nesting(&raw)?;
    Content::decode(&raw).map_err(|e| e.to_string())
}

/// `Content::decode` behind the guard.
pub fn decode_content(raw: &[u8]) -> Result<Content, String> {
    check_nesting(raw)?;
    Content::decode(raw).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_deep_nesting_but_accepts_real_files() {
        let mut deep = b"%PDF-1.4\n1 0 obj\n".to_vec();
        deep.extend(std::iter::repeat_n(b'[', 5000));
        assert!(check_nesting(&deep).is_err());
        let ok = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/sample.pdf"
        ))
        .unwrap();
        assert!(check_nesting(&ok).is_ok());
        // Brackets inside strings / streams don't count.
        let s = format!(
            "({}) stream\n{}\nendstream",
            "[".repeat(500),
            "<<".repeat(500)
        );
        assert!(check_nesting(s.as_bytes()).is_ok());
    }

    #[test]
    fn sparse_object_ids_are_compacted() {
        let src = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/sample.pdf"
        ))
        .unwrap();
        let at = src.windows(7).position(|w| w == b"xref\n0 ").unwrap();
        let mut b = src[..at + 5].to_vec();
        b.extend_from_slice(b"2147483648");
        b.extend_from_slice(&src[at + 6..]);
        let t = std::time::Instant::now();
        if let Ok(doc) = load_mem(&b) {
            assert!(doc.max_id < 10_000);
        }
        assert!(t.elapsed().as_secs() < 2);
    }
}
