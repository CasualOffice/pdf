#!/usr/bin/env python3
# Copyright (c) 2026 Casual Office
# SPDX-License-Identifier: Apache-2.0
"""
Independent validators for the compat harness (harness-only deps, never shipped):
PyMuPDF (re-open, page count, text, fonts embedded, widgets, signatures) and
pikepdf/libqpdf (the `qpdf --check` structural pass).

    python3 validate.py <file.pdf>[::password] ...   → one JSON object per line
"""
import json
import sys
import warnings

warnings.filterwarnings('ignore')


def mupdf(path, password):
    import fitz
    fitz.TOOLS.mupdf_display_errors(False)
    fitz.TOOLS.mupdf_display_warnings(False)
    out = {}
    try:
        d = fitz.open(path)
    except Exception as e:  # noqa: BLE001
        return {'mupdfOk': False, 'mupdfError': str(e)[:200]}
    out['encrypted'] = bool(d.needs_pass)
    if d.needs_pass and not d.authenticate(password or ''):
        out.update(mupdfOk=True, pages=None, locked=True)
        return out
    out['mupdfOk'] = True
    out['pages'] = d.page_count
    text, fonts, widgets = [], {}, []
    for i, p in enumerate(d):
        if i < 12:
            text.append(p.get_text())
        for f in p.get_fonts(full=True):
            # (xref, ext, type, basefont, name, encoding, referencer)
            base = f[3].split('+')[-1]
            fonts[base] = fonts.get(base, False) or (f[1] not in ('n/a', ''))
        if i < 12:
            widgets += [(w.field_name, w.field_value) for w in (p.widgets() or [])]
    out['text'] = '\n'.join(text)[:20000]
    out['fonts'] = fonts
    out['widgets'] = widgets
    try:
        out['annots'] = sum(len(list(p.annots() or [])) for i, p in enumerate(d) if i < 12)
    except Exception:  # noqa: BLE001 — PyMuPDF trips on some annotation dicts
        out['annots'] = None
    try:
        out['embfiles'] = d.embfile_count()
    except Exception:  # noqa: BLE001
        out['embfiles'] = None
    out['mupdfWarnings'] = fitz.TOOLS.mupdf_warnings()[:400]
    return out


def qpdf(path, password):
    import pikepdf
    try:
        with pikepdf.open(path, password=password or '') as pdf:
            problems = (pdf.check_pdf_syntax() if hasattr(pdf, 'check_pdf_syntax') else pdf.check())
            errors = [str(p) for p in problems if 'warning' not in str(p).lower()]
            return {'qpdfOk': not errors, 'qpdfProblems': [str(p)[:200] for p in problems][:10]}
    except pikepdf.PasswordError:
        return {'qpdfOk': True, 'qpdfProblems': ['password required']}
    except Exception as e:  # noqa: BLE001
        return {'qpdfOk': False, 'qpdfProblems': [str(e)[:200]]}


for arg in sys.argv[1:]:
    path, _, pw = arg.partition('::')
    r = {'file': path}
    r.update(mupdf(path, pw))
    r.update(qpdf(path, pw))
    print(json.dumps(r, ensure_ascii=False))
