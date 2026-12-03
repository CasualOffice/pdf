// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Single source of truth for search / answer-engine metadata. Used by the page
// (visible FAQ) AND by the build (JSON-LD, sitemap, llms.txt), so structured data
// always matches what a visitor can read — a requirement for FAQ rich results
// and the main thing generative engines reward. Every statement must be true of
// the shipped product (see CLAUDE.md status).

/** Public URL of THIS site (trailing slash); the deploy passes `SITE_URL`.
 *  Used for canonical, og:url/og:image, sitemap.xml, robots.txt and llms.txt. */
export const DEFAULT_SITE_URL = 'https://pdf.casualoffice.org/';

export const EDITOR_URL = 'https://pdf.casualoffice.org/app/';
export const REPO_URL = 'https://github.com/CasualOffice/pdf';
/** Desktop app downloads (draft releases stay hidden until published). */
export const RELEASES_URL = `${REPO_URL}/releases/latest`;

export const TITLE = 'Casual PDF: free, open-source PDF editor. Edit, sign and redact without uploading';
export const DESCRIPTION =
  'Edit, sign, redact, OCR, split, compress and convert PDFs in your browser or desktop app without uploading them. Verifiable digital signatures, true redaction, real-time co-editing. Free and open source (Apache-2.0).';

/** The CasualOffice family (footer). */
export const SISTERS = [
  { name: 'OpenSeal: e-signatures', url: 'https://seal.casualoffice.org/' },
  { name: 'OpenCanvas: workspace', url: 'https://canvas.casualoffice.org/' },
  { name: 'OpenCalc: spreadsheets', url: 'https://calc.casualoffice.org/' },
];

export const KEYWORDS = [
  'PDF editor',
  'free PDF editor',
  'open source PDF editor',
  'edit PDF online without uploading',
  'offline PDF editor',
  'private PDF editor',
  'sign PDF',
  'digital signature PDF',
  'verify PDF signature',
  'redact PDF',
  'PDF redaction',
  'OCR PDF',
  'make scanned PDF searchable',
  'convert scanned PDF to editable',
  'extract tables from PDF to CSV',
  'PDF table to Markdown',
  'convert photo of document to PDF text',
  'annotate PDF',
  'fill PDF forms',
  'create fillable PDF form',
  'merge PDF',
  'split PDF',
  'compress PDF',
  'PDF to JPG',
  'images to PDF',
  'scan to PDF',
  'scan documents with camera',
  'compare PDF',
  'unlock PDF',
  'Bates numbering',
  'add page numbers to PDF',
  'N-up PDF',
  'PDF booklet',
  'remove blank pages PDF',
  'PDF attachments',
  'PDF watermark',
  'password protect PDF',
  'collaborative PDF editing',
  'PDF SDK React',
  'Acrobat alternative',
];

export const FEATURES = [
  'Annotate: highlight, underline, strikeout, freehand ink with an eraser, notes, text boxes, callouts, images',
  'Shapes: line, arrow, rectangle, ellipse, polyline, polygon and cloud, with fill and dashed or cloudy borders',
  'Stamps: standard business stamps, dynamic name-and-date stamps, and custom image stamps',
  'Measure distance, perimeter and area at a set scale',
  'Threaded comments with replies, resolve and mentions',
  'Fill interactive PDF forms (AcroForm)',
  'Prepare a form: auto-detect fields on a flat PDF, or add text, checkbox, radio, dropdown, list, date, signature and reset-button fields',
  'Visible signatures and certified PKCS#7 digital signatures, with your own .p12/.pfx certificate',
  'Built-in signature verifier (document integrity, signature validity, signer certificate)',
  'True redaction: marked text is removed from the file, not just covered',
  'On-device OCR (PaddleOCR) that adds a searchable text layer to scanned PDFs',
  'Convert scanned PDFs and document photos into editable, born-digital PDFs: pages straightened, turned upright and ordered; text re-typeset with real wrapping; tables, lists, headings, signatures and logos kept',
  'Scan to PDF: capture pages with the camera or photos, automatic edge detection, perspective correction, document / grayscale / black & white filters, optional OCR',
  'Organize pages: reorder, rotate, delete, extract, insert/merge PDFs',
  'Tools hub: split (ranges, bookmarks, file size, pages in half), compress, PDF to JPG/PNG, images to PDF, rotate, crop, flatten, properties & metadata clean-up, compare two PDFs',
  'Page tools: page numbers, N-up, booklet imposition, resize pages, remove blank pages, alternate & mix, attachments',
  'Watermarks, headers and footers, Bates numbering',
  'AES-256 password protection and permission restrictions; unlock PDFs you have the password for',
  'Real-time co-editing with presence, cursors and suggestions',
  'Ask AI over the document with page citations (desktop app or a collaboration server)',
  'Web app, desktop app (Tauri, offline) and React SDK (@casualoffice/pdf)',
];

export type Faq = { q: string; a: string };

export const FAQ: Faq[] = [
  {
    q: 'Does Casual PDF upload my files?',
    a: 'No. Opening, editing, signing, redacting and OCR all run on your device: in the browser through WebAssembly, or natively in the desktop app. Data only leaves your device if you start a co-editing session (annotations and comments sync through a collaboration server), use Ask AI, which runs on a local model in the desktop app or on a server your team configures, or use Office conversion on the web, which goes to a conversion server you host yourself.',
  },
  {
    q: 'Is Casual PDF free?',
    a: 'Yes. The editor is free to use with no account, and the source code is open under the Apache-2.0 license.',
  },
  {
    q: 'Can I sign a PDF with a real digital signature?',
    a: 'Yes. Casual PDF adds a standard PKCS#7 digital signature as an incremental update, using your own certificate (.p12 or .pfx, read locally and never uploaded) or a generated self-signed one. You can also place a drawn or typed visible signature.',
  },
  {
    q: 'How do I check whether a signed PDF has been changed?',
    a: 'Open it in Casual PDF and click the signature badge. The built-in verifier checks that the document is intact since signing, that the signature is cryptographically valid, and shows who the certificate was issued to. It says plainly when a certificate is self-signed.',
  },
  {
    q: 'Is the redaction real, or just a black box?',
    a: 'Real. Casual PDF deletes the marked characters from the page content, so they are not in the file you download, and keeps the rest of the page as selectable text. If it cannot prove a region is clean, it flattens that page to an image instead of leaving the text behind.',
  },
  {
    q: 'Can it make a scanned PDF searchable?',
    a: 'Yes, and more. When you open a scanned document the editor offers to recognise its text, on your device. Make searchable adds an invisible text layer so the page looks the same; Convert to editable recreates it as a real digital document (upright, straightened pages, re-flowed text, tables and lists, signatures and logos as pictures), or keeps the scan\'s look with its words turned into editable text.',
  },
  {
    q: 'Can I scan paper documents with my phone or webcam?',
    a: 'Yes. Scan to PDF uses your camera (the rear camera on phones) or photos you pick. It finds each page’s edges, straightens the perspective, cleans up shadows, and builds a PDF, optionally with a searchable text layer. You can fix the corners by hand, reorder, retake or delete pages. Photos never leave your device.',
  },
  {
    q: 'Can I edit the existing text in a PDF?',
    a: 'For quick fixes, yes: you can change a line of text in place, keeping a matching typeface where one is available. It does not reflow whole paragraphs the way a word processor would.',
  },
  {
    q: 'Can I edit the images in a PDF?',
    a: 'Yes. Choose Edit images and click a picture: drag it to move it, drag a corner to resize it, or crop, rotate, flip, replace it with another PNG or JPEG, or delete it. Extract image saves the picture as its original file. A picture that is part of a grouped graphic is marked as locked, and the editor tells you why.',
  },
  {
    q: 'Can it split, merge, compress or convert PDFs?',
    a: 'Yes. The Tools hub splits a PDF by ranges, every N pages or one file per page; merges another PDF in; compresses at three levels; saves pages as JPG or PNG and turns images into a PDF; and rotates, crops, flattens, compares, protects and unlocks. Every tool runs on your device. Word, Excel and PowerPoint to PDF, PDF to Word and PowerPoint, PDF/A conversion and PDF/A or accessibility validation need either the desktop app, which uses LibreOffice on your computer, or a conversion server you host yourself (one docker compose command). PDF to Excel runs in the editor.',
  },
  {
    q: 'Is Casual PDF an Acrobat alternative?',
    a: 'For everyday PDF work, yes: reading, annotating, comments, filling and creating forms, digital signatures and verification, redaction, OCR, page organisation, compression and conversion to images. It does not convert to or from Word, Excel or PowerPoint, and its text editing is for quick fixes rather than reflowing paragraphs.',
  },
  {
    q: 'Does it work offline?',
    a: 'The desktop app works fully offline. The web editor processes files locally too; OCR models are downloaded once and then cached.',
  },
  {
    q: 'Can I embed the editor in my own app?',
    a: 'Yes. The editor is a React component, @casualoffice/pdf, with signing, verification, redaction and OCR available as separate entry points.',
  },
];
