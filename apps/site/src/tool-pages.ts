// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// One SEO landing page per shipped tool (ilovepdf.com/split_pdf style), prerendered
// to /<slug>/index.html by scripts/prerender.mjs. Single source for the visible page
// AND its structured data (HowTo, FAQPage, BreadcrumbList), sitemap.xml, llms.txt and
// the /tools/ index — so what a crawler reads is what a visitor reads.
//
// Rules: every claim is true of the shipped product (CLAUDE.md status + the tool's
// panel in apps/web/src/tools/); limits are stated, not hidden. `deeplink` is an id
// from apps/web/src/deeplink.ts — the CTA opens the editor straight in that tool
// (`/app/?tool=<id>`; tools/render-parity/verify-tool-deeplinks.mjs proves each).
// `title` ≤ 60 and `description` ≤ 155 characters, unique per page (apps/site/test).

export type ToolCategory = 'edit' | 'sign' | 'organize' | 'convert' | 'optimize';

/** The small family-style drawing on the page (illus.css `.il-tool[data-fx]`). */
export type Illus =
  | 'split' | 'compress' | 'to-image' | 'compare'
  | 'edit' | 'annotate' | 'fill' | 'form' | 'watermark' | 'numbers' | 'crop' | 'flatten' | 'attach'
  | 'sign' | 'redact' | 'lock' | 'unlock' | 'clean'
  | 'merge' | 'organize' | 'rotate' | 'blank' | 'mix' | 'nup' | 'booklet' | 'resize'
  | 'from-image' | 'scan' | 'ocr'
  | 'excel' | 'tables' | 'editable' | 'to-word' | 'from-office' | 'pdfa' | 'validate' | 'batch';

export interface ToolPage {
  slug: string;
  deeplink: string;
  /** Short name, as people search it ("Split PDF"). */
  name: string;
  category: ToolCategory;
  /** Lucide icon name (resolved in ToolPage.tsx). */
  icon: string;
  title: string;
  description: string;
  /** One line under the name on cards and the /tools/ index. */
  card: string;
  pitch: string;
  /** "How to … in 3 steps": the task in the How-to heading, then three steps. */
  howTo: string;
  steps: [string, string][];
  /** What the tool can do (bullets). */
  can: string[];
  limits: string[];
  faq: { q: string; a: string }[];
  related: string[];
  illus: Illus;
  /** Where the work happens. `converter` = the desktop app (LibreOffice on the user's
   *  computer) or a conversion server they host; the page says so up front and the
   *  privacy card changes accordingly. Default `device`. */
  runsOn?: 'device' | 'converter';
}

export const CATEGORIES: { id: ToolCategory; label: string; blurb: string }[] = [
  { id: 'edit', label: 'Edit & annotate', blurb: 'Change text, mark up, fill and build forms, stamp and number pages.' },
  { id: 'sign', label: 'Sign, redact & protect', blurb: 'Digital signatures, true redaction, passwords and clean-up.' },
  { id: 'organize', label: 'Organize pages', blurb: 'Merge, split, reorder, rotate and lay out pages for print.' },
  { id: 'convert', label: 'Convert & scan', blurb: 'PDF to images, Excel and Word and back, tables, camera scans and OCR.' },
  { id: 'optimize', label: 'Optimize & batch', blurb: 'Make files smaller, and run tools on many files at once.' },
];

/** Office / PDF/A conversion: the requirement, said the same way on every page that needs it. */
const CONVERTER =
  'This conversion needs a converter: the Casual PDF desktop app (it uses LibreOffice on your computer) or a conversion server you host yourself. The public web editor has neither, and it never sends your file to anyone else’s server.';

export const TOOL_PAGES: ToolPage[] = [
  // ── Edit & annotate ────────────────────────────────────────────────────────
  {
    slug: 'edit-pdf',
    deeplink: 'edit-text',
    name: 'Edit PDF',
    category: 'edit',
    icon: 'Type',
    title: 'Edit PDF free: text, images, links and pages | Casual PDF',
    description: 'Add text and images, fix a line of existing text, move or replace pictures, add links, sign and reorder pages. A free PDF editor that runs on your device.',
    card: 'Add text and images, fix text, move pictures, add links.',
    pitch:
      'Casual PDF is a full PDF editor in your browser. Add text boxes and images, fix a typo or a figure in the existing text, move, crop or replace the pictures already in the file, turn words into links, and reorder, rotate or delete pages. Highlight, comment and sign in the same window. The file is edited on your device and never uploaded.',
    howTo: 'edit a PDF',
    steps: [
      ['Open your PDF', 'Choose the file or drop it on the editor. It opens with Edit text on, ready to change a line.'],
      ['Make your changes', 'Click a line to retype it, switch to Edit images to move or replace a picture, or pick Add text, Image, Link or Organize pages from the All tools panel.'],
      ['Download', 'Save the edited PDF. Undo steps back through every change before you do.'],
    ],
    can: [
      'Fix a line of existing text in place, in Latin, Cyrillic, Greek and CJK scripts',
      'Add text boxes, images, shapes, stamps and signatures',
      'Move, resize, crop, rotate, flip, replace or delete the pictures already in the PDF',
      'Add links to web pages, pages in the file or email addresses; edit the bookmark outline',
      'Reorder, rotate, delete and insert pages; undo and redo every change',
    ],
    limits: [
      'Existing text is edited one line at a time. Paragraphs do not reflow the way they would in a word processor.',
      'The document’s own font is kept when it is embedded and has the letters you type. Otherwise a matching font is used (Arial, Times, Calibri, Cambria, Courier and about 30 web fonts), and the editor tells you.',
      'Editing is not a way to remove sensitive text. Use Redact PDF for that.',
    ],
    faq: [
      { q: 'Can I edit the existing text in a PDF for free?', a: 'Yes. Click a line of text and retype it. It is free, needs no account, and runs on your device.' },
      { q: 'Will the font change when I edit?', a: 'Not when the document embeds the full font and it has the letters you type. If it does not, Casual PDF uses a font with the same metrics where one exists (Arial, Helvetica, Times, Calibri, Cambria, Courier, about 30 Google Fonts) and tells you which.' },
      { q: 'Does editing reflow the paragraph?', a: 'No. Casual PDF changes one line at a time: typos, names, dates, numbers. For a rewrite, edit the source document and make a new PDF.' },
      { q: 'Can I change the pictures in a PDF?', a: 'Yes. Choose Edit images, click a picture and drag it, resize it from a corner, crop, rotate, flip, replace it with a PNG or JPEG, or delete it.' },
      { q: 'Is my PDF uploaded?', a: 'No. The text is changed by the PDFium engine running in your browser (or in the desktop app), and the edited file is built in memory on your device.' },
    ],
    related: ['annotate-pdf', 'redact-pdf', 'fill-pdf-form', 'sign-pdf'],
    illus: 'edit',
  },
  {
    slug: 'annotate-pdf',
    deeplink: 'annotate',
    name: 'Annotate PDF',
    category: 'edit',
    icon: 'Highlighter',
    title: 'Annotate PDF: highlight & comment, free | Casual PDF',
    description: 'Highlight, underline, draw, add notes, shapes and stamps, and discuss in threaded comments. Free PDF annotator that runs on your device, no upload.',
    card: 'Highlight, draw, add notes, shapes, stamps and comments.',
    pitch:
      'Mark up a PDF the way you would on paper, then keep the discussion next to it. Highlight and strike out text, draw freehand, add text boxes, callouts, shapes and stamps, measure distances, and reply to comments in threads. The marks are standard PDF annotations, so they show up in Acrobat, Preview and browsers.',
    howTo: 'annotate a PDF',
    steps: [
      ['Open your PDF', 'It opens with the Highlight tool ready and the comments panel showing.'],
      ['Mark it up', 'Select text to highlight it, or pick Draw, Note, Text box, Shapes or Stamps from the tool bar.'],
      ['Download', 'Save the annotated PDF. The annotations stay editable in any PDF reader.'],
    ],
    can: [
      'Highlight, underline, strikeout and squiggly underline',
      'Freehand ink with an eraser, text boxes, callouts and sticky notes',
      'Lines, arrows, rectangles, ellipses, polygons and clouds',
      'Business stamps, name-and-date stamps and your own image stamps',
      'Threaded comments with replies, resolve and @mentions; measure distance and area',
    ],
    limits: [
      'Comments sync between people only in a co-editing session, which needs a collaboration server.',
      'Highlighting a scanned page needs its text recognised first (OCR PDF).',
    ],
    faq: [
      { q: 'Can other PDF readers see my annotations?', a: 'Yes. Casual PDF writes standard PDF annotations, so Acrobat, Preview, Chrome and other readers show them, and they can still be edited.' },
      { q: 'Can I reply to comments?', a: 'Yes. Comments are threaded: reply, @mention someone, and resolve or reopen a thread.' },
      { q: 'Is the PDF annotator free?', a: 'Yes. Every annotation tool is free, with no account and no limit on pages or files. The code is open source (Apache-2.0).' },
      { q: 'Is my PDF uploaded?', a: 'No. Highlights, drawings and comments are written into the file on your device. They only leave it if you join a co-editing session on a server you run.' },
    ],
    related: ['edit-pdf', 'fill-pdf-form', 'flatten-pdf', 'compare-pdf'],
    illus: 'annotate',
  },
  {
    slug: 'fill-pdf-form',
    deeplink: 'fill-form',
    name: 'Fill PDF form',
    category: 'edit',
    icon: 'TextCursorInput',
    title: 'Fill PDF forms online free, no upload | Casual PDF',
    description: 'Type into the fields of a fillable PDF form, tick boxes and pick options, then save it with your answers. Free, private, runs in your browser.',
    card: 'Type into fillable fields and save your answers.',
    pitch:
      'Open a fillable PDF form and type straight into its fields: text, checkboxes, radio buttons and dropdowns. Your answers are saved into the PDF when you download it, so the recipient sees them in any reader. Nothing is sent anywhere while you fill it in.',
    howTo: 'fill in a PDF form',
    steps: [
      ['Open the form', 'Choose the PDF form. Its fields become editable on the page.'],
      ['Fill in the fields', 'Click a field and type, tick checkboxes and choose options. Tab moves to the next field.'],
      ['Download', 'Save the PDF with your answers. Add a signature first if the form asks for one.'],
    ],
    can: [
      'Text, checkbox, radio button, dropdown and list fields',
      'Answers saved into the PDF itself',
      'Sign the filled form with a visible or digital signature',
      'Lock the answers with Flatten PDF before sending',
    ],
    limits: [
      'It fills interactive (AcroForm) fields. A flat PDF has no fields to fill: add them with Create PDF form, or type on it with a text box.',
    ],
    faq: [
      { q: 'My PDF has no fields. Can I still fill it in?', a: 'Yes. Use Create PDF form to detect or add fields, or place a text box anywhere on the page and type.' },
      { q: 'Will the person I send it to see my answers?', a: 'Yes. The values are saved in the PDF’s form fields, which every PDF reader shows.' },
      { q: 'Can I stop the answers being changed?', a: 'Flatten the form (Flatten PDF) before you send it. The answers become part of the page.' },
      { q: 'Is my form uploaded?', a: 'No. What you type stays in the browser tab until you download the filled form; nothing is sent anywhere.' },
    ],
    related: ['create-pdf-form', 'sign-pdf', 'flatten-pdf', 'edit-pdf'],
    illus: 'fill',
  },
  {
    slug: 'create-pdf-form',
    deeplink: 'prepare-form',
    name: 'Create PDF form',
    category: 'edit',
    icon: 'ListChecks',
    title: 'Create a fillable PDF form free | Casual PDF',
    description: 'Turn a flat PDF into a fillable form: auto-detect fields or add text, checkbox, radio, dropdown, date and signature fields. Free and on your device.',
    card: 'Turn a flat PDF into a fillable form.',
    pitch:
      'Make any PDF fillable. Casual PDF can find the blanks, boxes and lines on a flat form and turn them into fields for you, or you can draw each field yourself: text, checkbox, radio group, dropdown, list, date, signature and reset button. The result is a standard AcroForm that works in Acrobat, Preview and browsers.',
    howTo: 'create a fillable PDF form',
    steps: [
      ['Open your PDF', 'It opens in Prepare a form with the field types ready.'],
      ['Add the fields', 'Run auto-detect to find fields on the page, or pick a field type and drag it where it goes. Name it and set options.'],
      ['Download', 'Save the fillable PDF and send it. Anyone can fill it in with a normal PDF reader.'],
    ],
    can: [
      'Auto-detect fields on a flat (scanned or printed) form',
      'Text, checkbox, radio, dropdown, list, date, signature and reset-button fields',
      'Move, resize, rename and set options for each field',
      'Standard AcroForm output that other readers can fill',
    ],
    limits: [
      'Auto-detection is a starting point: check each field it finds, especially on scans.',
      'Calculated fields and form scripts are not authored.',
    ],
    faq: [
      { q: 'Can Casual PDF find the fields for me?', a: 'Yes. Auto-detect looks for the lines, boxes and blanks on a flat form and adds fields there. You can then adjust, rename or delete them.' },
      { q: 'Will the form work in Adobe Acrobat?', a: 'Yes. Fields are standard AcroForm fields, which Acrobat, Preview, Chrome and other readers can fill in.' },
      { q: 'Can I add a signature field?', a: 'Yes. Signature is one of the field types, alongside text, checkbox, radio, dropdown, list, date and reset button.' },
      { q: 'Is it free?', a: 'Yes, including auto-detection and every field type. There is no account, and the forms you make carry no watermark.' },
    ],
    related: ['fill-pdf-form', 'sign-pdf', 'flatten-pdf', 'edit-pdf'],
    illus: 'form',
  },
  {
    slug: 'watermark-pdf',
    deeplink: 'watermark',
    name: 'Watermark PDF',
    category: 'edit',
    icon: 'Stamp',
    title: 'Add a watermark to PDF free, private | Casual PDF',
    description: 'Stamp DRAFT or CONFIDENTIAL across every page, add headers and footers, or Bates-number a set of documents. Free, in your browser, no upload.',
    card: 'Text watermarks, headers, footers and Bates numbers.',
    pitch:
      'Put a diagonal text watermark like DRAFT or CONFIDENTIAL on every page, with your choice of opacity, angle, size and colour. The same dialog adds headers and footers with page and date variables, and Bates numbers for legal document sets. It runs on your device.',
    howTo: 'add a watermark to a PDF',
    steps: [
      ['Open your PDF', 'The Watermark & numbering dialog opens as soon as the file is ready.'],
      ['Set the watermark', 'Type the text and choose opacity, rotation, size and colour, or switch to Header & footer or Bates.'],
      ['Apply and download', 'Apply it to every page, check the result and download. Undo removes it.'],
    ],
    can: [
      'Text watermark with opacity, rotation, size and colour',
      'Headers and footers in left, centre and right slots, with {page}, {pages} and {date}',
      'Bates numbering with prefix, digits and position',
      'Skip the first page for headers and footers; correct placement on rotated pages',
    ],
    limits: [
      'Watermarks are text. For an image watermark, place an image stamp on each page.',
      'Adding a watermark rewrites the file, so an existing digital signature becomes invalid.',
    ],
    faq: [
      { q: 'Can I watermark every page at once?', a: 'Yes. The watermark goes on every page in one step, and Undo removes it again.' },
      { q: 'Can I add Bates numbers?', a: 'Yes. The Bates tab adds sequential numbers with a prefix, a fixed number of digits and a corner of your choice.' },
      { q: 'Can a watermark be removed later?', a: 'In Casual PDF, Undo removes it until you download. In the downloaded file it is page content, so it is not a security measure on its own.' },
      { q: 'Is my PDF uploaded?', a: 'No. The watermark is drawn into the pages by code running in your browser, and the new file is saved straight to your device.' },
    ],
    related: ['add-page-numbers', 'protect-pdf', 'flatten-pdf', 'sign-pdf'],
    illus: 'watermark',
  },
  {
    slug: 'add-page-numbers',
    deeplink: 'page-numbers',
    name: 'Add page numbers',
    category: 'edit',
    icon: 'Hash',
    title: 'Add page numbers to PDF free, no upload | Casual PDF',
    description: 'Number PDF pages in any corner or edge, as 1, Page 1 or Page 1 of 9. Skip a cover page and mirror for facing pages. Free and private.',
    card: 'Any position and format, skip a cover, facing pages.',
    pitch:
      'Add page numbers to a PDF with the position, format and font you want. Use “Page 1 of 9” style formats or your own text, start after a cover page, number only a range, and mirror left and right for printed books. Nothing leaves your device.',
    howTo: 'add page numbers to a PDF',
    steps: [
      ['Open your PDF', 'The Page numbers tool opens with a sensible default: bottom centre.'],
      ['Choose position and format', 'Pick one of nine positions, a format, the font and size, and which pages to number.'],
      ['Apply and download', 'Check the preview, apply, and download the numbered PDF.'],
    ],
    can: [
      'Nine positions, from top left to bottom right',
      'Formats like 1, Page 1 and Page 1 of 9, or custom text',
      'Skip first pages, number a range, choose the first number',
      'Facing pages: left and right positions swap on even pages',
    ],
    limits: ['Numbers are added as page text; existing numbers in the document are not detected or replaced.'],
    faq: [
      { q: 'Can I skip the cover page?', a: 'Yes. Choose how many first pages to skip, or give a page range to number.' },
      { q: 'Can I use “Page 1 of 10”?', a: 'Yes. Pick that format, or write your own text around the number.' },
      { q: 'What about Bates numbers?', a: 'Use Watermark PDF: its Bates tab numbers a document set with a prefix and fixed digits.' },
      { q: 'Is it free and private?', a: 'Yes. It is free with no account, and the file is processed on your device, never uploaded.' },
    ],
    related: ['watermark-pdf', 'organize-pdf', 'merge-pdf', 'split-pdf'],
    illus: 'numbers',
  },
  {
    slug: 'crop-pdf',
    deeplink: 'crop',
    name: 'Crop PDF',
    category: 'edit',
    icon: 'Crop',
    title: 'Crop PDF pages free, without uploading | Casual PDF',
    description: 'Trim PDF margins or keep just one area of the page. Drag a box or type margins in mm, or auto-trim white space. Free, non-destructive, private.',
    card: 'Trim margins or keep one area of the page.',
    pitch:
      'Crop a PDF to cut away wide margins, a scanner’s dark edge or everything but the part you need. Drag a box on the preview, type margins in millimetres, or let auto-trim find the white margins. Cropping is non-destructive, so it can be undone, and it runs on your device.',
    howTo: 'crop a PDF',
    steps: [
      ['Open your PDF', 'The Crop pages tool opens with a preview of the current page.'],
      ['Choose the area', 'Drag a box on the preview, type the margins to trim, or use Auto-trim white margins.'],
      ['Apply to pages', 'Apply to all pages or a range, then download.'],
    ],
    can: [
      'Drag to select the area, or type margins in mm',
      'Auto-trim white margins',
      'All pages or a page range; rotated pages handled',
      'Non-destructive: Remove crop restores the full page',
    ],
    limits: ['Cropping hides the edges; the content is still in the file. To remove content for good, use Redact PDF.'],
    faq: [
      { q: 'Is cropping permanent?', a: 'No. It changes the visible area (the crop box), so the full page can be restored with Remove crop. That also means hidden content is still in the file.' },
      { q: 'Can I crop just one page?', a: 'Yes. Apply the crop to a page range, such as a single page.' },
      { q: 'Can it remove white margins automatically?', a: 'Yes. Auto-trim finds the white margins around the content.' },
      { q: 'Is my PDF uploaded?', a: 'No. The new crop box is written on your device; the preview is rendered locally by PDFium.' },
    ],
    related: ['resize-pdf', 'rotate-pdf', 'redact-pdf', 'n-up-pdf'],
    illus: 'crop',
  },
  {
    slug: 'flatten-pdf',
    deeplink: 'flatten',
    name: 'Flatten PDF',
    category: 'edit',
    icon: 'Layers',
    title: 'Flatten PDF forms and annotations free | Casual PDF',
    description: 'Lock filled form fields and annotations into the page so they can’t be changed or lost. Free PDF flattener that runs in your browser, no upload.',
    card: 'Lock form fields and annotations into the page.',
    pitch:
      'Flattening turns filled form fields, comments, highlights and stamps into ordinary page content. The answers can no longer be edited, and they print and display the same in every reader. Do it before you send a completed form. It all happens on your device.',
    howTo: 'flatten a PDF',
    steps: [
      ['Open your PDF', 'The Flatten tool checks what the document contains.'],
      ['Choose what to flatten', 'Form fields, annotations, or both.'],
      ['Flatten and download', 'Apply, check the result and download the flattened PDF.'],
    ],
    can: ['Flatten filled form fields', 'Flatten comments, highlights, drawings and stamps', 'Consistent printing in every reader'],
    limits: ['Flattened fields and annotations can no longer be edited in the downloaded file.', 'Flattening rewrites the file, so an existing digital signature becomes invalid; sign after flattening.'],
    faq: [
      { q: 'Why flatten a PDF?', a: 'So filled answers and annotations can’t be changed, and so they look and print the same in every PDF reader.' },
      { q: 'Can I undo flattening?', a: 'In Casual PDF, yes, until you download (Undo). The downloaded file keeps them as page content.' },
      { q: 'Should I sign before or after flattening?', a: 'After. Any change to the file, flattening included, invalidates a digital signature.' },
      { q: 'Is it free?', a: 'Yes. Flattening is free, with no account and no file-size limit set by us.' },
    ],
    related: ['fill-pdf-form', 'sign-pdf', 'annotate-pdf', 'compress-pdf'],
    illus: 'flatten',
  },
  {
    slug: 'pdf-attachments',
    deeplink: 'attachments',
    name: 'PDF attachments',
    category: 'edit',
    icon: 'Paperclip',
    title: 'View, add or remove PDF attachments free | Casual PDF',
    description: 'See the files embedded in a PDF, save them, attach new ones or delete them for good. Free and private: everything runs on your device.',
    card: 'See, save, add or delete files embedded in a PDF.',
    pitch:
      'PDFs can carry other files inside them: spreadsheets, invoices in XML, source documents. Casual PDF lists every embedded file, including ones attached to a page, lets you save them, attach new files and delete the ones you don’t want to send. Deleted files are gone from the saved PDF, not just hidden.',
    howTo: 'manage PDF attachments',
    steps: [
      ['Open your PDF', 'The Attachments tool lists every file embedded in it.'],
      ['Save, add or delete', 'Save an attachment to your device, add new files, or remove the ones you don’t need.'],
      ['Download', 'Save the updated PDF.'],
    ],
    can: ['List document-level and page attachments', 'Save any attachment', 'Attach new files', 'Delete attachments from the saved file'],
    limits: ['Attachments are not virus-scanned. Only open files from senders you trust.'],
    faq: [
      { q: 'How do I see the files attached to a PDF?', a: 'Open it in Casual PDF and use Attachments. It lists every embedded file, with the page for ones attached to a page.' },
      { q: 'Are deleted attachments really removed?', a: 'Yes. They are removed from the saved PDF, not only hidden.' },
      { q: 'Is my PDF uploaded?', a: 'No. Attachments are read out of the PDF and saved on your device; files you add are embedded locally too.' },
    ],
    related: ['remove-pdf-metadata', 'compress-pdf', 'merge-pdf', 'protect-pdf'],
    illus: 'attach',
  },

  // ── Sign, redact & protect ─────────────────────────────────────────────────
  {
    slug: 'sign-pdf',
    deeplink: 'sign',
    name: 'Sign PDF',
    category: 'sign',
    icon: 'Signature',
    title: 'Sign PDF free: e-signature & digital ID | Casual PDF',
    description: 'Draw or type your signature and place it, or certify the PDF with a verifiable PKCS#7 digital signature using your own .p12 ID. Free, no upload.',
    card: 'Visible signatures and verifiable digital signatures.',
    pitch:
      'Sign a PDF in seconds: draw or type your signature and click where it goes. When it needs to hold up, certify the document with a standard PKCS#7 digital signature, using your own .p12 or .pfx certificate (read on your device, never uploaded) or a generated one. Any later change to the file then shows as tampered, and the built-in verifier says who signed.',
    howTo: 'sign a PDF',
    steps: [
      ['Open your PDF', 'The signature dialog opens as soon as the file is ready.'],
      ['Draw or type your signature', 'Then click the page where it goes. Move or resize it until it sits right.'],
      ['Download, or certify', 'Download the signed PDF, or Certify with a digital ID for a cryptographic signature.'],
    ],
    can: [
      'Draw or type a signature and place it anywhere',
      'Certified PKCS#7 digital signatures, added as an incremental update',
      'Use your own .p12 / .pfx certificate, or a generated self-signed one',
      'Verify signatures: document intact, signature valid, who signed',
    ],
    limits: [
      'A generated certificate is self-signed: it proves the file wasn’t changed, not who you are. Use your own CA-issued ID for identity.',
      'Editing a certified PDF invalidates its signature. The editor warns before you do.',
    ],
    faq: [
      { q: 'Is a drawn signature legally binding?', a: 'In many places a simple electronic signature is accepted for everyday agreements, but rules vary by country and document type. For stronger evidence, add a certified digital signature.' },
      { q: 'What is the difference between a signature and a digital signature?', a: 'A visible signature is a picture of your signature on the page. A digital signature is cryptographic: it seals the file so any later change shows, and it names the certificate holder.' },
      { q: 'Can I use my own certificate?', a: 'Yes. Choose your .p12 or .pfx file and enter its password. It is read on your device and never uploaded.' },
      { q: 'How do I check a signed PDF?', a: 'Open it in Casual PDF and click the signature badge. The verifier checks the document is intact and the signature valid, and shows the signer’s certificate.' },
      { q: 'Is my PDF uploaded?', a: 'No. The signature and the certificate are applied on your device. A .p12 or .pfx file you choose is read in the browser and never uploaded.' },
    ],
    related: ['fill-pdf-form', 'flatten-pdf', 'protect-pdf', 'redact-pdf'],
    illus: 'sign',
  },
  {
    slug: 'redact-pdf',
    deeplink: 'redact',
    name: 'Redact PDF',
    category: 'sign',
    icon: 'EyeOff',
    title: 'Redact PDF for real, free, no upload | Casual PDF',
    description: 'Permanently remove text from a PDF, not just cover it. Mark areas, a selection or every search match, then apply. Free, on your device.',
    card: 'Remove sensitive text for real, not just black it out.',
    pitch:
      'A black box drawn over text is not redaction: the words are still in the file. Casual PDF deletes the marked characters from the page content, so they are not in the PDF you download, and keeps the rest of the page as real, selectable text. If it cannot prove a region is clean, it flattens that page to an image rather than leave anything behind.',
    howTo: 'redact a PDF',
    steps: [
      ['Open your PDF', 'It opens with the Redact tool on.'],
      ['Mark what to remove', 'Drag over areas, redact a text selection, or search and redact every match at once.'],
      ['Apply and download', 'Review the marks, apply, and download. The marked content is gone from the file.'],
    ],
    can: [
      'Character-level removal that keeps the rest of the page as text',
      'Mark by area, by text selection, or every match of a search',
      'Fails safe: pages it can’t verify are flattened, not leaked',
      'Flatten mode for images and drawings',
    ],
    limits: [
      'Pages that are flattened become images: their remaining text can’t be selected until you run OCR.',
      'Redaction rewrites the file, so existing digital signatures become invalid.',
    ],
    faq: [
      { q: 'Is the redaction permanent?', a: 'Yes. The marked characters are deleted from the page content, so they are not in the downloaded file. Copying, searching or extracting text will not find them.' },
      { q: 'Why not just draw a black box?', a: 'A box only covers the text; the words stay in the file and can be copied out. Real redaction removes them.' },
      { q: 'Can I redact every occurrence of a name?', a: 'Yes. Search for it and choose Redact all matches, then apply.' },
      { q: 'Is my PDF uploaded?', a: 'No. Redaction runs in WebAssembly on your device, and the redacted file is built in memory before you download it, so the text you removed never travels anywhere.' },
    ],
    related: ['remove-pdf-metadata', 'protect-pdf', 'sign-pdf', 'ocr-pdf'],
    illus: 'redact',
  },
  {
    slug: 'protect-pdf',
    deeplink: 'protect',
    name: 'Protect PDF',
    category: 'sign',
    icon: 'FileLock2',
    title: 'Password protect PDF free (AES-256) | Casual PDF',
    description: 'Add an open password to a PDF with AES-256 encryption, and optionally restrict printing, copying and editing. Free; the file never leaves your device.',
    card: 'AES-256 open password and permission restrictions.',
    pitch:
      'Lock a PDF so it asks for a password before it opens. Casual PDF encrypts it with AES-256 on your device, and can also restrict printing, copying and editing for people who open it. You download a protected copy, and the document open in the editor stays unlocked so you can keep working.',
    howTo: 'password protect a PDF',
    steps: [
      ['Open your PDF', 'The Protect with password tool opens.'],
      ['Set a password', 'Type it twice. Optionally restrict printing, copying, editing and form filling.'],
      ['Download the protected copy', 'It asks for the password before it opens. Keep the password safe.'],
    ],
    can: ['AES-256 encryption with an open password', 'Optional restrictions: printing, copying, editing, comments and forms', 'A separate permissions password', 'The open document stays editable'],
    limits: [
      'A lost password can’t be recovered, by us or anyone.',
      'Restrictions are honoured by compliant readers (Acrobat, Preview, Chrome); some tools ignore them. Only the open password keeps people out.',
    ],
    faq: [
      { q: 'How strong is the encryption?', a: 'AES-256, the strongest standard PDF encryption.' },
      { q: 'Can you recover a forgotten password?', a: 'No. The file is encrypted on your device and the password is never sent anywhere, so nobody can recover it.' },
      { q: 'Can I stop people printing or copying?', a: 'Yes, in readers that honour PDF permissions. It is not a guarantee: only the open password stops someone reading the file.' },
      { q: 'Is my PDF uploaded?', a: 'No. Encryption happens on your device, and the password you type is never sent anywhere.' },
    ],
    related: ['unlock-pdf', 'redact-pdf', 'remove-pdf-metadata', 'sign-pdf'],
    illus: 'lock',
  },
  {
    slug: 'unlock-pdf',
    deeplink: 'unlock',
    name: 'Unlock PDF',
    category: 'sign',
    icon: 'LockOpen',
    title: 'Unlock PDF: remove password, free | Casual PDF',
    description: 'Remove the open password from a PDF you know the password to, or lift printing and copying restrictions. Free and private, no upload.',
    card: 'Remove a known password or printing/copying limits.',
    pitch:
      'Tired of typing the password every time? Unlock a PDF you have the password for and download a copy without it. Casual PDF also removes printing, copying and editing restrictions. Everything runs on your device, so the file and the password stay with you.',
    howTo: 'unlock a PDF',
    steps: [
      ['Choose the PDF', 'Open the Unlock tool and pick the protected file. No document needs to be open.'],
      ['Enter the password', 'If the file asks for one to open, type it. Restriction-only files need none.'],
      ['Download the unlocked copy', 'Save the copy without a password or restrictions.'],
    ],
    can: ['Remove an open password you know', 'Remove printing, copying and editing restrictions', 'Works without a document open in the editor'],
    limits: ['It does not crack or guess passwords: you need the password to open the file.', 'Only remove protection from files you have the right to change.'],
    faq: [
      { q: 'Can it unlock a PDF without the password?', a: 'No. If the file needs a password to open, you have to know it. Restrictions on printing and copying can be removed without one.' },
      { q: 'Is the password sent anywhere?', a: 'No. Decryption happens on your device; nothing is uploaded.' },
      { q: 'Is it free?', a: 'Yes. There is no account and no daily limit; you only need the password for files that ask for one to open.' },
    ],
    related: ['protect-pdf', 'compress-pdf', 'merge-pdf', 'split-pdf'],
    illus: 'unlock',
  },
  {
    slug: 'remove-pdf-metadata',
    deeplink: 'properties',
    name: 'Remove PDF metadata',
    category: 'sign',
    icon: 'SlidersHorizontal',
    title: 'Remove PDF metadata & hidden data, free | Casual PDF',
    description: 'Edit PDF title and author, and strip hidden data: producer, dates, XMP, scripts, attachments, thumbnails and comments. Free, on your device.',
    card: 'Edit properties; strip metadata, scripts and hidden data.',
    pitch:
      'PDFs carry more than their pages: the author’s name, the app that made them, edit dates, embedded files, scripts that run on open. Before you share a document, set its title, author, subject and keywords the way you want them and remove the rest of the hidden data. It runs on your device.',
    howTo: 'remove metadata from a PDF',
    steps: [
      ['Open your PDF', 'The Properties & clean-up tool shows the title, author, subject and keywords.'],
      ['Edit and choose what to remove', 'Change the properties, then tick the hidden data to strip: metadata, scripts, attachments, thumbnails, comments.'],
      ['Apply and download', 'The tool reports exactly what it removed. Download the clean copy.'],
    ],
    can: ['Edit title, author, subject and keywords', 'Remove producer, creator app, dates and XMP metadata', 'Remove JavaScript and auto-run actions', 'Remove attachments, page thumbnails, and comments and markup'],
    limits: ['Text and images on the pages are not changed. To remove content from the pages, use Redact PDF.'],
    faq: [
      { q: 'What metadata does a PDF contain?', a: 'Typically the title, author, subject, keywords, the creating and producing apps, creation and modification dates, and an XMP metadata stream.' },
      { q: 'Can I remove scripts from a PDF?', a: 'Yes. Tick JavaScript & auto-run actions to remove scripts that run when the file opens or when something is clicked.' },
      { q: 'Is my PDF uploaded?', a: 'No. The clean-up runs on your device, which matters here: the hidden data you are removing never reaches a server.' },
    ],
    related: ['redact-pdf', 'pdf-attachments', 'protect-pdf', 'compress-pdf'],
    illus: 'clean',
  },
  {
    slug: 'compare-pdf',
    deeplink: 'compare',
    name: 'Compare PDF',
    category: 'sign',
    icon: 'Diff',
    title: 'Compare two PDFs for differences, free | Casual PDF',
    description: 'See exactly what changed between two versions of a PDF: words added and removed, plus a visual overlay of changed areas. Free and private.',
    card: 'Word-level changes and a visual overlay of differences.',
    pitch:
      'Got a “final” contract back and need to know what changed? Compare the open PDF with another version. Casual PDF lists the words added and removed, page by page, and a visual overlay boxes the areas that look different, for drawings and scans too. Both files stay on your device.',
    howTo: 'compare two PDFs',
    steps: [
      ['Open the first PDF', 'Then the Compare tool asks for the other version.'],
      ['Choose the other version', 'Say which file is the newer one. Password-protected files are fine if you know the password.'],
      ['Review the changes', 'Step through the word-level changes, or switch to the visual overlay.'],
    ],
    can: ['Word-level text differences, page by page', 'Visual overlay that boxes changed areas', 'Find the pages that look different', 'Works with password-protected files you can open'],
    limits: ['Text comparison needs selectable text: for scans, use the visual overlay or run OCR PDF first.', 'Very different versions are compared page by page, by page number.'],
    faq: [
      { q: 'Can it compare scanned PDFs?', a: 'Yes, with the visual overlay. For a word-level comparison, recognise the text first with OCR PDF.' },
      { q: 'Are my files uploaded?', a: 'No. Both PDFs are compared on your device; nothing is sent to a server.' },
      { q: 'Is it free?', a: 'Yes. Text and visual comparison are both free, with no account and no page limit.' },
    ],
    related: ['ocr-pdf', 'annotate-pdf', 'merge-pdf', 'sign-pdf'],
    illus: 'compare',
  },

  // ── Organize pages ─────────────────────────────────────────────────────────
  {
    slug: 'merge-pdf',
    deeplink: 'merge',
    name: 'Merge PDF',
    category: 'organize',
    icon: 'Combine',
    title: 'Merge PDF files free, without uploading | Casual PDF',
    description: 'Combine several PDFs into one document in the order you choose, then reorder pages if you need to. Free, in your browser, files never uploaded.',
    card: 'Combine several PDFs into one.',
    pitch:
      'Combine PDFs into a single document without sending them anywhere. Pick the files and Casual PDF joins them in the order you chose, then opens the result in the editor, where you can drag pages into a different order, delete the ones you don’t need, and download. With a document already open, Insert PDF adds another file’s pages.',
    howTo: 'merge PDF files',
    steps: [
      ['Choose your PDFs', 'Select two or more files at once. They are combined in the order you pick them.'],
      ['Check the order', 'The merged document opens in the editor. Use Organize pages to move or delete pages.'],
      ['Download', 'Save the merged PDF.'],
    ],
    can: ['Combine any number of PDFs', 'Insert another PDF into the one you have open', 'Reorder, rotate and delete pages afterwards', 'The merged PDF opens in the editor to check'],
    limits: ['Password-protected PDFs need unlocking first (Unlock PDF).', 'Files are joined in the order you pick them; change it afterwards in Organize pages.'],
    faq: [
      { q: 'How many PDFs can I merge?', a: 'As many as your device’s memory allows. There is no file count or size limit set by us.' },
      { q: 'Can I change the page order?', a: 'Yes. The merged document opens in the editor; Organize pages lets you drag pages anywhere and delete or rotate them.' },
      { q: 'Are my files uploaded?', a: 'No. The files are read and joined in your browser; the merged PDF is built in memory on your device.' },
      { q: 'Is it free?', a: 'Yes. Merge as many files as you like, free, with no account and no watermark on the result.' },
    ],
    related: ['split-pdf', 'organize-pdf', 'compress-pdf', 'alternate-mix-pdf'],
    illus: 'merge',
  },
  {
    slug: 'split-pdf',
    deeplink: 'split',
    name: 'Split PDF',
    category: 'organize',
    icon: 'Scissors',
    title: 'Split PDF free, private, no upload | Casual PDF',
    description: 'Split a PDF by page ranges, every N pages, one file per page, bookmarks or file size, or extract pages into one PDF. Free and on your device.',
    card: 'By ranges, every N pages, bookmarks or file size.',
    pitch:
      'Split a PDF into several files exactly the way you need: custom page ranges, every N pages, one file per page, at its bookmarks, or into parts under an email size limit. Or pull selected pages out into one new PDF, or cut scanned two-page spreads in half. A preview shows the files before you split, and nothing leaves your device.',
    howTo: 'split a PDF',
    steps: [
      ['Open your PDF', 'The Split PDF tool opens, pre-filled to split the document in two.'],
      ['Choose how to split', 'Type ranges like 1-3, 5, 8-, or pick every N pages, one per page, bookmarks or file size. The preview lists the files.'],
      ['Split and download', 'Several files download as one ZIP; extracted pages as one PDF.'],
    ],
    can: ['Custom ranges, every N pages, one file per page', 'Split at bookmarks, or by largest file size', 'Extract selected pages into one PDF', 'Split scanned two-page spreads in half, losslessly'],
    limits: ['The original file is not changed; the split files are downloads.', 'Splitting by size keeps pages in order, so one very large page can exceed the limit on its own.'],
    faq: [
      { q: 'Can I extract just a few pages?', a: 'Yes. Choose Extract pages and type the pages you want, for example 2, 5-7. They download as one PDF.' },
      { q: 'Can I split a PDF to fit an email limit?', a: 'Yes. Split by file size and set the largest size in MB; each part is checked after it is made.' },
      { q: 'Is my PDF uploaded?', a: 'No. The parts are made in your browser and download as files (or one ZIP) straight from it.' },
      { q: 'Is it free?', a: 'Yes. Every split mode is free, with no account and no limit on the number of files.' },
    ],
    related: ['merge-pdf', 'organize-pdf', 'compress-pdf', 'remove-blank-pages'],
    illus: 'split',
  },
  {
    slug: 'organize-pdf',
    deeplink: 'organize',
    name: 'Organize PDF',
    category: 'organize',
    icon: 'LayoutGrid',
    title: 'Organize PDF pages: reorder & delete, free | Casual PDF',
    description: 'Drag PDF pages into a new order, rotate, delete or extract them, all in one page grid. Full keyboard support. Free, private, no upload.',
    card: 'Reorder, rotate, delete and extract pages.',
    pitch:
      'See every page of your PDF as a grid of thumbnails and arrange it the way it should be: drag pages into a new order (several at once), rotate them, delete the ones you don’t need, or extract a selection into a new PDF. It works with the keyboard as well as the mouse, and runs on your device.',
    howTo: 'reorder pages in a PDF',
    steps: [
      ['Open your PDF', 'The page organizer opens with every page as a thumbnail.'],
      ['Arrange the pages', 'Drag to move, click or Shift-click to select several, press R to rotate or Delete to remove.'],
      ['Apply and download', 'Apply the new order and download the PDF.'],
    ],
    can: ['Drag to reorder, one page or a selection', 'Rotate, delete and extract pages', 'Multi-select with click, Cmd/Ctrl and Shift', 'Keyboard: arrows to move focus, Option/Alt+arrows to move pages'],
    limits: ['Changes apply to the document open in the editor; download to save them. Undo restores the previous order.'],
    faq: [
      { q: 'Can I move several pages at once?', a: 'Yes. Select them with Cmd/Ctrl-click or Shift-click and drag them together; they move as a block.' },
      { q: 'Can I add pages from another PDF?', a: 'Yes. Use Insert PDF (or Merge PDF) and then place the new pages where they belong.' },
      { q: 'Is my PDF uploaded?', a: 'No. The page thumbnails are rendered on your device, and the new page order is saved there.' },
    ],
    related: ['merge-pdf', 'split-pdf', 'rotate-pdf', 'remove-blank-pages'],
    illus: 'organize',
  },
  {
    slug: 'rotate-pdf',
    deeplink: 'rotate',
    name: 'Rotate PDF',
    category: 'organize',
    icon: 'RotateCw',
    title: 'Rotate PDF pages free and lossless | Casual PDF',
    description: 'Turn all, odd, even, landscape or selected PDF pages 90 or 180 degrees, without re-encoding anything. Free, private, runs in your browser.',
    card: 'All, odd, even or selected pages, lossless.',
    pitch:
      'Fix sideways scans and upside-down pages. Rotate every page, odd or even pages, only landscape or portrait pages, or a range, clockwise, counter-clockwise or 180 degrees. Only the page orientation changes, so nothing is re-compressed and quality stays exactly the same.',
    howTo: 'rotate pages in a PDF',
    steps: [
      ['Open your PDF', 'The Rotate pages tool opens.'],
      ['Choose pages and direction', 'All, odd, even, landscape, portrait or a range; clockwise, counter-clockwise or 180°.'],
      ['Rotate and download', 'Apply and download. Any PDF reader shows the new orientation.'],
    ],
    can: ['All, odd, even, landscape-only, portrait-only or a page range', 'Clockwise, counter-clockwise or 180°', 'Lossless: nothing is re-encoded', 'Adds to any rotation a page already has'],
    limits: ['The editor shows pages in their original orientation; the new rotation shows when the downloaded file is opened in any PDF reader.'],
    faq: [
      { q: 'Does rotating reduce quality?', a: 'No. Only the page’s orientation setting changes; text and images are not re-encoded.' },
      { q: 'Can I rotate a single page?', a: 'Yes. Choose a page range with just that page, or rotate it in Organize PDF.' },
      { q: 'Is it free and private?', a: 'Yes. Rotating is free and needs no account, and the pages are turned on your device without the file being uploaded.' },
    ],
    related: ['organize-pdf', 'crop-pdf', 'resize-pdf', 'scan-to-pdf'],
    illus: 'rotate',
  },
  {
    slug: 'remove-blank-pages',
    deeplink: 'remove-blank',
    name: 'Remove blank pages',
    category: 'organize',
    icon: 'FileX2',
    title: 'Remove blank pages from PDF free | Casual PDF',
    description: 'Find and delete empty pages, like the blank backs of a double-sided scan, with a preview and a sensitivity slider. Free and private, no upload.',
    card: 'Find empty scan backs and delete them, with a preview.',
    pitch:
      'Double-sided scanning leaves blank backs between your pages. Casual PDF finds empty pages, shows them to you before anything is deleted, and lets you tune what counts as blank with a sensitivity slider, so a faint page number or scanner speckle doesn’t fool it. Pages with comments can be kept automatically.',
    howTo: 'remove blank pages from a PDF',
    steps: [
      ['Open your PDF', 'The Remove blank pages tool checks every page.'],
      ['Review what it found', 'Adjust the sensitivity and switch off any page you want to keep.'],
      ['Remove and download', 'Delete the blank pages and download. Undo brings them back.'],
    ],
    can: ['Detects empty and near-empty pages', 'Sensitivity slider for scanner noise', 'Preview before deleting', 'Keep pages that have comments or annotations'],
    limits: ['At least one page always stays.', 'Very light content (a faint pencil note) can look blank at high sensitivity: check the preview.'],
    faq: [
      { q: 'Will it delete pages with a little text?', a: 'Not at the default sensitivity. You see every page it plans to remove and can keep any of them.' },
      { q: 'Is my PDF uploaded?', a: 'No. Each page is checked for ink by code running in your browser; nothing is uploaded.' },
      { q: 'Is it free?', a: 'Yes. It is free with no account, and the code is open source if you want to see how pages are judged blank.' },
    ],
    related: ['scan-to-pdf', 'alternate-mix-pdf', 'organize-pdf', 'compress-pdf'],
    illus: 'blank',
  },
  {
    slug: 'alternate-mix-pdf',
    deeplink: 'alternate-mix',
    name: 'Alternate & mix PDF',
    category: 'organize',
    icon: 'Shuffle',
    title: 'Interleave PDF pages, fix duplex scans | Casual PDF',
    description: 'Put a double-sided scan back in reading order, or interleave the pages of two PDFs, a set number of pages at a time. Free and on your device.',
    card: 'Fix a double-sided scan or interleave two PDFs.',
    pitch:
      'Scanned all the fronts, then all the backs? Alternate & mix puts them back in reading order in one step. It can also interleave two PDFs, taking one or more pages from each in turn, which is handy for combining odd and even pages scanned separately.',
    howTo: 'interleave PDF pages',
    steps: [
      ['Open your PDF', 'The Alternate & mix tool opens.'],
      ['Choose the job', 'A double-sided scan in this file, or this document with another PDF, and how many pages per turn.'],
      ['Mix and download', 'Apply, check the order, download.'],
    ],
    can: ['Reorder a fronts-then-backs scan', 'Interleave two PDFs', 'Pages per turn for each file', 'Leftover pages go at the end'],
    limits: ['If the backs were scanned in reverse order, flip them in Organize PDF first.'],
    faq: [
      { q: 'How do I fix a double-sided scan?', a: 'Choose “A double-sided scan in this file”: all the fronts followed by all the backs are put back in reading order.' },
      { q: 'Is my PDF uploaded?', a: 'No. Both files are read and interleaved on your device.' },
      { q: 'Is it free?', a: 'Yes. It is free, with no account and no page limit.' },
    ],
    related: ['remove-blank-pages', 'scan-to-pdf', 'merge-pdf', 'organize-pdf'],
    illus: 'mix',
  },
  {
    slug: 'n-up-pdf',
    deeplink: 'n-up',
    name: 'N-up PDF',
    category: 'organize',
    icon: 'Grid2x2',
    title: 'Print multiple PDF pages per sheet (N-up) | Casual PDF',
    description: 'Put 2, 4, 6 or 9 PDF pages on each sheet to save paper, with your choice of paper size, order, margins and borders. Free and private.',
    card: '2, 4, 6 or 9 pages on each sheet.',
    pitch:
      'Save paper and make handouts: lay out 2, 4, 6 or 9 pages on each sheet. Choose the sheet size, reading order, margin, gap and an optional thin border. Text stays sharp and selectable, and comments and filled fields are drawn onto the pages.',
    howTo: 'put several PDF pages on one sheet',
    steps: [
      ['Open your PDF', 'The Pages per sheet tool opens.'],
      ['Choose the layout', 'Pages per sheet, paper size, order, margin, gap and border.'],
      ['Create and download', 'The new PDF is ready to print.'],
    ],
    can: ['2, 4, 6 or 9 pages per sheet', 'Paper size: same as the original, A4, Letter and more', 'Reading order, margin, gap and border', 'Vector output: text stays sharp'],
    limits: ['Comments and form fields are drawn onto the pages and are no longer editable in the result.'],
    faq: [
      { q: 'Does N-up make the text blurry?', a: 'No. The pages are placed as vector content, so text stays sharp and selectable.' },
      { q: 'Is my PDF uploaded?', a: 'No. The new sheets are composed in your browser from the original pages.' },
      { q: 'Is it free?', a: 'Yes. Free, no account, and no watermark on the printed sheets.' },
    ],
    related: ['pdf-booklet', 'resize-pdf', 'compress-pdf', 'split-pdf'],
    illus: 'nup',
  },
  {
    slug: 'pdf-booklet',
    deeplink: 'booklet',
    name: 'PDF booklet',
    category: 'organize',
    icon: 'BookOpen',
    title: 'Make a PDF booklet for printing, free | Casual PDF',
    description: 'Rearrange PDF pages so that printed double-sided and folded, they read in order: a saddle-stitch booklet. Free, private, runs in your browser.',
    card: 'Print, fold and staple a booklet.',
    pitch:
      'Turn a PDF into a booklet you can print at home: Casual PDF rearranges the pages two to a side so that, printed double-sided and folded down the middle, they read in order. Choose the printed sheet size and the binding edge, including right-to-left for Arabic, Hebrew and manga.',
    howTo: 'make a booklet from a PDF',
    steps: [
      ['Open your PDF', 'The Make a booklet tool opens.'],
      ['Choose sheet size and binding', 'Left edge for most languages, right edge for right-to-left reading.'],
      ['Print double-sided, fold, staple', 'Print flipping on the short edge, fold the stack in half and staple along the fold.'],
    ],
    can: ['Saddle-stitch page imposition', 'Left or right binding', 'Printed sheet size of your choice', 'Blank pages added to make a multiple of four'],
    limits: ['Designed for saddle-stitched booklets; very thick documents are better printed in several booklets.'],
    faq: [
      { q: 'How do I print the booklet?', a: 'Print double-sided, flipping on the short edge. Fold the stack in half and staple along the fold.' },
      { q: 'Is my PDF uploaded?', a: 'No. The pages are reordered and placed on sheets in your browser, ready to print.' },
      { q: 'Is it free?', a: 'Yes. Making booklets is free, with no account and no watermark.' },
    ],
    related: ['n-up-pdf', 'resize-pdf', 'add-page-numbers', 'organize-pdf'],
    illus: 'booklet',
  },
  {
    slug: 'resize-pdf',
    deeplink: 'resize',
    name: 'Resize PDF',
    category: 'organize',
    icon: 'Scaling',
    title: 'Resize PDF pages to A4, Letter or custom | Casual PDF',
    description: 'Change PDF page size to A4, Letter, A3 or a custom size, and fit, fill or stretch the content. Links and comments move with it. Free and private.',
    card: 'A4, Letter, A3 or custom; fit, fill or stretch.',
    pitch:
      'Got a Letter PDF that must be A4, or a mix of page sizes? Resize every page, or just a range, to A4, Letter, A3 or a custom size. Choose whether the content fits inside, fills the page or stretches, and keep landscape pages landscape. Text, links and comments move with the content.',
    howTo: 'resize PDF pages',
    steps: [
      ['Open your PDF', 'The Resize pages tool opens.'],
      ['Choose the new size', 'A4, Letter, A3 or custom; fit, fill or stretch; which pages.'],
      ['Resize and download', 'Apply and download the resized PDF.'],
    ],
    can: ['A4, Letter, A3 and custom sizes', 'Fit, fill or stretch', 'Keep each page’s orientation', 'Links and comments move with the content'],
    limits: ['Fill crops what doesn’t fit, and stretch distorts: fit is the safe default.'],
    faq: [
      { q: 'Can I convert Letter to A4?', a: 'Yes. Choose A4 and Fit; the content is scaled to fit the new page.' },
      { q: 'Is my PDF uploaded?', a: 'No. The pages are rescaled on your device, along with their links and comments.' },
      { q: 'Is it free?', a: 'Yes. Resizing is free for any number of pages, with no account.' },
    ],
    related: ['crop-pdf', 'n-up-pdf', 'pdf-booklet', 'rotate-pdf'],
    illus: 'resize',
  },

  // ── Convert & scan ─────────────────────────────────────────────────────────
  {
    slug: 'pdf-to-jpg',
    deeplink: 'pdf-to-images',
    name: 'PDF to JPG',
    category: 'convert',
    icon: 'Image',
    title: 'PDF to JPG or PNG free, no upload | Casual PDF',
    description: 'Save PDF pages as JPG or PNG images at 150 or 300 DPI, or extract the original images inside the PDF. Free and private: runs on your device.',
    card: 'Pages as JPG or PNG, or extract the images inside.',
    pitch:
      'Turn PDF pages into images to post, present or paste into another app. Save every page or a range as JPG (smaller) or PNG (lossless, sharper text) at 150 or 300 DPI, or pull out the original photos and graphics embedded in the PDF, without re-compressing them. Several images download as one ZIP.',
    howTo: 'convert PDF to JPG',
    steps: [
      ['Open your PDF', 'The PDF to images tool opens.'],
      ['Choose format and pages', 'Pages as images or extract embedded images; JPG or PNG; resolution; which pages.'],
      ['Convert and download', 'One image downloads directly; several come as a ZIP.'],
    ],
    can: ['JPG or PNG output', '150 or 300 DPI', 'All pages or a range', 'Extract embedded images as they are stored (JPEGs bit-for-bit)'],
    limits: ['Large documents at 300 DPI make large downloads; the estimated size shows before you convert.'],
    faq: [
      { q: 'JPG or PNG?', a: 'JPG gives smaller files, good for photos. PNG is lossless, which keeps text and line art sharper.' },
      { q: 'Can I get the original images out of a PDF?', a: 'Yes. Extract embedded images saves the photos and graphics inside the file; JPEGs are saved exactly as stored, with no quality loss.' },
      { q: 'Is my PDF uploaded?', a: 'No. Pages are rendered to images by PDFium in your browser, and the images download straight from it.' },
      { q: 'Is it free?', a: 'Yes. Convert as many pages as you like at either resolution, free and without an account.' },
    ],
    related: ['jpg-to-pdf', 'compress-pdf', 'split-pdf', 'ocr-pdf'],
    illus: 'to-image',
  },
  {
    slug: 'jpg-to-pdf',
    deeplink: 'images-to-pdf',
    name: 'JPG to PDF',
    category: 'convert',
    icon: 'Images',
    title: 'JPG to PDF: convert images free, no upload | Casual PDF',
    description: 'Turn JPG, PNG or WebP images into one PDF, or one PDF per image. Set page order and size. Free, private, and your photos never leave your device.',
    card: 'JPG, PNG or WebP images into a PDF.',
    pitch:
      'Combine photos, screenshots or scans into a single PDF, or make one PDF per image. Add JPG, PNG or WebP files, drag them into page order and choose the page size: A4, US Letter, or a page that matches each image. Your images are processed on your device.',
    howTo: 'convert JPG to PDF',
    steps: [
      ['Add your images', 'The Images to PDF tool opens straight away; no PDF needed. Add JPG, PNG or WebP files.'],
      ['Set order and page size', 'Drag the images into page order and choose how pages are sized.'],
      ['Create the PDF', 'Open it in the editor or download it; one PDF per image comes as a ZIP.'],
    ],
    can: ['JPG, PNG and WebP', 'Drag to set page order', 'A4, US Letter, or a page that matches each image', 'One combined PDF, or one PDF per image'],
    limits: ['Images are not made searchable automatically: run OCR PDF on the result for scanned text.'],
    faq: [
      { q: 'Can I put several images in one PDF?', a: 'Yes. Add them all, set the order, and they become one PDF with a page per image.' },
      { q: 'Are my photos uploaded?', a: 'No. The PDF is built on your device; your images never leave it.' },
      { q: 'How do I make the text in my images searchable?', a: 'Open the PDF in the editor and run OCR PDF (Recognize text).' },
      { q: 'Is it free?', a: 'Yes. There is no limit on the number of images and no account to create.' },
    ],
    related: ['scan-to-pdf', 'pdf-to-jpg', 'ocr-pdf', 'merge-pdf'],
    illus: 'from-image',
  },
  {
    slug: 'scan-to-pdf',
    deeplink: 'scan-to-pdf',
    name: 'Scan to PDF',
    category: 'convert',
    icon: 'Camera',
    title: 'Scan to PDF with your phone or webcam, free | Casual PDF',
    description: 'Photograph paper with your camera: edges found, pages straightened and cleaned up, optionally searchable. Free scanner app in the browser, no upload.',
    card: 'Camera scans: edges found, straightened, cleaned up.',
    pitch:
      'Turn paper into a clean PDF with your phone’s camera, a webcam or photos you already have. Casual PDF finds each page’s edges, straightens the perspective and cleans up shadows, with document, grayscale and black-and-white filters. Fix a corner by hand, reorder, retake or delete pages, and add a searchable text layer if you like. Photos never leave your device.',
    howTo: 'scan a document to PDF',
    steps: [
      ['Start the scanner', 'Allow the camera (the rear camera on phones), or pick photos instead.'],
      ['Capture each page', 'Edges are found and straightened automatically; adjust corners, filters and order.'],
      ['Make the PDF', 'Optionally make it searchable, then open it in the editor or download it.'],
    ],
    can: ['Camera or existing photos', 'Automatic edge detection and perspective correction', 'Document, grayscale and black & white filters', 'Optional OCR for a searchable PDF'],
    limits: ['Needs camera permission in the browser; the photo picker works without it.', 'Text recognition downloads its models once (about 21 MB), then works offline.'],
    faq: [
      { q: 'Do I need to install an app?', a: 'No. It runs in your phone’s or computer’s browser. The desktop app has it too.' },
      { q: 'Are my scans uploaded?', a: 'No. Photos are processed on your device and never sent anywhere.' },
      { q: 'Can the scan be searchable?', a: 'Yes. Turn on text recognition and the PDF gets an invisible text layer you can search and copy.' },
      { q: 'Is it free?', a: 'Yes. Scanning, the filters and the optional text recognition are all free, with no account.' },
    ],
    related: ['ocr-pdf', 'jpg-to-pdf', 'remove-blank-pages', 'compress-pdf'],
    illus: 'scan',
  },
  {
    slug: 'ocr-pdf',
    deeplink: 'ocr',
    name: 'OCR PDF',
    category: 'convert',
    icon: 'ScanText',
    title: 'OCR PDF: make scanned PDFs searchable, free | Casual PDF',
    description: 'Recognise the text in a scanned PDF on your device and add an invisible text layer, so you can search, select and copy. Free OCR, no upload.',
    card: 'Make scanned PDFs searchable and selectable.',
    pitch:
      'A scanned PDF is just pictures of pages: you can’t search it or copy a sentence. Casual PDF recognises the text with PaddleOCR running on your device and adds an invisible text layer, so the pages look exactly the same but search, selection, copy, screen readers and Ask AI all work. The editor even notices a scan when you open it and offers to do this.',
    howTo: 'make a scanned PDF searchable',
    steps: [
      ['Open the scanned PDF', 'Text recognition starts as soon as the file is ready.'],
      ['Let it recognise the text', 'The first time, the recognition model downloads (about 21 MB) and is cached. Progress shows page by page; Cancel stops it.'],
      ['Search and download', 'Search, select and copy the text, then download the searchable PDF.'],
    ],
    can: ['On-device OCR (PaddleOCR PP-OCRv5, multilingual)', 'Invisible text layer: pages look identical', 'Search, select, copy and screen-reader access', 'Detects scanned documents automatically'],
    limits: ['Accuracy depends on scan quality; handwriting is not reliably recognised.', 'OCR rewrites the file, so an existing digital signature becomes invalid.', 'Text layout is line by line; tables are not rebuilt as tables.'],
    faq: [
      { q: 'Is the OCR done on a server?', a: 'No. Recognition runs in a background worker on your device. Only the model files are downloaded, once.' },
      { q: 'Which languages does it read?', a: 'The multilingual PP-OCRv5 model reads Latin-script languages and Chinese, among others. Accuracy varies with the script and scan quality.' },
      { q: 'Will the PDF look different?', a: 'No. The text layer is invisible; the scanned image stays exactly as it was.' },
      { q: 'Is it free?', a: 'Yes. Recognition runs on your own device, so there is no per-page charge and no account.' },
    ],
    related: ['scan-to-pdf', 'compare-pdf', 'redact-pdf', 'pdf-to-jpg'],
    illus: 'ocr',
  },

  {
    slug: 'pdf-to-excel',
    deeplink: 'pdf-to-excel',
    name: 'PDF to Excel',
    category: 'convert',
    icon: 'FileSpreadsheet',
    title: 'PDF to Excel free, on your device | Casual PDF',
    description: 'Turn the tables and figures in a PDF into an Excel workbook, one sheet per page. Converted in your browser: the PDF is never uploaded.',
    card: 'One sheet per page, cells from the text layout.',
    pitch:
      'Get the numbers out of a PDF and into a spreadsheet. Casual PDF reads the positioned text on each page and places it into cells by its columns, one worksheet per page, then saves an .xlsx file. Unlike most PDF-to-Excel sites, the conversion runs in your browser, so bank statements and invoices never leave your computer.',
    howTo: 'convert a PDF to Excel',
    steps: [
      ['Open your PDF', 'The PDF to Word/Excel/PowerPoint tool opens with Excel selected.'],
      ['Convert', 'Click Convert to Excel. Progress shows page by page.'],
      ['Download the workbook', 'Save the .xlsx and open it in Excel, LibreOffice Calc or Google Sheets.'],
    ],
    can: [
      'One worksheet per page',
      'Text placed into cells by its column alignment',
      'Runs entirely on your device; no converter needed',
      'For single tables as CSV or Markdown, use Extract tables',
    ],
    limits: [
      'Formulas, cell formatting and merged cells are not recreated: you get values in cells.',
      'A scanned PDF has no text to read. Run OCR PDF (or Scan to editable) first.',
    ],
    faq: [
      { q: 'Is my PDF uploaded to convert it?', a: 'No. PDF to Excel is the one Office conversion that runs entirely in your browser: the workbook is built from the PDF’s text on your device.' },
      { q: 'Will my table keep its columns?', a: 'Usually. Text is placed into columns by where it sits on the page, which works well for text-based tables and statements. Check wide or nested tables.' },
      { q: 'Does it work on scanned PDFs?', a: 'Not directly: a scan has no text. Recognize it first with OCR PDF, or use Scan to editable, which also rebuilds tables.' },
      { q: 'Can I get just one table as CSV?', a: 'Yes. Extract tables finds each table and saves it as CSV or Markdown.' },
    ],
    related: ['extract-tables-from-pdf', 'pdf-to-word', 'ocr-pdf', 'scan-to-editable-pdf'],
    illus: 'excel',
  },
  {
    slug: 'extract-tables-from-pdf',
    deeplink: 'extract-tables',
    name: 'Extract tables from PDF',
    category: 'convert',
    icon: 'Table',
    title: 'Extract tables from PDF to CSV, free | Casual PDF',
    description: 'Find the tables in a PDF, with or without ruling lines, and save each as CSV or Markdown. Works in your browser; nothing is uploaded.',
    card: 'Tables as CSV or Markdown, with or without lines.',
    pitch:
      'Copying a table out of a PDF usually gives you one long line of text. Extract tables finds each table on the page, even when it has no ruling lines, works out the columns from the gaps between the text, joins wrapped cells and keeps numbers aligned. Preview it, then save it as CSV for a spreadsheet or Markdown for notes and docs.',
    howTo: 'extract tables from a PDF',
    steps: [
      ['Open your PDF', 'The Extract tables tool opens. Choose all pages or a range.'],
      ['Find tables', 'Each table it finds is listed with a preview, its size and whether it has a header row.'],
      ['Save them', 'Copy or download each table as CSV or Markdown, or all of them as one ZIP.'],
    ],
    can: [
      'Tables with or without ruling lines',
      'Columns from the gaps between text; wrapped cells joined',
      'CSV, Markdown, or all tables as one ZIP',
      'Points scanned pages to Scan to editable, which rebuilds tables from scans',
    ],
    limits: [
      'It needs selectable text. Scanned pages are listed so you can convert them with Scan to editable.',
      'Cells that span several columns are split into separate cells.',
    ],
    faq: [
      { q: 'Can it find tables without lines?', a: 'Yes. Columns are found from the gaps between the words, so borderless tables in statements and reports work too.' },
      { q: 'What formats can I save?', a: 'CSV, which opens in any spreadsheet, and Markdown. For a full workbook, use PDF to Excel.' },
      { q: 'What about scanned tables?', a: 'Use Scan to editable: it recognizes the text on your device and rebuilds the tables as real cells you can export the same way.' },
      { q: 'Are my files uploaded?', a: 'No. The tables are read from the PDF in your browser, and the CSV files are made there.' },
    ],
    related: ['pdf-to-excel', 'scan-to-editable-pdf', 'ocr-pdf', 'split-pdf'],
    illus: 'tables',
  },
  {
    slug: 'scan-to-editable-pdf',
    deeplink: 'scan-to-editable',
    name: 'Scan to editable PDF',
    category: 'convert',
    icon: 'FileScan',
    title: 'Convert a scanned PDF to editable text, free | Casual PDF',
    description: 'Turn a scan or photo of a document into a clean digital PDF with real, editable text, tables and headings. Recognition runs on your device.',
    card: 'Scans become real documents with editable text.',
    pitch:
      'A scanned page is a picture: you can’t change a word or copy a table. Scan to editable recognizes the text on your device and rebuilds the page as a born-digital PDF: straightened and turned upright, with paragraphs that wrap, headings, lists and tables as real cells, and signatures and logos kept as pictures. Prefer the original look? It can keep the scan and make its words editable instead.',
    howTo: 'convert a scanned PDF to an editable document',
    steps: [
      ['Open the scan', 'Open a scanned PDF or a photo turned into a PDF. The tool opens with Recreate as digital document selected.'],
      ['Convert and review', 'The first time, the recognition model downloads (about 21 MB). Then review each page: original next to recreated, with uncertain words marked.'],
      ['Open or download', 'Open the editable PDF in the editor, or download it. Tables can be saved as CSV too.'],
    ],
    can: [
      'Recreate as a digital document: straightened, upright, re-flowed text',
      'Keep the original look, with the words turned into editable text',
      'Headings, lists and tables rebuilt; signatures and logos kept as pictures',
      'Uncertain words flagged for review; tables exportable as CSV or Markdown',
    ],
    limits: [
      'Recognition quality follows scan quality. Handwriting is not reliably recognized.',
      'Recreating rebuilds the layout, so it can differ from the original in spacing and fonts. Choose “keep original look” when the look matters.',
    ],
    faq: [
      { q: 'Is the scan uploaded for recognition?', a: 'No. PaddleOCR runs in a background worker in your browser. Only the model files are downloaded, once, and then cached.' },
      { q: 'What is the difference from OCR PDF?', a: 'OCR PDF adds an invisible text layer and leaves the page image as it is. Scan to editable rebuilds the page so its text, tables and headings can be edited.' },
      { q: 'Can I edit the result in Word?', a: 'Open it in Casual PDF to make changes. To get a .docx, use PDF to Word, which needs the desktop app or your own converter.' },
      { q: 'Which languages work?', a: 'The multilingual recognizer reads Latin-script languages and Chinese, among others; accuracy varies with the script and the scan.' },
    ],
    related: ['ocr-pdf', 'scan-to-pdf', 'extract-tables-from-pdf', 'pdf-to-excel'],
    illus: 'editable',
  },
  {
    slug: 'pdf-to-word',
    deeplink: 'pdf-to-office',
    name: 'PDF to Word',
    category: 'convert',
    icon: 'FileType',
    runsOn: 'converter',
    title: 'PDF to Word or PowerPoint, self-hosted | Casual PDF',
    description: 'Convert a PDF to an editable .docx or .pptx with LibreOffice in the desktop app or on a converter you host. Your file never goes to a third party.',
    card: '.docx or .pptx, with the desktop app or your converter.',
    pitch:
      'Turn a PDF into a Word document or a PowerPoint deck. Casual PDF uses LibreOffice’s PDF import, in the desktop app on your own computer or on a conversion server you run yourself (one docker compose command). The public web editor does not convert to Word: it would have to send your file somewhere, and it never sends files to anyone else’s server.',
    howTo: 'convert a PDF to Word',
    steps: [
      ['Open your PDF', 'In the desktop app, or in a web editor connected to your own conversion server. The tool shows where it will run.'],
      ['Choose Word or PowerPoint', 'Word gives a .docx, PowerPoint a .pptx with one slide per page.'],
      ['Convert and download', 'Save the file and open it in Word, PowerPoint or LibreOffice.'],
    ],
    can: [
      'PDF to Word (.docx) and PDF to PowerPoint (.pptx)',
      'Runs on your computer (desktop app) or your own server',
      'The tool says where it runs before it starts',
      'PDF to Excel runs in the browser with no converter',
    ],
    limits: [
      CONVERTER,
      'The result looks like the PDF, but each line becomes a positioned text box: good for copying and small fixes, not for rewriting whole paragraphs.',
    ],
    faq: [
      { q: 'Why can’t the web editor convert to Word on its own?', a: 'Converting PDF to Word needs LibreOffice, which is too large to run in a browser tab. Casual PDF runs it on your computer (desktop app) or on your own server instead of uploading your file to a third-party service.' },
      { q: 'How do I set up my own conversion server?', a: 'Run services/convert from the Casual PDF repository with docker compose, then enter its address in the tool’s settings. It is open source like the editor.' },
      { q: 'Will the Word file be easy to edit?', a: 'It looks like the PDF, but lines are positioned text boxes rather than flowing paragraphs. It is fine for copying text and small changes.' },
      { q: 'Is my PDF sent anywhere?', a: 'Only to the converter you chose: LibreOffice on your own computer, or the server you host. Never to Casual PDF or anyone else.' },
    ],
    related: ['word-to-pdf', 'pdf-to-excel', 'pdf-to-pdfa', 'scan-to-editable-pdf'],
    illus: 'to-word',
  },
  {
    slug: 'word-to-pdf',
    deeplink: 'office-to-pdf',
    name: 'Word to PDF',
    category: 'convert',
    icon: 'FileInput',
    runsOn: 'converter',
    title: 'Word, Excel and PowerPoint to PDF, self-hosted | Casual PDF',
    description: 'Convert Word, Excel, PowerPoint, OpenDocument, HTML or Markdown files, or a web page, to PDF with the desktop app or a converter you host.',
    card: 'Office, HTML and Markdown files to PDF.',
    pitch:
      'Make a PDF from a Word document, a spreadsheet, a slide deck, an OpenDocument file, HTML, Markdown or a web page address. Casual PDF converts with LibreOffice in the desktop app on your computer, or on a conversion server you host. The public web editor does not convert Office files, because it never sends your files to a third party.',
    howTo: 'convert Word to PDF',
    steps: [
      ['Open the tool', 'Word/Excel/PowerPoint to PDF opens without a PDF. It shows whether the desktop app or your server will convert.'],
      ['Choose the file', 'Pick a .docx, .xlsx, .pptx, .odt, .rtf, .txt, .csv, .html or .md file, or enter a web page address.'],
      ['Convert', 'Open the PDF in the editor or download it.'],
    ],
    can: [
      'Word, Excel and PowerPoint (and older .doc, .xls, .ppt)',
      'OpenDocument, RTF, text, CSV, HTML and Markdown',
      'A web page by its address (with a conversion server)',
      'Open the result in the editor to sign or redact it',
    ],
    limits: [
      CONVERTER,
      'Fonts that are not installed on the converting computer are replaced by similar ones, so check the layout.',
    ],
    faq: [
      { q: 'Can the web editor convert Word to PDF?', a: 'Not by itself. It needs LibreOffice, which runs in the desktop app or on a conversion server you host. The editor never uploads files to a third-party converter.' },
      { q: 'Which file types can I convert?', a: 'Word, Excel and PowerPoint files (new and old formats), OpenDocument, RTF, plain text, CSV, HTML and Markdown, and web pages by address.' },
      { q: 'Will my fonts be kept?', a: 'Fonts installed on the converting computer are used. Missing ones are replaced by close matches, which can shift the layout.' },
      { q: 'Where does my document go?', a: 'Only to LibreOffice on your own computer (desktop app) or to the server you host. Not to Casual PDF or anyone else.' },
    ],
    related: ['pdf-to-word', 'jpg-to-pdf', 'pdf-to-pdfa', 'merge-pdf'],
    illus: 'from-office',
  },
  {
    slug: 'pdf-to-pdfa',
    deeplink: 'pdf-to-pdfa',
    name: 'PDF to PDF/A',
    category: 'convert',
    icon: 'Archive',
    runsOn: 'converter',
    title: 'Convert PDF to PDF/A for archiving, self-hosted | Casual PDF',
    description: 'Make a PDF/A-1b, 2b or 3b copy for long-term archiving with LibreOffice in the desktop app or on your own converter. No third-party upload.',
    card: 'PDF/A-1b, 2b or 3b for long-term archiving.',
    pitch:
      'Archives, courts and public bodies often ask for PDF/A: a PDF that embeds its fonts and colour profiles so it opens the same in decades. Casual PDF makes a PDF/A-1b, 2b or 3b copy with LibreOffice in the desktop app, or on a conversion server you host, which can also check the result with veraPDF.',
    howTo: 'convert a PDF to PDF/A',
    steps: [
      ['Open your PDF', 'In the desktop app, or a web editor connected to your own conversion server.'],
      ['Choose the level', 'PDF/A-2b is recommended; 1b for systems that require it; 3b when the file carries attachments.'],
      ['Convert and download', 'Save the PDF/A copy. With a conversion server you can validate it right away.'],
    ],
    can: [
      'PDF/A-1b, PDF/A-2b and PDF/A-3b',
      'Runs on your computer (desktop app) or your own server',
      'Check the result with Validate PDF/A (conversion server)',
      'The original document stays open and unchanged',
    ],
    limits: [
      CONVERTER,
      'Converting rewrites the file, so an existing digital signature becomes invalid. Sign the PDF/A copy afterwards.',
    ],
    faq: [
      { q: 'Which PDF/A level should I choose?', a: 'PDF/A-2b suits most archives. Use 1b only when a system requires it, and 3b when the PDF must carry attached files.' },
      { q: 'Why does it need the desktop app or a server?', a: 'The conversion is done by LibreOffice, which does not run in a browser tab. Casual PDF runs it on your computer or your server rather than uploading your file to a third party.' },
      { q: 'Can I check that the result is valid PDF/A?', a: 'Yes, with a conversion server: Validate PDF/A runs veraPDF and explains each failed rule in plain words.' },
      { q: 'Where does my PDF go?', a: 'To LibreOffice on your own computer, or to the conversion server you host. Never to Casual PDF or a third party.' },
    ],
    related: ['validate-pdfa', 'pdf-to-word', 'sign-pdf', 'compress-pdf'],
    illus: 'pdfa',
  },
  {
    slug: 'validate-pdfa',
    deeplink: 'validate-pdf',
    name: 'Validate PDF/A',
    category: 'convert',
    icon: 'ShieldCheck',
    runsOn: 'converter',
    title: 'Validate PDF/A and PDF/UA with veraPDF | Casual PDF',
    description: 'Check whether a PDF meets PDF/A archiving or PDF/UA accessibility rules, with a plain-language report. Runs on a conversion server you host.',
    card: 'PDF/A and PDF/UA checks, explained in plain words.',
    pitch:
      'Before you submit a PDF to an archive or publish it as accessible, check it. Validate sends the file to veraPDF on a conversion server you host and turns its report into plain language: which rules failed, how often, and what they mean. It checks PDF/A-1b, 2b and 3b (or the level the file claims) and PDF/UA-1 accessibility.',
    howTo: 'validate a PDF/A file',
    steps: [
      ['Open your PDF', 'In a web or desktop editor connected to your own conversion server.'],
      ['Choose what to check', 'PDF/A (detect the level the file claims), a specific PDF/A level, or PDF/UA-1 accessibility.'],
      ['Read the report', 'Passed, or a list of failed rules explained in plain words.'],
    ],
    can: [
      'PDF/A-1b, 2b, 3b, or the level the file claims',
      'PDF/UA-1 accessibility (ISO 14289-1)',
      'veraPDF results explained in plain language',
      'Pairs with PDF to PDF/A to fix a failing file',
    ],
    limits: [
      'Validation runs only on a conversion server you host (services/convert with veraPDF); the desktop app and the public web editor cannot validate on their own.',
      'Passing PDF/UA checks is necessary but not sufficient for accessibility; a person should still review reading order and alt text.',
    ],
    faq: [
      { q: 'What does the validator use?', a: 'veraPDF, the reference open-source PDF/A validator, running in its own container on your conversion server.' },
      { q: 'Can it check accessibility?', a: 'Yes, against PDF/UA-1. It finds machine-checkable problems such as missing tags or alt text; a human review is still needed.' },
      { q: 'My file failed. What now?', a: 'Convert it with PDF to PDF/A, then validate the new copy.' },
      { q: 'Is my file sent to Casual PDF?', a: 'No. It goes only to the conversion server you run.' },
    ],
    related: ['pdf-to-pdfa', 'remove-pdf-metadata', 'flatten-pdf', 'pdf-to-word'],
    illus: 'validate',
  },

  // ── Optimize ───────────────────────────────────────────────────────────────
  {
    slug: 'compress-pdf',
    deeplink: 'compress',
    name: 'Compress PDF',
    category: 'optimize',
    icon: 'Minimize2',
    title: 'Compress PDF free: reduce file size, no upload | Casual PDF',
    description: 'Make a PDF smaller at three levels while text and drawings stay sharp. See the size before and after. Free, private, runs in your browser.',
    card: 'Three levels; text and drawings stay sharp.',
    pitch:
      'Shrink a PDF to email or upload it. Casual PDF re-encodes the images inside at one of three levels, from extreme to light, while keeping text and vector drawings sharp, and shows the size before and after. The compressed version opens in the editor, and Undo restores the original.',
    howTo: 'compress a PDF',
    steps: [
      ['Open your PDF', 'The Compress PDF tool shows the current size.'],
      ['Choose a level', 'Extreme, recommended or light: less quality for more compression, or the other way round.'],
      ['Compress and download', 'See how much was saved, then download. Undo brings back the original.'],
    ],
    can: ['Three compression levels', 'Text and vector drawings stay sharp', 'Size before and after', 'Undo restores the original'],
    limits: ['Savings come mostly from images: a text-only PDF may already be as small as it gets, and the tool says so.', 'Compressing rewrites the file, so an existing digital signature becomes invalid.'],
    faq: [
      { q: 'Will compression make my text blurry?', a: 'No. Text and vector drawings are kept as they are; only images are re-encoded.' },
      { q: 'How much smaller will my PDF get?', a: 'It depends on the images inside. Scans and photo-heavy PDFs shrink the most; text-only files very little.' },
      { q: 'Is my PDF uploaded?', a: 'No. Images are re-encoded in a background worker on your device, so even a large scan is never uploaded.' },
      { q: 'Is it free?', a: 'Yes. All three levels are free, with no account and no file-size cap set by us.' },
    ],
    related: ['merge-pdf', 'split-pdf', 'pdf-to-jpg', 'remove-pdf-metadata'],
    illus: 'compress',
  },
  {
    slug: 'batch-pdf',
    deeplink: 'batch',
    name: 'Batch PDF processing',
    category: 'optimize',
    icon: 'Layers',
    title: 'Batch process PDFs: compress, OCR, protect many | Casual PDF',
    description: 'Run one tool, or an Action of up to five steps like OCR, compress, number and protect, on many PDFs at once. On your device, one ZIP out.',
    card: 'One tool or a five-step Action on many files.',
    pitch:
      'Same job, fifty files? Add them all, choose a tool or build an Action of up to five steps (for example OCR, then compress, then page numbers, then a password), and run it. Files are processed one after another in a background worker on your device; a file that fails is reported in plain words and the rest carry on. Download one ZIP, or the files one by one.',
    howTo: 'batch process PDF files',
    steps: [
      ['Add your files', 'Batch opens without a document. Drop PDFs (or images, for Images to PDF) onto it.'],
      ['Choose the tool or Action', 'Pick one tool, or add up to five steps in order and set each one’s options. Save the Action to reuse it.'],
      ['Run and download', 'Watch each file’s progress, then download one ZIP with every result and a summary of sizes and pages.'],
    ],
    can: [
      'Compress, OCR, rotate, split, flatten, watermark, page numbers, protect, unlock, merge and more',
      'Actions of up to five steps, saved for next time (passwords are never saved)',
      'Output name patterns; one ZIP or the files one by one',
      'A failing file is reported and skipped; the rest finish',
    ],
    limits: [
      'Files are processed one at a time to keep memory in check, so a very large batch takes a while.',
      'Office and PDF/A conversion are not batch steps.',
    ],
    faq: [
      { q: 'How many files can I process at once?', a: 'As many as your device can hold. They run one after another, so memory stays bounded; there is no count limit set by us.' },
      { q: 'Can I save my steps?', a: 'Yes. Save the Action and it is there next time in this browser. Passwords used in a Protect step are not stored.' },
      { q: 'Are my files uploaded?', a: 'No. Every file is processed in a background worker in your browser (or in the desktop app), and the ZIP is made there.' },
      { q: 'Is batch processing free?', a: 'Yes. Unlike many online PDF tools, batch mode is not a paid extra: there is no account and no file limit.' },
    ],
    related: ['compress-pdf', 'ocr-pdf', 'protect-pdf', 'merge-pdf'],
    illus: 'batch',
  },
];

export const toolBySlug = (slug: string): ToolPage | undefined => TOOL_PAGES.find((t) => t.slug === slug);
export const toolHref = (slug: string, base = '/') => `${base}${slug}/`;
