# Copyright (c) 2026 Casual Office
# SPDX-License-Identifier: Apache-2.0
#
# Font fixtures for the text-edit fidelity tests (run once; outputs are committed):
#   fixtures/lora-cff-test.otf      Lora (OFL-1.1) Latin subset converted to CFF outlines —
#                                   make-fidelity-fixture.mjs embeds its bare CFF table as
#                                   FontFile3 /Type1C (the "bare CFF" case).
#   fixtures/notojp-vertical-test.ttf  Noto Sans JP (OFL-1.1) wght=400, only the glyphs of
#                                   the vertical-writing fixture line.
#   fixtures/charter-type1-test.pfb  Bitstream Charter Type 1 (permissive Bitstream licence,
#                                   see NOTICE) — copied from the X11 Type1 fonts, with its
#                                   .afm (widths) next to it.
#
#   python3 tools/render-parity/make-fidelity-fonts.py <Lora-400.ttf> <NotoSansJP[wght].ttf> <c0648bt_.pfb>
import shutil
import sys
from os.path import dirname, join

from fontTools.ttLib import TTFont
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.fontBuilder import FontBuilder
from fontTools.varLib import instancer
from fontTools import subset

here = dirname(__file__)
lora, noto, charter = sys.argv[1:4]

# ── Lora → CFF (OTTO) ────────────────────────────────────────────────────────
src = TTFont(lora)
gs = src.getGlyphSet()
cmap = src.getBestCmap()
keep = {cp: g for cp, g in cmap.items() if 0x20 <= cp <= 0x7E}
glyphs = ['.notdef'] + sorted(set(keep.values()))
charstrings = {}
metrics = {}
for g in glyphs:
    pen = T2CharStringPen(gs[g].width, gs)
    gs[g].draw(pen)
    charstrings[g] = pen.getCharString()
    metrics[g] = (gs[g].width, 0)
fb = FontBuilder(src['head'].unitsPerEm, isTTF=False)
fb.setupGlyphOrder(glyphs)
fb.setupCharacterMap(keep)
fb.setupCFF('LoraCFF-Regular', {'FullName': 'Lora CFF Regular'}, charstrings, {})
fb.setupHorizontalMetrics(metrics)
fb.setupHorizontalHeader(ascent=src['hhea'].ascent, descent=src['hhea'].descent)
fb.setupNameTable({'familyName': 'Lora CFF', 'styleName': 'Regular', 'psName': 'LoraCFF-Regular'})
fb.setupOS2(sTypoAscender=src['hhea'].ascent, usWinAscent=src['hhea'].ascent, usWinDescent=-src['hhea'].descent)
fb.setupPost()
fb.save(join(here, 'fixtures/lora-cff-test.otf'))

# ── Noto Sans JP subset (vertical line) ──────────────────────────────────────
jp = instancer.instantiateVariableFont(TTFont(noto), {'wght': 400})
opts = subset.Options()
opts.layout_features = ['vert', 'vrt2']
opts.name_IDs = ['*']
opts.hinting = False
s = subset.Subsetter(opts)
s.populate(text='縦書きの文章と文書です')
s.subset(jp)
jp.save(join(here, 'fixtures/notojp-vertical-test.ttf'))

# ── Charter Type 1 ───────────────────────────────────────────────────────────
shutil.copyfile(charter, join(here, 'fixtures/charter-type1-test.pfb'))
shutil.copyfile(charter[:-4] + '.afm', join(here, 'fixtures/charter-type1-test.afm'))
print('wrote fixtures/lora-cff-test.otf, notojp-vertical-test.ttf, charter-type1-test.pfb')
