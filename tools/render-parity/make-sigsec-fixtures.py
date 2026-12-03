#!/usr/bin/env python3
# Copyright (c) 2026 Casual Office
# SPDX-License-Identifier: Apache-2.0
"""
Real-world-shaped fixtures for the signing + encryption gates (audit FUN-1, FUN-2,
FUN-22, FUN-23, FUN-24). Small on purpose (one or two pages each).

  sign-lo.pdf          LibreOffice Writer export (tagged)       — writes "\\n>>" dict closes
  sign-lo-pdfa.pdf     LibreOffice PDF/A-2b export              — same shape + XMP / OutputIntent
  sign-rl.pdf          ReportLab canvas                         — "<<\\n\\n/Key …\\n>>" dicts
  sign-form.pdf        ReportLab AcroForm (text, checkbox, radio, choice) — /Fields [ 7 0 R … ]
  sign-signed.pdf      sign-rl.pdf signed by pyHanko (self-signed "Fixture Signer")
  sign-signed-xstm.pdf sign-form.pdf saved with object streams (xref STREAM), then pyHanko-signed
  enc-rc4-40.pdf       RC4 40-bit  (R2) user "user123" / owner "owner456"
  enc-rc4-128.pdf      RC4 128-bit (R3) user "user123" / owner "owner456"
  enc-aes128.pdf       AES-128     (R4) user "user123" / owner "owner456"
  enc-aes256.pdf       AES-256     (R6) user "user123" / owner "owner456"
  enc-owner-only.pdf   AES-128 (R4), no open password, owner "owner456", no copy / no modify

Needs: soffice (LibreOffice), python-docx, reportlab, pikepdf, pyhanko, openssl.
Run:   python3 tools/render-parity/make-sigsec-fixtures.py
"""
import os
import subprocess
import sys
import tempfile

import docx
import pikepdf
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
TEXT = ('Quarterly revenue grew across all regions while operating costs held steady. '
        'The board approved the capital plan for the coming fiscal year.')


def W(name):
    return os.path.join(OUT, name)


def soffice(src, outdir, pdfa=False):
    # LibreOffice 7.3 ignores JSON filter options, so the export options live in a
    # throwaway profile's registry (SelectPdfVersion 2 = PDF/A-2b).
    profile = tempfile.mkdtemp(prefix='lo-profile-')
    os.makedirs(os.path.join(profile, 'user'))
    opts = {'UseTaggedPDF': 'true', 'ExportBookmarks': 'true'}
    if pdfa:
        opts['SelectPdfVersion'] = '2'
    items = ''.join(
        f'<item oor:path="/org.openoffice.Office.Common/Filter/PDF/Export"><prop oor:name="{k}" oor:op="fuse">'
        f'<value>{v}</value></prop></item>' for k, v in opts.items())
    with open(os.path.join(profile, 'user', 'registrymodifications.xcu'), 'w') as fh:
        fh.write('<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" '
                 'xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
                 + items + '</oor:items>\n')
    subprocess.run(['soffice', f'-env:UserInstallation=file://{profile}', '--headless',
                    '--convert-to', 'pdf:writer_pdf_Export', '--outdir', outdir, src],
                   check=True, capture_output=True, timeout=240)


def libreoffice(tmp):
    d = docx.Document()
    d.add_heading('Signing fixture report', 0)
    for i in range(1, 4):
        d.add_heading(f'{i}. Section {i}', 1)
        d.add_paragraph(TEXT + f' Reference ACC-{1000 + i}.')
    src = os.path.join(tmp, 'lo.docx')
    d.save(src)
    soffice(src, tmp)
    os.replace(os.path.join(tmp, 'lo.pdf'), W('sign-lo.pdf'))
    soffice(src, tmp, pdfa=True)
    os.replace(os.path.join(tmp, 'lo.pdf'), W('sign-lo-pdfa.pdf'))


def reportlab():
    c = canvas.Canvas(W('sign-rl.pdf'), pagesize=letter)
    c.setTitle('ReportLab fixture')
    c.setFont('Helvetica-Bold', 16)
    c.drawString(72, 720, 'ReportLab signing fixture')
    c.setFont('Helvetica', 11)
    c.drawString(72, 690, TEXT[:80])
    c.showPage()
    c.drawString(72, 720, 'Page two of the ReportLab fixture.')
    c.save()

    c = canvas.Canvas(W('sign-form.pdf'), pagesize=letter)
    c.setTitle('Form fixture')
    f = c.acroForm
    c.setFont('Helvetica', 11)
    y = 680
    for name in ('full_name', 'address'):
        c.drawString(72, y + 4, name + ':')
        f.textfield(name=name, x=200, y=y, width=300, height=20, borderWidth=1, value='')
        y -= 40
    c.drawString(72, y + 4, 'Resident?')
    f.checkbox(name='resident', x=200, y=y, size=16, checked=False)
    y -= 40
    for i, v in enumerate(['car', 'van']):
        f.radio(name='vehicle', value=v, x=200 + i * 80, y=y, size=14, selected=(i == 0))
    y -= 40
    f.choice(name='zone', options=['A', 'B', 'C'], value='A', x=200, y=y, width=100, height=20)
    c.drawString(72, 120, 'Form signing fixture')
    c.save()


def pyhanko_sign(src, dst, tmp):
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import signers
    key, cert = os.path.join(tmp, 'k.pem'), os.path.join(tmp, 'c.pem')
    if not os.path.exists(key):
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', cert,
                        '-days', '3650', '-nodes', '-subj', '/CN=Fixture Signer'], check=True, capture_output=True)
    s = signers.SimpleSigner.load(key, cert)
    with open(src, 'rb') as inf:
        w = IncrementalPdfFileWriter(inf, strict=False)
        with open(dst, 'wb') as out:
            signers.sign_pdf(w, signers.PdfSignatureMetadata(field_name='Sig1'), signer=s, output=out)


def encrypted():
    src = pikepdf.open(W('sign-lo.pdf'))
    E = pikepdf.Encryption
    src.save(W('enc-rc4-40.pdf'), encryption=E(user='user123', owner='owner456', R=2, aes=False, metadata=False))
    src.save(W('enc-rc4-128.pdf'), encryption=E(user='user123', owner='owner456', R=3, aes=False, metadata=False))
    src.save(W('enc-aes128.pdf'), encryption=E(user='user123', owner='owner456', R=4, aes=True))
    src.save(W('enc-aes256.pdf'), encryption=E(user='user123', owner='owner456', R=6, aes=True))
    src.save(W('enc-owner-only.pdf'), encryption=E(user='', owner='owner456', R=4, aes=True,
             allow=pikepdf.Permissions(extract=False, modify_other=False, print_lowres=True)))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        libreoffice(tmp)
        reportlab()
        pyhanko_sign(W('sign-rl.pdf'), W('sign-signed.pdf'), tmp)
        xstm = os.path.join(tmp, 'xstm.pdf')
        pikepdf.open(W('sign-form.pdf')).save(xstm, object_stream_mode=pikepdf.ObjectStreamMode.generate)
        pyhanko_sign(xstm, W('sign-signed-xstm.pdf'), tmp)
        encrypted()
    print('wrote sign-*.pdf and enc-*.pdf to', OUT)


if __name__ == '__main__':
    sys.exit(main())
