# Copyright (c) 2026 Casual Office
# SPDX-License-Identifier: Apache-2.0
#
# Prints a JSON summary of a PDF's document-level structure (PyMuPDF only), used
# by verify-preserve.test.ts to check that page tools keep forms, bookmarks,
# named destinations, labels, attachments, layers, tags and metadata.
#
#   python3 tools/render-parity/inspect-structure.py file.pdf
import json
import sys

import fitz  # PyMuPDF

doc = fitz.open(sys.argv[1])
cat = doc.pdf_catalog()


def key(xref, k):
    t, v = doc.xref_get_key(xref, k)
    return None if t == 'null' else v


def page_texts():
    import re
    out = []
    for p in doc:
        m = re.search(r'Heading of page \d+', p.get_text())
        out.append(m.group(0) if m else p.get_text().strip()[:40])
    return out


def acro_fields():
    acro = key(cat, 'AcroForm')
    if not acro:
        return None
    import re
    if acro.endswith(' R'):
        acro = doc.xref_object(int(acro.split()[0]), compressed=True)
    m = re.search(r'/Fields\s*\[([^\]]*)\]', acro)
    return len(re.findall(r'\d+ 0 R', m.group(1))) if m else 0


fields = []
for p in doc:
    for w in p.widgets():
        fields.append({'name': w.field_name, 'type': w.field_type_string, 'page': p.number, 'value': w.field_value})

links = []
for p in doc:
    for l in p.get_links():
        links.append({'page': p.number, 'kind': l.get('kind'), 'to': l.get('page'), 'name': l.get('nameddest'), 'uri': l.get('uri')})

struct = key(cat, 'StructTreeRoot')
# Struct elements by role (every object of /Type /StructElem in the file).
elems = {}


def xtype(x):
    try:
        return doc.xref_get_key(x, 'Type')[1]
    except Exception:  # free entry (garbage-collected object number)
        return None


for x in range(1, doc.xref_length()):
    if xtype(x) == '/StructElem':
        role = doc.xref_get_key(x, 'S')[1]
        elems[role] = elems.get(role, 0) + 1

xmp = doc.get_xml_metadata() or ''
out = {
    'pages': doc.page_count,
    'texts': page_texts(),
    'is_form': bool(doc.is_form_pdf),
    'acro_fields': acro_fields(),
    'fields': fields,
    'toc': [[t[0], t[1], t[2]] for t in doc.get_toc()],
    'links': links,
    'labels': [p.get_label() for p in doc],
    'embfiles': doc.embfile_names(),
    'layers': [c['text'] for c in doc.layer_ui_configs()],
    'lang': key(cat, 'Lang'),
    'markinfo': key(cat, 'MarkInfo'),
    'struct': struct is not None,
    'parent_tree': key(int(struct.split()[0]), 'ParentTree') is not None if struct else False,
    'elems': elems,
    'title': doc.metadata.get('title'),
    'author': doc.metadata.get('author'),
    'pdfa_claim': 'pdfaid:part' in xmp,
    'xmp': bool(xmp),
    'orphan_pages': sum(1 for x in range(1, doc.xref_length()) if xtype(x) == '/Page') - doc.page_count,
}
print(json.dumps(out))
