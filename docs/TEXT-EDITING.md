<!-- Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0 -->

# Text editing — where it is, and the pragmatic path forward

Status (2026-12-03): **Option A shipped and extended** — line-level quick edits
with styled spans, a WYSIWYG inline editor, matched fonts (bundled
metric-compatible, Google Fonts, the installed font on desktop, Noto for other
scripts), Unicode, and edits on scanned (OCR) lines. Option C (re-subsetting the
original font) and Option D (reflow) are **not built**; advanced text editing is
P1 on the [roadmap](./ROADMAP.md). This doc started (2026-07-04) as the decision
doc after a multi-agent assessment rated the first in-place editor
*demo-grade*; §1 describes what ships today, §4–§6 the options.

## 1. Where it is today

The first **Edit text** tool ([`textedit-pdfium.ts`](../packages/pdf-sdk/src/textedit-pdfium.ts))
edited one reconstructed run at a time via PDFium text objects
(`FPDFText_SetText` → `FPDFPage_GenerateContent` → `FPDF_SaveAsCopy`). It works
in the lab case (ASCII, non-subsetted, absolutely-positioned Latin) and degraded
in the cases that dominate real PDFs (all addressed below except reflow):

- **Substitutes a standard-14 font on nearly every real document.** Embedded
  fonts are subsets (`ABCDEF+` tag per ISO 32000 §9.6.4); their glyphs can't be
  extended, so any edit swaps the typeface. This is the headline "barely
  accurate" complaint.
- **No reflow.** Replacing a run's text doesn't re-wrap the paragraph; longer
  text overflows, shorter leaves a gap.
- **Regenerates the whole page content stream**, so justification/kerning/tab
  alignment can collapse and neighbours can shift.
- Trust items (**now fixed**, PR #11): fail-closed on unencodable substitution;
  a `residual` warning when a suppressed run was moved off-page and its glyphs
  remain extractable (→ use Redaction to remove).

**Run grouping (fixed 2026-12-02).** Runs used to be "same baseline + gap
< 10 × line height" (≈120 pt at 12 pt), so table cells, columns, a heading and
its right-aligned page number, "Section 2 ⇥ Page 4", and a bullet + its item all
became ONE run — and an edit rewrote the whole run at the first object's
position, collapsing the separate phrases into one line. Grouping now lives in
[`textedit-grouping.ts`](../packages/pdf-sdk/src/textedit-grouping.ts)
(pure, unit-tested) and follows the reference extractors: lines cluster by
**baseline** (text origin, not box bottom); a gap ≤ **0.6 em** is an in-flow
word space (PDF.js `SPACE_IN_FLOW_MAX_FACTOR`); a wider gap splits only when it
is an outlier for that line — `> clamp(2 × median word gap, 0.8 em, 2 em)`, or
`> 1 em` with fewer than 3 word gaps (≈ pdfminer `char_margin = 2.0` × a ~0.5 em
glyph) — so **justified** text (uniformly stretched gaps) stays one run; a
**font-size jump > 25 %** splits; **symbol / icon / emoji** objects (Symbol,
ZapfDingbats, Wingdings, icon fonts, private-use codepoints, bullets, dingbats,
pictographs) become their own run and are **not offered for editing** (re-encoding
them through a text font would corrupt them). Limit: grouping is per PDFium text
**object** — a single `TJ` that itself contains a wide kern/space gap is still one
run (editing keeps its text verbatim). Gated by `verify-textedit-grouping`
(unit + E2E on `fixtures/grouping.pdf`).

**Styled spans, WYSIWYG editor, scanned lines (2026-12-02).** User reports:
"major issues on text styling while editing … fonts" and "edit text on scanned
pdf after OCR". Fixed at the root:

- **A run is styled spans** ([`textedit-spans.ts`](../packages/pdf-sdk/src/textedit-spans.ts),
  pure + unit-tested): one font / weight / italic / size / colour per span, read
  per PDFium text object in `listTextRuns` (bold also from the PostScript name —
  many fonts report weight 400). An edit is diffed span-by-span: unchanged
  leading spans are **untouched**, the changed middle is rewritten (each output
  span in its own matched face — bold stays bold, italic italic), unchanged
  trailing spans are **shifted** by the width change so nothing overlaps.
- **One commit engine** ([`textedit-commit.ts`](../packages/pdf-sdk/src/textedit-commit.ts)):
  *direct* (default) removes the changed glyphs from the content stream (PDFium,
  `applyRunObjectPlan`) and draws the new spans with pdf-lib in their matched
  faces — or rewrites the object **in place** in its own font when it is fully
  embedded and already has every character; *overlay* covers + retypes without
  touching the content stream. Unicode no longer needs the overlay detour (the
  draw path falls back per character to Noto).
- **WYSIWYG inline editor** (`RunEditor` in `chrome.tsx`): a contenteditable line
  whose spans render in the face the commit embeds
  ([`textedit-fontface.ts`](../packages/pdf-sdk/src/textedit-fontface.ts) registers the
  bundled / Google face as a `FontFace`), font-size = PDF size × zoom, exact
  baseline (a zero-size baseline probe is pinned to the run's origin), caret
  where you clicked, over an **erased copy** of the page behind the run (the old
  glyphs never show through). Typed text inherits the span at the caret;
  **⌘B / ⌘I** (and the B / I mini-bar) toggle bold / italic on the selection or
  the next typed text — disabled with a reason when the family has no such face.
  Gated by `verify-textedit-mixed` (editor ink lands on the page's ink ≥ 90 %;
  "Total: **1,280.00 EUR** due *now*" → amount edited, still bold; "now" still
  italic + red; ⌘B on "in full" bolds only those words).
- **Scanned (OCR) lines** are invisible text (render mode 3) over an image —
  `PdfTextRun.invisible`. Editing one now replaces **what the reader sees**:
  [`scan-erase.ts`](../packages/pdf-sdk/src/scan-erase.ts) (a TypeScript port of the
  approach in the author's "Melp Image Translate" — ink-only erase from a tiled
  local background field with hysteresis ink classification, halo, grain;
  learned inpainting deliberately not used) lifts the old words off the scan,
  [`textedit-analyze.ts`](../packages/pdf-sdk/src/textedit-analyze.ts) reads the
  ink colour, bold vs regular (stroke width / size), serif vs sans (feet) and
  calibrates size / baseline / left from the matched face's real outlines; the
  commit removes the old invisible words, places the erased patch over the scan
  and draws the new words **visibly** — search finds the new words, not the
  old, and there's no "font substituted" banner. Disclosed: the original scan
  image stays in the file beneath the patch (use Redaction to remove it). Gated
  by `verify-textedit-ocr`.
- **fontkit subsetter fix** ([`fontkit.ts`](../packages/pdf-sdk/src/fontkit.ts)):
  `@pdf-lib/fontkit` writes the short `loca` format (offset / 2) for small
  subsets but copies odd-length glyph records unpadded, so every glyph after the
  first odd one was off by a byte — **Arimo and Carlito text embedded with
  `subset: true` rendered as scattered or missing letters** (Tinos happened to be
  padded). Glyph records are now padded to even length. Import fontkit from
  `src/fontkit.ts`, never `@pdf-lib/fontkit` directly. The bundled
  Arimo-Bold / Arimo-BoldItalic also had "Regular" / "Italic" name tables
  (static instances of the variable font) — renamed so re-edits detect bold.

**Full-fidelity direct edits (2026-12-03).** User report: "edit text … doesn't
remember exact fonts as well as orientation and other". Measured on
`fixtures/fidelity.pdf` (`make-fidelity-fixture.mjs`) against the previous
build, an edit **lost**: the embedded font (Lora subset → Times/Arimo
substitute, even for letters the subset had), the angle (30° and 90° text came
back horizontal; the editor was never rotated), Tc / Tw / Tz (spacing collapsed,
130 % width → 100 %), the z-order (text under a later highlight jumped on top —
the new text was appended to the END of the content stream), and decorations
(underline / strike-through kept their old length). The root cause: the direct
commit *blanked* the old objects and drew the new words with **pdf-lib** at the
end of the page, horizontally, in a matched face, with none of the text state.

Now the direct commit is done entirely by PDFium
([`textedit-direct.ts`](../packages/pdf-sdk/src/textedit-direct.ts) →
`applyRunEdit` in [`textedit-pdfium.ts`](../packages/pdf-sdk/src/textedit-pdfium.ts)):

| Property | How it is kept |
|---|---|
| **Exact font** | Per *character*: the run's OWN font object is reused whenever it has the glyph (`FPDFFont_GetGlyphPath`) AND the character round-trips through the text layer (so search / copy still read it). Embedded subsets qualify for every letter they already contain. A letter the subset lacks is drawn in (a) the document's own **full** program when it is embedded unsubsetted (`FPDFFont_GetFontData`), else (b) the installed / metric-compatible / Unicode face, else (c) a standard font — and the banner names the exact missing characters ("“Lora-Regular” is embedded without “z” …"). Only those letters change face. |
| **Orientation** | Runs are grouped in their own frame (u along the baseline, v up — [`textedit-geom.ts`](../packages/pdf-sdk/src/textedit-geom.ts)), so 30° / 90° / skewed lines group like upright ones; new text is placed along the baseline direction with the original matrix. The inline editor gets the run's matrix as a CSS `transform` (font size divided out, y flipped) about the baseline origin; click targets are rotated too. Pages with `/Rotate` edit in place. |
| **Tc / Tw / Tz / Ts** | Reused objects keep them (PDFium lays out `SetText` with the object's own state; Tz lives in the matrix, Ts in its origin). They are *probed* for the opened run (`readRunDetail`; width of "cc" − "c" = advance + Tc; "c c" − "cc" = space + Tc + Tw — PDFium has no getter) and shown in the editor (`letter-spacing`, `word-spacing`, `scaleX`). New objects (fallback faces) reproduce Tc / Tw by placement — one object per character (Tc) or per word (Tw). |
| **Render mode, stroke, opacity** | Reused objects keep them; new objects copy render mode, stroke colour + width and fill / stroke alpha (PDFium writes the ExtGState). The editor shows outline text (`-webkit-text-stroke`) and opacity. |
| **Z-order, clip** | The original object is rewritten in place, or new objects are inserted right after it (`FPDFPage_InsertObjectAtIndex`) — text on an image stays above it (the image is untouched), text under a later highlight stays under it. Replaced objects are removed with `FPDFPageObj_SetIsActive(false)` (not emitted → gone from the bytes; no off-page residue). |
| **Decorations** | Underline / strike-through / overline / highlight boxes are vector paths. Paths that sit along a run (thin, under the baseline / through the x-height / above the cap height, or a filled box painted before the text) are classified per run and **stretched** with the edit (`mapU`: unchanged before the edit, scaled across it, shifted after). In a mixed line only the decorated span's line changes. The editor shows them as `text-decoration` / `background-color`. |
| **Real face in the editor** | [`pageWebFonts`](../packages/pdf-sdk/src/textedit-pdfium.ts) rebuilds each embedded program as a web font: subsets have no Unicode cmap, so every character the page draws is matched to its glyph by outline box + advance (PDFium's glyph path vs. fontkit), and [`textedit-sfnt.ts`](../packages/pdf-sdk/src/textedit-sfnt.ts) writes a cmap + `name` / `OS/2` / `post`. The editor's font stack is that face first, then the matched face — the per-character fallback is exactly what the commit embeds. |

Fallback faces are embedded as small subsets (fontkit + a written cmap / name,
loaded with `FPDFText_LoadFont` as Identity-H CID fonts with ToUnicode). Gated
by `verify-textedit-fidelity` (E2E: PyMuPDF texttrace / fonts / bbox log /
drawings + editor computed styles) and `verify-textedit-fidelity.test.ts`
(matrix → CSS, frames, decoration classification / stretching, sfnt surgery).

**Follow-ups (2026-12-03, same day): the earlier limits, covered.**

- **Bare CFF / Type 1 programs in the editor.** `FontFile3 /Type1C`,
  `CIDFontType0C` and Type 1 (`FontFile`, PFB/PFA with eexec) programs can't be
  loaded by a browser, and Type 1 isn't CFF at all. Rather than parse and convert
  every program format, the face is rebuilt from the outlines PDFium already
  decodes for any program (`FPDFFont_GetGlyphPath`). Each character becomes a
  Type 2 charstring in a freshly written CFF, wrapped as OpenType (`OTTO` + CFF +
  cmap / head / hhea / hmtx / maxp / name / OS/2 / post), with advances from the
  PDF's widths (`buildCffWebFont` in [`textedit-sfnt.ts`](../packages/pdf-sdk/src/textedit-sfnt.ts)).
  The result is unhinted, which is fine at screen sizes. Used for any embedded
  program that isn't a loadable TrueType/OpenType.
- **Kerning.** `applyRunEdit` now lays out each character itself. Characters the
  edit keeps stay at their exact original positions, read per character from the
  text layer, so TJ kerning survives (kept prefix: absolute positions; kept
  suffix: original gaps). New characters are placed by advance + Tc / Tw + the
  face's own pair kerning (`kernsFor`: kern / GPOS via fontkit for a program, AFM
  KPX for standard-14 fonts). Kerning is only added where the original line was
  kerned, so text set without kerning stays that way. Consecutive characters
  share one object while the object's natural layout puts them where they
  belong; a kerned pair starts a new object.
- **Overlay on rotated / skewed text.** The cover box and the retyped text are
  drawn under the run's matrix (`cm`, font size divided out), and Secure
  (flatten) draws its cover in the run's frame too.
- **Vertical writing** (`Identity-V` and other vertical CMaps). An object is
  vertical when its characters step down the column (from text-layer origins).
  Such runs use a frame whose u axis points down the column, so grouping, diff,
  shift and decorations work unchanged. The inline editor uses
  `writing-mode: vertical-rl` + `text-orientation: upright`. Commits use PDFium's
  own vertical layout for the run's font (W2 / DW2 applied; per-character
  vertical advance measured from it). A horizontal fallback face is placed one
  character per object, centred on the column at the DW2 default (0.88 em, 1 em
  advance).

Gated by `verify-textedit-fidelity` (now also: CFF + Type 1 editor faces with
ink match, "AVATAR Wave" kerning, overlay at 30°, vertical Japanese) and
`verify-textedit-fidelity.test.ts` (CFF synthesis round-trip, Type 2 encoding,
AFM / GPOS kerning).

**Remaining limits.** A subset can never gain glyphs: letters it never contained
use another face (disclosed). Fonts rebuilt from outlines are unhinted. Kerning
for new characters comes from the face's tables; if the original typesetter used
different (e.g. optical) spacing, only kept characters reproduce it. Vertical
fallback faces use DW2's default metrics (per-CID W2 overrides apply only to the
run's own font). Decorations are found only for simple line / rectangle paths
(≤ 12 segments) along the run. No reflow (unchanged).

**Root cause (not bugs):** PDF stores *positioned glyphs, not text*, and
embedded fonts are *subsets missing the glyphs you type*. Real editing therefore
needs layout reconstruction + font re-subsetting — the layer PDF deliberately
discarded, i.e. "Adobe's moat". This doc does **not** try to build that; it makes
the *honest* scope good.

## 2. Goal

"**Quick text edits, done right**": fix a typo, a date, a number, a short field —
predictably, without collateral damage to the rest of the page, and honest about
what it can't do (reflow, exotic scripts, guaranteed typeface match).

## 3. Options

| # | Approach | Fixes | Can't | Effort | Production for its scope? |
|---|----------|-------|-------|--------|---------------------------|
| **A** | **Overlay-replace** — cover the old run, place matched new text on top | Collateral damage, removal-leak, predictability | Perfect typeface match, reflow | **S–M** | ✅ |
| **C** | **Subset re-embed** (HarfBuzz-WASM) — add typed glyphs to the original font | The typeface swap (the #1 complaint) | Reflow; needs the full source font | **L** | 🟡 partial |
| **D** | **True reflow** — paragraph reconstruction + Knuth-Plass line-break | Real Tier-2 intra-box reflow | Cross-block/page reflow; long tail | **XL (~2–4 mo)** | ✅ (intra-box) |

### Recommended sequence: **A now → C when justified → D only as a deliberate bet.**

## 4. Option A — overlay-replace (shipped)

> Shipped 2026-07-04 and since folded into the one commit engine
> (`textedit-commit.ts`, overlay mode); the font work that followed (matched
> bundled / Google / system / Noto faces) delivered most of what Option C was
> meant to fix for the common Office and Google families. The sketch below is
> kept as the design record.

**Model.** Instead of mutating the content stream, treat an edit as: *hide the
old run, draw new text over it.* Reuses primitives Casual PDF already ships.

**UX flow**

1. In **Edit text**, clicking a run opens the same inline input (unchanged).
2. On commit, instead of `editTextRun`:
   - Sample the run's **background colour** (render the page region behind the
     run — reuse `useRenderCapability().renderPage`, as redaction already does —
     and read the modal pixel just outside the glyph boxes).
   - Draw an **opaque rectangle** of that colour over the run's bounds.
   - Place a **free-text object** on top: the new string, at the run's baseline,
     with the matched size/colour and the closest standard font (same
     `pickStandardFont` mapping).
3. Two commit modes:
   - **Overlay (default)** — non-destructive; original bytes remain (disclosed).
   - **Bake / secure** — route through the existing flatten path
     ([`redact.ts`](../packages/pdf-sdk/src/redact.ts)) so the old text is truly
     gone (for renaming sensitive values). Reuses redaction wholesale.

**Why it's better than the current path**

- No whole-page content-stream regeneration → **no reflow/justification damage,
  no neighbour shifts**.
- The **residual-leak disappears** in Bake mode; in Overlay mode it's disclosed
  (same honesty bar as today).
- Predictable and simple — the edit is a localized object, not a global rewrite.

**What it still can't do**

- The overlay text uses a substituted standard font (Option C fixes this).
- No reflow (Option D).
- Background sampling is imperfect over gradients/images → offer a manual colour
  override and prefer Bake mode there.

**Implementation sketch** (all in `packages/pdf-sdk`, mirrors existing tools)

- `src/textedit-overlay.ts` (since folded into `src/textedit-commit.ts`, overlay
  mode) — `buildOverlayEdit(bytes, pageIndex, rect, text, style, {bake})` using **pdf-lib** (already a dependency; same lazy-chunk as
  redact/merge). Draw rect + `drawText`; in bake mode call the redaction flatten.
- `chrome.tsx` — the **Edit text** commit calls the overlay path; add a
  Overlay/Bake toggle to the text-edit banner; background-colour sampling via the
  render capability (the redaction code already renders page regions).
- Verify headless (new `verify-textedit-overlay.mjs`): edit a value → the new
  text is in the output and searchable; Bake mode → the old value is gone from
  the bytes (UX-S5-style extract assertion).

**Estimate:** ~1–2 focused sessions. Risk: low (composed from shipped pieces).

## 5. Option C — subset re-embed (the accuracy upgrade)

When the full source font is available (system/webfont), collect the codepoints
the edited run needs and `hb-subset` a new subset that includes the typed glyphs,
then rewrite the font dict / `Widths` / `ToUnicode`. Keeps the **original
typeface** — kills the #1 complaint for single-run edits. Reference pattern:
fontTools/uharfbuzz (fpdf2 does exactly this); on our stack a HarfBuzz-WASM or a
Rust subsetter in `casual-pdf-core`. **L (~3–6 wks).** Still no reflow. Do this
*after* A proves the interaction, and only if text-edit stays a priority.

## 6. Option D — true reflow (explicit research bet, not committed)

Cluster PDFium glyph positions into words→lines→paragraphs, measure with real
advance widths, re-break with `tex-linebreak` (MIT), regenerate the `BT…ET`
block. This is the actual architecture behind Acrobat/Foxit/Apryse/Nutrient —
and the multi-month bet they charge five figures for. Scope to **intra-box**
reflow first; depends on C for glyphs. **XL.** Start only on strong user demand.

## 7. Decision

- Keep the honest **"Quick text edits"** framing (done, PR #11).
- **Option A** — built, then extended into the direct + overlay commit engine
  with styled spans, matched fonts and scanned-line edits (§1).
- **C** (re-subset the original embedded font) and **D** (intra-box reflow) are
  the "advanced text editing" P1 item on the roadmap; D stays a deliberate
  research bet.
