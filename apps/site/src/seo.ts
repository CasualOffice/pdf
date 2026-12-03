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

// Home page: title ≤ 60 and description ≤ 155 characters (apps/site/test).
export const TITLE = 'Casual PDF: free PDF editor that never uploads your files';
export const DESCRIPTION =
  'Edit, sign, redact, OCR, split and compress PDFs in your browser or desktop app. Files stay on your device. Free and open source (Apache-2.0).';

/** The one sentence about Office / PDF/A conversion, used on every page that mentions it. */
export const CONVERSION =
  'PDF to Excel runs on your device. Word, Excel and PowerPoint to PDF, PDF to Word or PowerPoint, and PDF/A conversion and validation need the desktop app (it uses LibreOffice on your computer) or a conversion server you host yourself. The public web editor never sends your files to anyone else’s server.';

/** Co-editing needs a server; said the same way everywhere. */
export const COLLAB =
  'Real-time co-editing needs a collaboration server that you or your team runs. The public web editor has none, so it works solo.';

/** Honest limits: the home page box and llms.txt (single source). */
export const LIMITS: { head: string; text: string }[] = [
  {
    head: 'Text editing is for quick fixes.',
    text: 'It changes one line at a time and does not reflow paragraphs; PDF is not a word-processor format. It keeps the document’s own font when that font is embedded and has the letters you type; otherwise it uses a matching font (Arial, Times, Calibri…) and the editor tells you which.',
  },
  {
    head: 'Office and PDF/A conversion need a converter.',
    text: CONVERSION,
  },
  {
    head: 'Co-editing and signature requests need a server.',
    text: `${COLLAB} Requesting signatures works inside a co-editing session; nothing is emailed.`,
  },
  {
    head: 'Self-signed signatures say so.',
    text: 'They are cryptographically valid, but no authority vouches for the name. Use your own certificate for a trusted identity.',
  },
  {
    head: 'Restrict permissions is not a lock.',
    text: 'It limits printing, copying and editing in compliant readers; use Protect with password to stop someone opening the file.',
  },
  {
    head: 'Ask AI is not in the public web editor.',
    text: 'It needs the desktop app’s local model or a collaboration server your team configures.',
  },
];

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
  'PDF to Excel',
  'PDF to Word',
  'Word to PDF',
  'PDF to PDF/A',
  'batch PDF processing',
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
  'Extract tables from digital or scanned PDFs as CSV or Markdown; PDF to Excel on your device',
  'Batch processing: run a tool, or an Action of up to five steps, on many PDFs at once',
  'Office and PDF/A conversion (Word, Excel, PowerPoint to and from PDF; PDF/A conversion and validation) through the desktop app or a self-hosted conversion server',
  'Scan to PDF: capture pages with the camera or photos, automatic edge detection, perspective correction, document / grayscale / black & white filters, optional OCR',
  'Organize pages: reorder, rotate, delete, extract, insert/merge PDFs',
  'Tools hub: split (ranges, bookmarks, file size, pages in half), compress, PDF to JPG/PNG, images to PDF, rotate, crop, flatten, properties & metadata clean-up, compare two PDFs',
  'Page tools: page numbers, N-up, booklet imposition, resize pages, remove blank pages, alternate & mix, attachments',
  'Watermarks, headers and footers, Bates numbering',
  'AES-256 password protection and permission restrictions; unlock PDFs you have the password for',
  'Real-time co-editing with presence, cursors and suggestions (needs a collaboration server you run)',
  'Ask AI over the document with page citations (desktop app or a collaboration server)',
  'Web app, desktop app (Tauri, offline) and React SDK (@casualoffice/pdf)',
];

export type Faq = { q: string; a: string };

export const FAQ: Faq[] = [
  {
    q: 'Does Casual PDF upload my files?',
    a: 'No. Opening, editing, signing, redacting and OCR all run on your device: in the browser through WebAssembly, or natively in the desktop app. Data only leaves your device if you start a co-editing session (annotations and comments sync through a collaboration server you run), use Ask AI (a local model in the desktop app, or a server your team configures), or send a file to a conversion server you host yourself. The website and the web editor count page views with Cloudflare Web Analytics, which sets no cookies and never sees your files.',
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
    a: 'Yes, and more. When you open a scanned document the editor offers to recognize its text, on your device. Make searchable adds an invisible text layer so the page looks the same; Convert to editable recreates it as a real digital document (upright, straightened pages, re-flowed text, tables and lists, signatures and logos as pictures), or keeps the scan\'s look with its words turned into editable text.',
  },
  {
    q: 'Can I scan paper documents with my phone or webcam?',
    a: 'Yes. Scan to PDF uses your camera (the rear camera on phones) or photos you pick. It finds each page’s edges, straightens the perspective, cleans up shadows, and builds a PDF, optionally with a searchable text layer. You can fix the corners by hand, reorder, retake or delete pages. Photos never leave your device.',
  },
  {
    q: 'Can I edit the existing text in a PDF?',
    a: 'For quick fixes, yes: you can change a line of text in place. Casual PDF keeps the document’s own font when it is embedded and has the letters you type; otherwise it uses a matching font and tells you. It does not reflow whole paragraphs the way a word processor would.',
  },
  {
    q: 'Can I edit the images in a PDF?',
    a: 'Yes. Choose Edit images and click a picture: drag it to move it, drag a corner to resize it, or crop, rotate, flip, replace it with another PNG or JPEG, or delete it. Extract image saves the picture as its original file. A picture that is part of a grouped graphic is marked as locked, and the editor tells you why.',
  },
  {
    q: 'Can it split, merge, compress or convert PDFs?',
    a: `Yes. The All tools panel splits a PDF by ranges, every N pages or one file per page; merges PDFs; compresses at three levels; saves pages as JPG or PNG and turns images into a PDF; extracts tables; and rotates, crops, flattens, compares, protects and unlocks. These run on your device. ${CONVERSION}`,
  },
  {
    q: 'Is Casual PDF an Acrobat alternative?',
    a: 'For everyday PDF work, yes: reading, annotating, comments, filling and creating forms, digital signatures and verification, redaction, OCR, page organization, compression, PDF to images and PDF to Excel. Word and PowerPoint conversion needs the desktop app or your own conversion server, and text editing is for quick fixes rather than reflowing paragraphs.',
  },
  {
    q: 'Can I edit a PDF with other people?',
    a: `Yes, with a collaboration server. ${COLLAB} In a session, annotations, comments and suggestions sync live, and roles (view, comment, edit) are checked by the server.`,
  },
  {
    q: 'Does it work offline?',
    a: 'The desktop app works fully offline. The web editor processes files locally too; OCR models are downloaded once and then cached.',
  },
  {
    q: 'Can I embed the editor in my own app?',
    a: 'Yes. The editor is a React component, @casualoffice/pdf, with signing, verification, redaction, OCR and the tools as separate entry points. It is not on npm yet: build it from the repository (or install a packed tarball) until the first npm release.',
  },
];
