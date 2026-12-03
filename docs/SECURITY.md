# Security testing and hardening

The threat model is a **hostile PDF**, or a hostile link to one. The file is
untrusted input to three parsers (PDFium-WASM, pdf-lib, and the Rust core on
lopdf). It is also untrusted *content* that gets rendered into the editor's DOM.

## 1. Malformed input (fuzzing)

| Harness | Engines | Per PR (job `security`) | Nightly |
|---|---|---|---|
| `crates/casual-pdf-core/tests/fuzz_smoke.rs` | Native Rust core (the same code the browser runs as wasm): redaction, security status, unlock, text runs | 60 mutations × 8 fixtures, fixed seed | 3000 × 8 |
| `tools/render-parity/compat/fuzz.ts` | Shipped JS/WASM engines: PDFium open + text + render, pdf-lib load, core wasm status / unlock / redact | 20 × every fixture, seed 1, plus a 256 MB FlateDecode bomb | 300 × fixtures and 60 × the compat corpus, rotating seed |

The mutations are bit flips, truncation, object-number and integer overflows
(`2147483648`, `4294967296`), huge `/Length`, recursive `/Pages` / `/Kids` /
`/Parent` references, 1k–30k deep nested arrays and dictionaries, self-splices,
garbage, and a decompression bomb. Every case runs in a worker with a 5 s budget
and a 1 GB heap cap. A thrown error is the correct outcome. A hang, a worker
crash, or a wasm trap is a failure. Failing inputs are saved to
`tools/render-parity/compat/fuzz-failures/`, and CI uploads them.

To replay one native case:

```sh
CASUAL_FUZZ_REPLAY=/path/case.pdf cargo test --release --test fuzz_smoke replay -- --nocapture
```

### Fixed (found by the fuzzers)

| Issue | Fix | Test |
|---|---|---|
| **Stack overflow (process abort / wasm trap)** on a few thousand nested `[` or `<<`: lopdf's parsers are recursive. | `src/guard.rs` `check_nesting` rejects more than 64 levels before lopdf parses anything: the raw file and every decoded content stream, at every entry point. | `guard::tests::rejects_deep_nesting_but_accepts_real_files`, fuzz smoke |
| **15–28 s hangs plus unbounded output** from an xref subsection starting at object 2^31: lopdf's save writes an xref entry for every id up to `max_id`. | `guard::compact_ids` renumbers densely when the id space is absurdly sparse. | `guard::tests::sparse_object_ids_are_compacted`, fuzz smoke (formerly 6 SLOW cases) |
| **One bad file wedged the core wasm until reload.** After a trap, every later redaction, unlock or protect call failed with "memory access out of bounds", because the shadow-stack pointer is left undefined. | `packages/pdf-sdk/src/core-wasm.ts` `withCore` is now the only loader. On a `WebAssembly.RuntimeError` it drops the instance (`__casual_reset`, appended by `tools/build-core-wasm.sh`) and re-instantiates on the next call. | `fuzz.ts` (it was 200 trap failures from a single poisoning case) |

## 2. Content security

`tools/render-parity/verify-security-content.mjs` runs as an E2E under the
production CSP. It uses the generated `xss-payloads.pdf` and
`actions-javascript.pdf`.

- **Script never runs.** The `OpenAction`, `/Names/JavaScript`, catalog `/AA`,
  page `/AA` and link JavaScript actions produce no dialog, no popup, and no
  request to the attacker host. PDFium-WASM is built without a JS engine, and
  the app never evaluates document script.
- **Links.** Only `http:`, `https:` and `mailto:` ever open (`links.ts`
  `isSafeUri`), always after a confirm toast, with `noopener,noreferrer`.
  `javascript:`, `file:` and `data:` URIs are refused with an explanation.
  Launch, GoToR, SubmitForm and ImportData never open anything.
- **No HTML injection.** `<img onerror>` and `</script><script>` payloads in
  annotation contents and titles, form values and options, bookmarks, metadata
  and attachment names all render as literal text. React escapes everything,
  and the code has no `dangerouslySetInnerHTML`, `innerHTML` or `eval`. The test
  asserts that `window.__xss` is never set and that no `<img src=x>` or inline
  `<script>` exists in the DOM.
- **Attachments are never auto-opened.** They are listed, and saved only on an
  explicit click.
- **Custom SVG stamps** are rasterised through an `<img>` element (where
  scripts and external loads are inert) into a PNG. The SVG itself is never
  stored or inserted into the DOM.

### Fixed

- **`?src=` could be `javascript:` / `data:` / `file:`.** It reached `fetch`.
  When Download's `fetch` failed, it also reached `window.open(src, '_blank')`,
  which opened without `noopener`, so a `javascript:` URL would run in the
  editor's origin. `safeDocumentUrl` (App.tsx) now admits only http(s) and
  `blob:` URLs, and the fallback opens with `noopener,noreferrer`. The print
  tab drops `opener`. Covered by `verify-security-content.mjs`.

## 3. App hardening: Content-Security-Policy

GitHub Pages can't send headers, so the policy is a `<meta>` tag in
`apps/web/index.html`. That also means `frame-ancestors` can't be enforced.

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; worker-src 'self' blob:;
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data: blob: https://cdn.jsdelivr.net;
connect-src 'self' data: blob: https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co wss: ws://localhost:* ws://127.0.0.1:*;
media-src 'self' blob: data:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'
```

The policy allows no inline or eval script. `'wasm-unsafe-eval'` is needed for
PDFium, the Rust core and onnxruntime. `blob:` workers are for EmbedPDF's engine
worker. `https://static.cloudflareinsights.com` is the Cloudflare Web Analytics beacon
that Cloudflare (which proxies pdf.casualoffice.org) injects at the edge; without it every
editor load logged a CSP violation. It counts page views without cookies and adds no new
party, since Cloudflare already serves the page. The network hosts are jsdelivr (fonts), Hugging Face and its CDN
redirects (OCR models), and the collab WebSocket. Google Fonts is not
used: the design-system font `@import` blocked first paint when that origin
hung (REL-1), and the app uses none of those families. `'unsafe-inline'` styles remain because libraries inject `<style>`
tags.

**Trusted Types** are not enforced yet: EmbedPDF and onnxruntime build blob
workers from strings, which `require-trusted-types-for 'script'` would block.
They could be enforced later with a policy-wrapped loader.

The whole editor E2E suite runs against the built `dist` (and therefore against
this CSP). `verify-security-content.mjs` additionally asserts zero
`securitypolicyviolation` events.

## 4. Signature verification (trust claims)

`packages/pdf-sdk/src/verify.ts` keeps three questions separate, and the UI only
goes green when all three pass:

1. **Is it a signature?** Only signature dictionaries reached from the document
   structure (AcroForm `/FT /Sig` fields, signature widgets) count. A
   `/ByteRange` in a comment or stream is ignored, so it can't set the badge or
   lock the document (audit SEC-3).
2. **Are the signed bytes intact?** The `/ByteRange` must start at 0, and its
   gap must be exactly that dictionary's `/Contents` hex string. The content
   digest and the signature over the signed attributes must verify against the
   signer certificate, which is picked by issuer and serial. That certificate
   must allow signing (key usage). Any non-whitespace bytes after the signed
   range give the verdict **"Document changed after signing"**, and the dialog
   says what was appended (audit SEC-4).
3. **Is the signer who they say they are?** The verifier builds the chain from
   the embedded certificates and checks every link: the issuer signature, that
   the issuer is a CA, and validity at the claimed signing time. The chain must
   end at a configured **trust anchor** (`verifyPdfSignatures(pdf, {
   trustAnchors })`). **No CA list is bundled**, so in the app every identity
   reads as **"Signature intact, but the signer's identity is NOT verified"**.
   The dialog explains whether that is because the certificate is self-signed,
   the issuer is unknown, or the root is untrusted. A forged "issued by
   DigiCert" certificate is therefore never shown as valid (audit SEC-2).

The badge reads "Signed · unverified", "Changed after signing" or "Signature
invalid". It reads "Signed" (green) only for a trusted chain. The signer name is
the name typed in the Sign dialog, or the CN of the user's own certificate. It
is never the document title (BUG-16). Gates:
`tools/render-parity/verify-signature-trust.test.ts` (forged issuer,
self-signed, real chain with and without an anchor, same-name fake root, key
usage, expiry, a fake `/ByteRange`, appended bytes, wrapping, signer name),
`verify-signature-tamper.test.ts`, and `verify-signature-{details,owncert,openssl}.mjs`.

### Writing signatures (audit FUN-22 / FUN-23, fixed 2026-12-03)

The old placeholder writer (`@signpdf/placeholder-plain`) spliced text into the
raw dictionary of the catalog / page / AcroForm. In the browser bundle it wrote
`/AcroForm` after LibreOffice / ReportLab / PDF/A catalogs had already closed,
and `/Fields [EO 0 R …]` over an existing form or signature. No other reader
saw a signature (pdfsig, pyHanko), forms broke, the first signature of a
countersigned file was detached — and our own badge said "Certified". It has
been removed.

`packages/pdf-sdk/src/sign-placeholder.ts` now writes a real incremental
update: pdf-lib parses the file (classic xref, xref streams, object streams),
and every changed object (page 1 or its `/Annots` array, the AcroForm or its
`/Fields` array, the catalog when the AcroForm is new or inline) is written out
whole as a new revision by pdf-lib's object serializer, with the new field
APPENDED to the existing `/Fields`. The cross-reference section matches the
file's kind (table or stream) and chains `/Prev` to the previous one. The
original bytes are never modified. Encrypted files are refused in plain words
(new objects would need the file key). Only an unsigned file whose own xref
chain is damaged is normalised first; an already-signed file never is.

**Fail closed.** `checkSignedOutput` re-reads every signed file before it is
returned, and throws (nothing is downloaded) unless: the original bytes are an
exact prefix; pdf-lib parses it with no invalid objects; every earlier form
field and page-1 annotation is still referenced, plus exactly one new field;
our verifier finds exactly one more signature, intact and covering the whole
file; every signature that was intact before still is. The web app also has
PDFium (the viewer's engine) open the result and compare page count + text.
Gates: `verify-signing-realworld.test.ts` (LibreOffice, LibreOffice PDF/A,
ReportLab, a ReportLab form, pyHanko-signed files over a classic xref and an
xref stream, signing twice, a 1 MB file, broken outputs refused) and the browser
E2E `verify-signature-realworld.mjs`; both check the output with qpdf (pikepdf),
pyHanko, PyMuPDF and pdfsig (`validate-signed.py`). Fixtures:
`make-sigsec-fixtures.py`. Also fixed on the way: the verifier overflowed the
call stack hashing files over ~150 KB (forge's `binary.raw.encode`).

### Removing passwords (audit FUN-1 / FUN-2, fixed 2026-12-03)

- **Owner password on RC4 / AES-128 files.** lopdf 0.36 authenticates the owner
  password and then derives the file key from it as if it were the user
  password, so R2–R4 files were "decrypted" with the wrong key: RC4 output was
  still-encrypted streams marked unencrypted (blank pages), AES-128 failed as
  "damaged". `restrict.rs` `unlock_pdf` now recovers the user password from
  `/O` (ISO 32000 Algorithm 7) and decrypts with it, then refuses to return a
  file whose page content streams don't decode (`DECRYPT_FAILED`). The JS
  wrapper (`tools/security.ts` `unlockPdf`) additionally has PDFium compare page
  count + text of the locked and unlocked files. Gate: Rust
  `owner_password_unlocks_rc4_and_aes128` (RC4-40, RC4-128, AES-128, AES-256
  fixtures: owner unlock == user unlock).

## 5. Redaction (what "removed" means)

Applying redaction runs three steps in `chrome.tsx` `applyRedactions`. Each step
fails closed.

1. **Scrub what isn't page content** (`redact.ts` `scrubUnderMarks`). This
   removes every annotation whose `/Rect` touches a mark, together with its
   popup. That covers notes, free text, highlights, stamps and signature images,
   and links. It also removes the whole form field behind any widget under a
   mark: its value and every widget. The words that were under the marks (read
   by PDFium) are then removed wherever else they appear:
   - document Info entries are deleted;
   - XMP metadata is dropped;
   - bookmark titles and the comment text of surviving annotations are rewritten
     to `[redacted]`;
   - free-text and stamp annotations that draw the words, and links whose URL
     holds them, are removed;
   - structure-tree `/Alt`, `/ActualText` and `/E` entries are deleted.

   Non-embedded standard fonts get explicit `/Widths` from the standard metrics,
   which doesn't change rendering, so the core can place their glyphs.
2. **Remove the content.**
   - **Remove text** (the default): the Rust core removes the glyphs under each
     mark. It flags the page for flattening when it can't prove removal: an
     image or inline image under a mark, a small vector drawing mostly inside a
     mark, a font without metrics, an undecodable CMap, or a shared Form
     XObject. Unreachable objects are pruned before save. Earlier, a page whose
     content was an array of streams kept the old streams, with the text, in
     the file.
   - **Flatten pages**: every marked page becomes an image. The page is
     rendered without annotations, so the surviving annotations stay live.
3. **Re-check independently with PDFium** (`redact-check.ts`
   `findRedactionLeaks`). Any character, annotation or image (including one
   inside a grouped graphic) still intersecting a mark causes that page to be
   flattened and checked again. A page that still fails aborts the whole
   redaction, and the document is left unchanged.

Flattening replaces only the page's `/Contents` and `/Resources` in the loaded
document (`buildRedactedPdf`). Bookmarks, form fields elsewhere, attachments,
page labels, layers, the structure tree and metadata therefore survive, and
garbage collection removes the old content from the bytes. The Secure text-edit
bake uses the same path.

**Known limits:**

- A vector drawing that is mostly outside a mark but crosses it, such as a
  chart line, stays under the black box. Use **Flatten pages** for graphics.
- The redacted words are scrubbed from document-level text only when PDFium
  reads them as whole words of three or more characters.

Gates:

- `verify-redact-leaks.mjs`: covers text over an image, comments, a filled
  field, Form-XObject text, and a highlight and link that quote the text. It
  checks PyMuPDF output and every decoded object and stream, in both modes.
- `verify-redact-selection.mjs`
- `verify-redact-structure.test.ts`
- `cargo test redact::tests`

## 6. Dependency audit

The `security` job runs `pnpm audit`. The full report is non-blocking, and any
**critical** advisory **fails** the build. It also runs `cargo audit` on the
core (report only).

Fixed at introduction:

- Critical: `crypto-js` < 4.2 (via `@signpdf/placeholder-plain` → pdfkit — the
  package itself was removed on 2026-12-03, see §4),
  `cross-spawn` < 7.1 and `proxy-addr` < 2.0.8 (both via
  `@modelcontextprotocol/sdk`), all pinned up with pnpm overrides.
- High: `node-forge` → ^1.4.4 (shipped: signing and verification),
  `@modelcontextprotocol/sdk` → ^1.32.2, and `ws` → ^8.23.1.

`cargo audit` currently reports the following:

- **RUSTSEC-2026-0187: lopdf 0.36 stack overflow on deeply nested objects.**
  The fuzz smoke found exactly this independently, and the `guard.rs` nesting
  limit mitigates it at every core entry point. The upstream fix is lopdf ≥ 0.42,
  which is a separate upgrade (API changes across redact, restrict and textedit).
- **RUSTSEC-2026-0387: crypto-bigint 0.5 timing variability.** It comes in via
  `p256`, which is used only by the unused native `sign.rs` path; shipped
  signing is the JS `@signpdf` stack.
- **Unmaintained or yanked warnings:** chrono, der 0.8 and pin-project-lite.
