#!/usr/bin/env python3
# Copyright (c) 2026 Casual Office
# SPDX-License-Identifier: Apache-2.0
"""
Independent validation of a signed PDF (audit FUN-22 / FUN-23) with the readers
other people use — never our own verifier:

  qpdf (pikepdf)  the file parses with no syntax warnings
  pyHanko         every embedded signature is found from the AcroForm and is
                  intact + cryptographically valid (trust is not judged — the
                  fixtures are self-signed)
  PyMuPDF         the form keeps its fields (count printed)
  pdfsig          (poppler, optional) sees the same number of signatures

Prints one JSON object: {"tools": [...], "errors": [...], "signatures": N,
"fields": N, "fieldNames": [...]}. A tool that isn't installed is skipped and
listed under "skipped" — the caller decides what's required.

  python3 tools/render-parity/validate-signed.py out.pdf
"""
import json
import logging
import shutil
import subprocess
import sys
import warnings

warnings.filterwarnings('ignore')
logging.disable(logging.CRITICAL)  # pyHanko logs the (expected) self-signed trust failure


def main(path):
    res = {'tools': [], 'skipped': [], 'errors': [], 'signatures': None, 'fields': None, 'fieldNames': []}
    try:
        import pikepdf
        res['tools'].append('qpdf')
        try:
            with pikepdf.open(path) as pdf:
                problems = pdf.check_pdf_syntax() if hasattr(pdf, 'check_pdf_syntax') else pdf.check()
                for p in problems:
                    res['errors'].append(f'qpdf: {p}')
        except Exception as e:  # noqa: BLE001
            res['errors'].append(f'qpdf: {e}')
    except ImportError:
        res['skipped'].append('qpdf')

    try:
        from pyhanko.pdf_utils.reader import PdfFileReader
        from pyhanko.sign.validation import validate_pdf_signature
        from pyhanko_certvalidator import ValidationContext
        res['tools'].append('pyhanko')
        try:
            with open(path, 'rb') as fh:
                r = PdfFileReader(fh, strict=False)
                sigs = r.embedded_signatures
                res['signatures'] = len(sigs)
                for s in sigs:
                    st = validate_pdf_signature(s, ValidationContext(allow_fetching=False))
                    if not (st.intact and st.valid):
                        res['errors'].append(f'pyhanko: signature {s.field_name} intact={st.intact} valid={st.valid}')
        except Exception as e:  # noqa: BLE001
            res['errors'].append(f'pyhanko: {type(e).__name__}: {e}')
    except ImportError:
        res['skipped'].append('pyhanko')

    try:
        import fitz
        res['tools'].append('pymupdf')
        try:
            d = fitz.open(path)
            names = []
            for p in d:
                for w in p.widgets() or []:
                    names.append(w.field_name)
            res['fields'] = len(set(names))
            res['fieldNames'] = sorted(set(names))
            if d.page_count < 1:
                res['errors'].append('pymupdf: no pages')
        except Exception as e:  # noqa: BLE001
            res['errors'].append(f'pymupdf: {e}')
    except ImportError:
        res['skipped'].append('pymupdf')

    if shutil.which('pdfsig'):
        res['tools'].append('pdfsig')
        out = subprocess.run(['pdfsig', '-nocert', path], capture_output=True, text=True)
        n = out.stdout.count('Signature #')
        if res['signatures'] is not None and n != res['signatures']:
            res['errors'].append(f'pdfsig: sees {n} signature(s), pyHanko {res["signatures"]}')
        if res['signatures'] is None:
            res['signatures'] = n
        if 'does not contain any signatures' in out.stdout + out.stderr:
            res['errors'].append('pdfsig: no signatures found')
    else:
        res['skipped'].append('pdfsig')

    print(json.dumps(res))


if __name__ == '__main__':
    main(sys.argv[1])
