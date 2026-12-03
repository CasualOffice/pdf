// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! PDF security via AES-256 encryption (lopdf, PDF 2.0 / R6): permission
//! restriction, open-password protection, and unlocking.
//!
//! - [`restrict_pdf`]: an **empty user (open) password** — the file opens without
//!   a prompt — and an **owner password** that gates the permission flags (print /
//!   copy / modify / annotate). Compliant readers (Acrobat, Preview, Chrome)
//!   enforce the flags. The content is NOT confidential — this restricts
//!   *actions*, not *access*.
//! - [`protect_pdf`]: a non-empty **open password** — nobody can read the content
//!   without it — plus optional owner password / permissions.
//! - [`unlock_pdf`]: removes encryption (no password needed for restrictions-only
//!   files; the user or owner password for files with an open password).
//!
//! (Decision #4: lopdf is MIT; AES-256 is the in-policy strong cipher.)

use std::collections::BTreeMap;
use std::sync::Arc;

use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::encryption::{EncryptionState, EncryptionVersion, Permissions};
use lopdf::{Document, Object, Reader, StringFormat};

/// What the user is allowed to do with the restricted PDF. Anything left `false`
/// is denied (compliant readers grey out the action).
pub struct RestrictSpec {
    pub owner_password: String,
    pub allow_print: bool,
    pub allow_copy: bool,
    pub allow_modify: bool,
    pub allow_annotate: bool,
}

/// Load a PDF, decrypting it with the empty password when possible (lopdf does
/// that itself in the simple case). Real-world shapes lopdf 0.36 trips on are
/// normalised first so they're classified and decrypted like any other:
/// - an `/Encrypt` dictionary INLINE in the trailer (lopdf only follows a
///   reference) → moved into an indirect object;
/// - `/Length 40` on a V1 (RC4-40) dictionary, which lopdf rejects outright;
/// - `/Length 256` on a V5 (AES-256) dictionary — what qpdf and others write —
///   which lopdf rejects (it only accepts 40–128). For V ≥ 4 the key length is
///   fixed by the crypt filter, so `/Length` is informational and is dropped;
/// - `/Perms` (R ≥ 5): lopdf 0.36's Algorithm 13 decrypts a temporary copy of
///   the block (`decrypt_block_mut(&mut bytes.into())`), so it checks the RAW
///   bytes and rejects every correctly-encrypted `/Perms` whenever the user
///   password differs from the owner password. `/Perms` is only an integrity
///   check of `/P` (the password itself is verified against `/U`/`/O`, and the
///   file key comes from `/UE`/`/OE`), so we replace it with the plaintext block
///   that buggy check expects. The dictionary is dropped on decryption anyway.
///   `unlocks_the_locked_fixture` fails if a lopdf upgrade changes this.
/// - a trailer `/Encrypt` reference to an object that doesn't exist, while the
///   security dictionary sits under another number — what PDFium's save writes
///   for a document whose `/Encrypt` was inline (streams still encrypted). Left
///   alone that file looks unencrypted and every stream is garbage; we point the
///   trailer at the one standard security dictionary in the file instead.
///
/// The indirect-dictionary fixes run in a read filter, i.e. BEFORE lopdf's own
/// empty-password auto-decrypt (which otherwise fails the whole load).
fn load(bytes: &[u8]) -> Result<Document, String> {
    crate::guard::check_nesting(bytes)?;
    let mut doc = Reader {
        buffer: bytes,
        document: Document::new(),
    }
    .read(Some(normalize_filter))
    .map_err(|e| e.to_string())?;
    crate::guard::compact_ids(&mut doc);
    let mut fixed = false;
    match doc.trailer.get(b"Encrypt") {
        Ok(Object::Dictionary(dict)) => {
            let mut dict = dict.clone();
            normalize_encrypt_dict(&mut dict);
            let id = doc.add_object(Object::Dictionary(dict));
            doc.trailer.set("Encrypt", Object::Reference(id));
            fixed = true;
        }
        Ok(Object::Reference(id)) if doc.get_object(*id).is_err() => {
            let found: Vec<_> = doc
                .objects
                .iter()
                .filter(|(_, o)| o.as_dict().is_ok_and(is_security_dict))
                .map(|(id, _)| *id)
                .collect();
            if let [only] = found[..] {
                doc.trailer.set("Encrypt", Object::Reference(only));
                fixed = true;
            }
        }
        _ => {}
    }
    if fixed && doc.authenticate_password("").is_ok() {
        doc.decrypt("").map_err(|e| e.to_string())?;
    }
    Ok(doc)
}

fn is_security_dict(dict: &lopdf::Dictionary) -> bool {
    dict.get(b"Filter").and_then(Object::as_name).ok() == Some(b"Standard")
        && dict.has(b"O")
        && dict.has(b"U")
}

/// lopdf read filter: normalise any standard-security-handler dictionary.
/// (Top-level objects are taken from the `&mut` in place; the returned copy is
/// used only for objects inside object streams, which are never streams.)
fn normalize_filter(id: (u32, u16), obj: &mut Object) -> Option<((u32, u16), Object)> {
    if let Object::Dictionary(dict) = obj {
        if is_security_dict(dict) {
            normalize_encrypt_dict(dict);
        }
    }
    match obj {
        Object::Stream(_) => Some((id, Object::Null)),
        other => Some((id, other.clone())),
    }
}

fn normalize_encrypt_dict(dict: &mut lopdf::Dictionary) {
    let v = dict.get(b"V").and_then(Object::as_i64).unwrap_or(0);
    let r = dict.get(b"R").and_then(Object::as_i64).unwrap_or(0);
    let len = dict.get(b"Length").and_then(Object::as_i64).unwrap_or(0);
    if v >= 4 && len > 128 {
        dict.remove(b"Length");
    }
    // V1 (40-bit RC4) fixes the key length, yet qpdf / Acrobat write `/Length 40`
    // anyway — and lopdf rejects ANY /Length on V < 2 (InvalidKeyLength), so a
    // correct password was reported as wrong. Found by the compat corpus.
    if v == 1 {
        dict.remove(b"Length");
    }
    if r >= 5 {
        let p = dict.get(b"P").and_then(Object::as_i64).unwrap_or(-1);
        let meta = dict
            .get(b"EncryptMetadata")
            .and_then(Object::as_bool)
            .unwrap_or(true);
        dict.set(
            "Perms",
            Object::String(perms_block(p, meta).to_vec(), StringFormat::Hexadecimal),
        );
    }
}

/// The plaintext Algorithm-10 `/Perms` block for permission value `p`.
fn perms_block(p: i64, encrypt_metadata: bool) -> [u8; 16] {
    let mut b = [0u8; 16];
    // Bytes 0–7: P (with reserved bits set, upper 32 bits all 1s), low byte first —
    // computed exactly as lopdf's check computes it.
    let p64 = Permissions::from_bits_truncate(p as u64).p_value();
    b[..8].copy_from_slice(&p64.to_le_bytes());
    b[8] = if encrypt_metadata { b'T' } else { b'F' };
    b[9..12].copy_from_slice(b"adb");
    b
}

/// lopdf 0.36 writes `/Perms` UNencrypted (same temporary-copy bug as above).
/// Encrypt it with the file key, as ISO 32000-2 Algorithm 10 requires, so strict
/// readers (which validate `/Perms` against `/P`) accept the permissions.
fn fix_perms(doc: &mut Document, file_key: &[u8; 32]) -> Result<(), String> {
    use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
    let id = doc
        .trailer
        .get(b"Encrypt")
        .and_then(Object::as_reference)
        .map_err(|e| e.to_string())?;
    let dict = doc.get_dictionary_mut(id).map_err(|e| e.to_string())?;
    let plain = dict
        .get(b"Perms")
        .and_then(Object::as_str)
        .map_err(|e| e.to_string())?
        .to_vec();
    if plain.len() != 16 || &plain[9..12] != b"adb" {
        return Ok(()); // already encrypted (a fixed lopdf) — leave it alone
    }
    let cipher = aes::Aes256::new(GenericArray::from_slice(file_key));
    let mut block = GenericArray::clone_from_slice(&plain);
    cipher.encrypt_block(&mut block);
    dict.set(
        "Perms",
        Object::String(block.to_vec(), StringFormat::Hexadecimal),
    );
    Ok(())
}

/// Encrypt `bytes` with AES-256, an empty open password, and the given owner
/// password + permission flags. Returns the restricted PDF bytes.
pub fn restrict_pdf(bytes: &[u8], spec: &RestrictSpec) -> Result<Vec<u8>, String> {
    if spec.owner_password.is_empty() {
        return Err("an owner password is required".to_string());
    }
    protect_pdf(
        bytes,
        &ProtectSpec {
            user_password: String::new(),
            owner_password: spec.owner_password.clone(),
            allow_print: spec.allow_print,
            allow_copy: spec.allow_copy,
            allow_modify: spec.allow_modify,
            allow_annotate: spec.allow_annotate,
        },
    )
}

/// Full password protection: an OPEN (user) password — the file can't be opened
/// without it — plus an owner password gating the permission flags. An empty
/// `user_password` gives permissions-only restriction (see [`restrict_pdf`]); an
/// empty `owner_password` reuses the user password (whoever can open the file can
/// also change its permissions — the honest default when nothing is restricted).
pub struct ProtectSpec {
    pub user_password: String,
    pub owner_password: String,
    pub allow_print: bool,
    pub allow_copy: bool,
    pub allow_modify: bool,
    pub allow_annotate: bool,
}

/// Encrypt `bytes` with AES-256 (V5/R6) using `spec`'s passwords + permissions.
pub fn protect_pdf(bytes: &[u8], spec: &ProtectSpec) -> Result<Vec<u8>, String> {
    let owner = if spec.owner_password.is_empty() {
        spec.user_password.as_str()
    } else {
        spec.owner_password.as_str()
    };
    if owner.is_empty() {
        return Err("a password is required".to_string());
    }
    // load_mem transparently decrypts files whose open password is empty
    // (permissions-only), so this only rejects files that still need a password.
    let mut doc = load(bytes)?;
    if doc.is_encrypted() {
        return Err("the document is already encrypted".to_string());
    }
    // PDF encryption requires a file /ID (ISO 32000 §7.5.8.1). Most PDFs have one;
    // add a random one if absent so encryption is valid + detectable on reload.
    if !doc.trailer.has(b"ID") {
        let mut id = [0u8; 16];
        getrandom::fill(&mut id).map_err(|e| e.to_string())?;
        let id_str = Object::String(id.to_vec(), StringFormat::Hexadecimal);
        doc.trailer
            .set("ID", Object::Array(vec![id_str.clone(), id_str]));
    }

    // Permission flags are ALLOW bits: start from none, grant what's permitted.
    let mut perms = Permissions::empty();
    if spec.allow_print {
        perms |= Permissions::PRINTABLE | Permissions::PRINTABLE_IN_HIGH_QUALITY;
    }
    if spec.allow_copy {
        perms |= Permissions::COPYABLE | Permissions::COPYABLE_FOR_ACCESSIBILITY;
    }
    if spec.allow_modify {
        perms |= Permissions::MODIFIABLE | Permissions::ASSEMBLABLE;
    }
    if spec.allow_annotate {
        perms |= Permissions::ANNOTABLE | Permissions::FILLABLE;
    }

    // AES-256 (V5 / R6). Random 32-byte file key.
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| e.to_string())?;
    let mut crypt_filters: BTreeMap<Vec<u8>, Arc<dyn CryptFilter>> = BTreeMap::new();
    crypt_filters.insert(b"StdCF".to_vec(), Arc::new(Aes256CryptFilter));

    let version = EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters,
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: owner,
        user_password: &spec.user_password,
        permissions: perms,
    };
    let state = EncryptionState::try_from(version).map_err(|e| e.to_string())?;
    doc.encrypt(&state).map_err(|e| e.to_string())?;
    fix_perms(&mut doc, &key)?;

    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

/// How a PDF is secured. `Restricted` = encrypted with an EMPTY open password
/// (anyone can open it; permission flags apply). `PasswordRequired` = it has an
/// open password.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecurityStatus {
    None = 0,
    Restricted = 1,
    PasswordRequired = 2,
}

/// Classify `bytes` without a password.
pub fn security_status(bytes: &[u8]) -> Result<SecurityStatus, String> {
    let doc = load(bytes)?;
    Ok(if doc.is_encrypted() {
        SecurityStatus::PasswordRequired
    } else if doc.encryption_state.is_some() {
        // load_mem decrypted it with the empty password → it was encrypted.
        SecurityStatus::Restricted
    } else {
        SecurityStatus::None
    })
}

/// Error codes `unlock_pdf` returns so the UI can say something useful.
pub const ERR_PASSWORD_REQUIRED: &str = "PASSWORD_REQUIRED";
pub const ERR_WRONG_PASSWORD: &str = "WRONG_PASSWORD";
pub const ERR_NOT_ENCRYPTED: &str = "NOT_ENCRYPTED";

/// Remove all encryption from `bytes`. Permissions-only files need no password;
/// files with an open password need either the user or the owner password.
/// Returns an unencrypted PDF (content unchanged; only the security is removed).
pub fn unlock_pdf(bytes: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let mut doc = load(bytes)?;
    if doc.is_encrypted() {
        if password.is_empty() {
            return Err(ERR_PASSWORD_REQUIRED.to_string());
        }
        if doc.authenticate_password(password).is_err() {
            return Err(ERR_WRONG_PASSWORD.to_string());
        }
        // R ≤ 4 (RC4-40, RC4-128, AES-128): lopdf 0.36 derives the FILE key from
        // whatever password it is given as if it were the USER password, so the
        // owner password authenticates and then "decrypts" with a wrong key —
        // the output was still-encrypted garbage marked unencrypted (blank pages,
        // audit FUN-1) or an AES padding failure ("damaged", FUN-2). Recover the
        // user password from /O (ISO 32000 Algorithm 7) and decrypt with that.
        match user_password_from_owner(&doc, password) {
            Some(user) if doc.authenticate_raw_password(&user).is_ok() => {
                doc.decrypt_raw(&user).map_err(|e| e.to_string())?
            }
            _ => doc.decrypt(password).map_err(|e| e.to_string())?,
        }
    } else if doc.encryption_state.is_none() {
        return Err(ERR_NOT_ENCRYPTED.to_string());
    }
    // Fail closed: every page's content must decode now. Undecryptable bytes
    // written out as "unencrypted" are worse than an error.
    check_content_decodes(&doc)?;
    // Decrypted in memory (the /Encrypt dict is gone) → save plainly.
    doc.encryption_state = None;
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

/// Error when an unlocked document's content does not decode (wrong key).
pub const ERR_DECRYPT_FAILED: &str = "DECRYPT_FAILED";

/// Every compressed page content stream must inflate.
fn check_content_decodes(doc: &Document) -> Result<(), String> {
    for page in doc.get_pages().values() {
        for sid in doc.get_page_contents(*page) {
            if let Ok(stream) = doc.get_object(sid).and_then(Object::as_stream) {
                if stream.dict.has(b"Filter") && stream.decompressed_content().is_err() {
                    return Err(ERR_DECRYPT_FAILED.to_string());
                }
            }
        }
    }
    Ok(())
}

const PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s: [u8; 256] = core::array::from_fn(|i| i as u8);
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    data.iter()
        .map(|b| {
            i = i.wrapping_add(1);
            j = j.wrapping_add(s[i as usize]);
            s.swap(i as usize, j as usize);
            b ^ s[s[i as usize].wrapping_add(s[j as usize]) as usize]
        })
        .collect()
}

/// ISO 32000-1 Algorithm 7 (R2–R4): decrypt `/O` with the key derived from the
/// OWNER password → the padded 32-byte USER password. `None` for R ≥ 5 (those
/// derive the file key from /OE directly — lopdf handles them) or a missing /O.
fn user_password_from_owner(doc: &Document, owner: &str) -> Option<Vec<u8>> {
    use md5::{Digest, Md5};
    let dict = doc.get_encrypted().ok()?;
    let r = dict.get(b"R").and_then(Object::as_i64).ok()?;
    if !(2..=4).contains(&r) {
        return None;
    }
    let o = dict.get(b"O").and_then(Object::as_str).ok()?.to_vec();
    if o.len() < 32 {
        return None;
    }
    let n = if r >= 3 {
        (dict.get(b"Length").and_then(Object::as_i64).unwrap_or(40) / 8) as usize
    } else {
        5
    };
    if !(5..=16).contains(&n) {
        return None;
    }
    // PDFDocEncoding matches Latin-1 for the characters a password realistically
    // uses (lopdf's own table isn't public); anything else can't be typed into
    // an R ≤ 4 password anyway.
    let pw: Vec<u8> = owner
        .chars()
        .map(|c| if (c as u32) < 256 { c as u8 } else { b'?' })
        .collect();
    let len = pw.len().min(32);
    let mut h = Md5::new();
    h.update(&pw[..len]);
    h.update(&PAD[..32 - len]);
    let mut hash = h.finalize();
    if r >= 3 {
        for _ in 0..50 {
            hash = Md5::digest(hash);
        }
    }
    let key = &hash[..n];
    let mut data = o[..32].to_vec();
    if r == 2 {
        data = rc4(key, &data);
    } else {
        for i in (0..=19u8).rev() {
            let k: Vec<u8> = key.iter().map(|b| b ^ i).collect();
            data = rc4(&k, &data);
        }
    }
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;
    use lopdf::{Document, Object, Stream};

    /// A minimal valid one-page PDF.
    fn tiny_pdf() -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content_id = doc.add_object(Stream::new(dictionary! {}, b"BT ET".to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn restricts_and_stays_openable_without_a_password() {
        let pdf = tiny_pdf();
        let out = restrict_pdf(
            &pdf,
            &RestrictSpec {
                owner_password: "secret".into(),
                allow_print: true,
                allow_copy: false,
                allow_modify: false,
                allow_annotate: false,
            },
        )
        .expect("restrict");
        // The output is encrypted with AES-256 (AESV3 crypt filter, /V 5).
        assert!(
            out.windows(8).any(|w| w == b"/Encrypt"),
            "output is encrypted (/Encrypt present)"
        );
        assert!(
            out.windows(5).any(|w| w == b"AESV3"),
            "uses AES-256 (AESV3 crypt filter)"
        );
        // It opens with the EMPTY user password — no prompt needed. (load_mem
        // auto-decrypts, so re-loading + decrypting("") must succeed and the page
        // structure survives.)
        // (`load` = lopdf + our /Perms workaround: /Perms is now correctly
        // encrypted, which stock lopdf 0.36 can't validate — see `load`.)
        let d2 = load(&out).unwrap();
        assert!(!d2.is_encrypted(), "decrypted with the empty password");
        assert_eq!(d2.get_pages().len(), 1, "the one page survives restriction");
    }

    #[test]
    fn requires_an_owner_password() {
        let err = restrict_pdf(
            &tiny_pdf(),
            &RestrictSpec {
                owner_password: String::new(),
                allow_print: true,
                allow_copy: true,
                allow_modify: true,
                allow_annotate: true,
            },
        );
        assert!(err.is_err(), "empty owner password is rejected");
    }

    fn protect(user: &str, owner: &str) -> Vec<u8> {
        protect_pdf(
            &tiny_pdf(),
            &ProtectSpec {
                user_password: user.into(),
                owner_password: owner.into(),
                allow_print: true,
                allow_copy: true,
                allow_modify: true,
                allow_annotate: true,
            },
        )
        .expect("protect")
    }

    #[test]
    fn open_password_round_trip() {
        let out = protect("open-sesame", "");
        assert!(out.windows(5).any(|w| w == b"AESV3"), "AES-256");
        assert_eq!(
            security_status(&out).unwrap(),
            SecurityStatus::PasswordRequired
        );
        // Without the password the content can't be read.
        let locked = Document::load_mem(&out).unwrap();
        assert!(locked.is_encrypted(), "still encrypted without a password");
        assert_eq!(
            unlock_pdf(&out, "").unwrap_err(),
            ERR_PASSWORD_REQUIRED,
            "no password → asks for one"
        );
        assert_eq!(unlock_pdf(&out, "nope").unwrap_err(), ERR_WRONG_PASSWORD);
        let plain = unlock_pdf(&out, "open-sesame").expect("unlock");
        assert!(!plain.windows(8).any(|w| w == b"/Encrypt"), "decrypted");
        assert_eq!(security_status(&plain).unwrap(), SecurityStatus::None);
        let d = Document::load_mem(&plain).unwrap();
        assert_eq!(d.get_pages().len(), 1);
        assert!(
            plain.windows(5).any(|w| w == b"BT ET"),
            "content stream is plaintext again"
        );
    }

    #[test]
    fn owner_password_also_unlocks() {
        let out = protect("user-pw", "owner-pw");
        assert!(unlock_pdf(&out, "owner-pw").is_ok());
        assert!(unlock_pdf(&out, "user-pw").is_ok());
    }

    #[test]
    fn restrictions_unlock_without_a_password() {
        let out = restrict_pdf(
            &tiny_pdf(),
            &RestrictSpec {
                owner_password: "secret".into(),
                allow_print: false,
                allow_copy: false,
                allow_modify: false,
                allow_annotate: false,
            },
        )
        .unwrap();
        assert_eq!(security_status(&out).unwrap(), SecurityStatus::Restricted);
        let plain = unlock_pdf(&out, "").expect("no password needed");
        assert_eq!(security_status(&plain).unwrap(), SecurityStatus::None);
        assert_eq!(
            unlock_pdf(&plain, "").unwrap_err(),
            ERR_NOT_ENCRYPTED,
            "plain file → nothing to unlock"
        );
    }

    #[test]
    fn protect_rejects_an_already_locked_file() {
        let out = protect("a", "");
        let again = protect_pdf(
            &out,
            &ProtectSpec {
                user_password: "b".into(),
                owner_password: String::new(),
                allow_print: true,
                allow_copy: true,
                allow_modify: true,
                allow_annotate: true,
            },
        );
        assert!(again.is_err());
    }

    /// /Perms must be ENCRYPTED with the file key (ISO 32000-2 Algorithm 10) so
    /// strict readers accept the permission flags — lopdf 0.36 alone leaves it
    /// plaintext (see `fix_perms`).
    #[test]
    fn perms_entry_is_encrypted_and_matches_p() {
        use aes::cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit};
        let out = protect_pdf(
            &tiny_pdf(),
            &ProtectSpec {
                user_password: "user".into(),
                owner_password: "owner".into(),
                allow_print: true,
                allow_copy: false,
                allow_modify: false,
                allow_annotate: false,
            },
        )
        .unwrap();
        let doc = Document::load_mem(&out).unwrap(); // stays encrypted (needs a password)
        let dict = doc.get_encrypted().unwrap();
        let perms = dict.get(b"Perms").unwrap().as_str().unwrap().to_vec();
        assert_ne!(&perms[9..12], b"adb", "stored /Perms is not plaintext");
        // Owner path derives the file key without touching /Perms.
        let state = EncryptionState::decode(&doc, "owner").unwrap();
        let cipher = aes::Aes256::new(GenericArray::from_slice(state.file_encryption_key()));
        let mut block = GenericArray::clone_from_slice(&perms);
        cipher.decrypt_block(&mut block);
        assert_eq!(&block[9..12], b"adb", "decrypts to a valid Perms block");
        let p = dict.get(b"P").unwrap().as_i64().unwrap() as i32;
        assert_eq!(&block[..4], &p.to_le_bytes(), "Perms matches /P");
    }

    /// Independent reader check: MuPDF (PyMuPDF) must demand the password, accept
    /// it, and see the page. Skipped when python3/PyMuPDF isn't installed.
    #[test]
    fn pymupdf_requires_the_open_password() {
        let out = protect("open-sesame", "");
        let path = std::env::temp_dir().join(format!("cpdf-protect-{}.pdf", std::process::id()));
        std::fs::write(&path, &out).unwrap();
        let script = "import fitz,sys\nd=fitz.open(sys.argv[1])\nprint('NEEDS', bool(d.needs_pass))\nprint('WRONG', d.authenticate('nope'))\nprint('AUTH', d.authenticate('open-sesame'))\nprint('PAGES', d.page_count)";
        let res = std::process::Command::new("python3")
            .args(["-c", script])
            .arg(&path)
            .output();
        let _ = std::fs::remove_file(&path);
        let Ok(res) = res else { return };
        let text = String::from_utf8_lossy(&res.stdout);
        if !res.status.success() {
            eprintln!("skipping: PyMuPDF unavailable");
            return;
        }
        assert!(text.contains("NEEDS True"), "{text}");
        assert!(text.contains("WRONG 0"), "{text}");
        assert!(!text.contains("AUTH 0"), "{text}");
        assert!(text.contains("PAGES 1"), "{text}");
    }

    /// What PDFium's save (EmbedPDF export) wrote for locked.pdf after it was opened
    /// with its password: trailer `/Encrypt 13 0 R` → missing object, the security
    /// dict saved as object 11, streams still encrypted. Must still decrypt.
    #[test]
    fn repairs_a_dangling_encrypt_reference() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/locked-pdfium-export.pdf"
        );
        let bytes = std::fs::read(path).expect("fixture");
        assert_eq!(
            security_status(&bytes).unwrap(),
            SecurityStatus::PasswordRequired
        );
        let plain = unlock_pdf(&bytes, "secret").expect("unlock");
        let mut d = Document::load_mem(&plain).unwrap();
        assert!(!d.is_encrypted());
        assert_eq!(d.get_pages().len(), 3);
        // Content streams decode (they were garbage while still encrypted).
        d.decompress();
        let first = *d.get_pages().values().next().unwrap();
        assert!(d.get_page_content(first).is_ok_and(|c| !c.is_empty()));
    }

    /// The repo fixture (pdf-lib + AES-256, user password "secret").
    #[test]
    fn unlocks_the_locked_fixture() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/locked.pdf"
        );
        let bytes = std::fs::read(path).expect("fixture");
        assert_eq!(
            security_status(&bytes).unwrap(),
            SecurityStatus::PasswordRequired
        );
        let plain = unlock_pdf(&bytes, "secret").expect("unlock fixture");
        let d = Document::load_mem(&plain).unwrap();
        assert!(!d.is_encrypted());
        assert_eq!(d.get_pages().len(), 3);
    }

    /// Content streams of every page, decompressed (must decode).
    fn page_contents(pdf: &[u8]) -> Vec<Vec<u8>> {
        let d = Document::load_mem(pdf).unwrap();
        assert!(!d.is_encrypted());
        d.get_pages()
            .values()
            .map(|p| {
                d.get_page_contents(*p)
                    .into_iter()
                    .flat_map(|sid| {
                        let s = d.get_object(sid).unwrap().as_stream().unwrap();
                        s.decompressed_content()
                            .expect("content decodes after unlock")
                    })
                    .collect()
            })
            .collect()
    }

    /// Audit FUN-1 / FUN-2: the OWNER password on R2 (RC4-40), R3 (RC4-128) and
    /// R4 (AES-128) files (pikepdf, user "user123" / owner "owner456") must give
    /// the same plaintext as the user password — it used to write still-encrypted
    /// streams marked unencrypted (RC4: blank pages) or fail as "damaged" (AES).
    #[test]
    fn owner_password_unlocks_rc4_and_aes128() {
        for name in [
            "enc-rc4-40.pdf",
            "enc-rc4-128.pdf",
            "enc-aes128.pdf",
            "enc-aes256.pdf",
        ] {
            let path = format!(
                "{}/../../tools/render-parity/fixtures/{name}",
                env!("CARGO_MANIFEST_DIR")
            );
            let bytes = std::fs::read(path).expect("fixture");
            let via_user = unlock_pdf(&bytes, "user123").expect("user password");
            let via_owner =
                unlock_pdf(&bytes, "owner456").unwrap_or_else(|e| panic!("{name}: owner: {e}"));
            let (u, o) = (page_contents(&via_user), page_contents(&via_owner));
            assert!(!u.is_empty() && !u[0].is_empty(), "{name}: has content");
            assert!(
                u[0].windows(2).any(|w| w == b"BT"),
                "{name}: plaintext operators"
            );
            assert_eq!(u, o, "{name}: owner unlock == user unlock");
            assert_eq!(
                unlock_pdf(&bytes, "wrong").unwrap_err(),
                ERR_WRONG_PASSWORD,
                "{name}"
            );
        }
    }

    /// The owner-only restricted file (no open password) unlocks with no password.
    #[test]
    fn owner_only_file_unlocks_without_password() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/enc-owner-only.pdf"
        );
        let bytes = std::fs::read(path).expect("fixture");
        assert_eq!(security_status(&bytes).unwrap(), SecurityStatus::Restricted);
        let plain = unlock_pdf(&bytes, "").expect("unlock");
        assert!(!page_contents(&plain)[0].is_empty());
    }

    /// RC4-40 (V1/R2) written by qpdf with `/Length 40` (compat corpus,
    /// user password "user", owner "owner"): lopdf rejected the /Length.
    #[test]
    fn unlocks_rc4_40_with_length_entry() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/render-parity/fixtures/rc4-40.pdf"
        );
        let bytes = std::fs::read(path).expect("fixture");
        assert_eq!(unlock_pdf(&bytes, "nope").unwrap_err(), ERR_WRONG_PASSWORD);
        let plain = unlock_pdf(&bytes, "user").expect("unlock with user password");
        let d = Document::load_mem(&plain).unwrap();
        assert!(!d.is_encrypted());
        assert_eq!(d.get_pages().len(), 2);
    }
}
