// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Casual PDF website. The page is a sheet of paper on a viewer's grey desk; the
// one loud thing is a working redaction demo. Every claim maps to a shipped
// feature (CLAUDE.md status), and the limits are stated, not hidden.
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

import { EDITOR_URL, FAQ, REPO_URL } from './seo';
const BASE = import.meta.env.BASE_URL;

function ThemeToggle() {
  // Starts light so the prerendered HTML and the first client render match; the
  // real theme (set before paint by index.html) is read after hydration.
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(document.documentElement.dataset.theme === 'dark'), []);
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('casual-pdf-site-theme', next);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
    setDark(!dark);
  };
  return (
    <button type="button" className="theme" onClick={toggle} aria-label={dark ? 'Use light theme' : 'Use dark theme'}>
      {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    </button>
  );
}

function Shot({ name, alt, eager = false, className = '' }: { name: string; alt: string; eager?: boolean; className?: string }) {
  return (
    <figure className={`shot ${className}`}>
      <img src={`${BASE}shots/${name}.webp`} alt={alt} width={2880} height={1800} loading={eager ? 'eager' : 'lazy'} decoding="async" />
    </figure>
  );
}

/**
 * The page's one loud moment: redact a value and see what the saved file
 * contains. Mirrors what the editor does — the characters are removed from the
 * page content, not covered.
 */
function RedactionDemo() {
  const [state, setState] = useState<'idle' | 'marked' | 'applied'>('idle');
  const SECRET = '40-12-77 31926584';
  const before = 'The Renter pays a refundable deposit of £1,500.00 by bank transfer to account ';
  const after = ' before pickup. The balance is due on return.';
  return (
    <div className="demo">
      <div className="demo__page" aria-live="polite">
        <p className="demo__para">
          {before}
          <span className={`demo__secret demo__secret--${state}`}>
            <span className="demo__digits" aria-hidden={state === 'applied'}>{SECRET}</span>
            {state === 'applied' && <span className="sr-only">(redacted)</span>}
          </span>
          {after}
        </p>
      </div>
      <div className="demo__controls">
        {state === 'idle' && (
          <button type="button" className="btn btn--ink" onClick={() => setState('marked')}>
            Mark the account number
          </button>
        )}
        {state === 'marked' && (
          <button type="button" className="btn btn--ink" onClick={() => setState('applied')}>
            Apply redaction
          </button>
        )}
        {state === 'applied' && (
          <button type="button" className="btn btn--quiet" onClick={() => setState('idle')}>
            Start again
          </button>
        )}
      </div>
      <div className={`demo__file${state === 'applied' ? ' is-shown' : ''}`}>
        <p className="demo__file-label">Text in the saved file</p>
        <p className="demo__file-text">
          {state === 'applied' ? (
            <>
              {before}
              <span className="demo__gap" aria-label="nothing">&nbsp;</span>
              {after}
            </>
          ) : (
            <span className="demo__file-hint">Apply the redaction to see what the downloaded PDF contains.</span>
          )}
        </p>
      </div>
    </div>
  );
}

const CAN = [
  ['Read', 'Large documents open fast. Search, thumbnails, outline, zoom, rotate, two-page spread, dark theme.'],
  ['Mark up', 'Highlight, underline, strike out, notes, text boxes, freehand and shapes. Comments with replies you can resolve.'],
  ['Fill forms', 'Type into interactive fields, then flatten them when you’re finished.'],
  ['Sign', 'Draw or type a signature, or certify the file with a digital signature using your own certificate. Open any signed PDF to see who signed it and whether it changed since.'],
  ['Redact', 'Mark an area, a text selection or every match of a search. The text is removed from the file.'],
  ['Fix text', 'Correct a typo or a figure in place, in a matching typeface where one is available.'],
  ['Scan', 'Scanned pages are detected when you open them, and one click makes them searchable.'],
  ['Pages', 'Reorder, rotate, delete and extract pages. Insert another PDF. Add a watermark, page numbers or Bates numbers.'],
  ['Convert and tidy', 'Split, compress, crop and flatten. Turn pages into images and images into a PDF. Compare two versions. Add or remove a password. Strip hidden data.'],
  ['Work together', 'Share a link to edit at the same time, see where others are, and suggest changes for the owner to accept.'],
] as const;

const WHERE = [
  ['Where the file is processed', 'On their server, after you upload it', 'In your browser, or in the desktop app'],
  ['Account', 'Often required for larger files', 'None'],
  ['Redaction', 'Varies; some only draw a box', 'Characters are removed from the file'],
  ['Signatures', 'Usually a picture of a signature', 'A real digital signature you can verify'],
  ['Source code', 'Closed', 'Open, Apache-2.0'],
] as const;

const NOT = [
  'It doesn’t reflow paragraphs. Text edits change one line at a time; PDF isn’t a word processor.',
  'It doesn’t convert Word, Excel or PowerPoint files. That needs a server, and this tool doesn’t have one.',
  'Restricting permissions limits what readers allow. It doesn’t stop someone opening the file; use a password for that.',
  'A self-signed digital signature is valid but anonymous. Use your own certificate when the signer’s identity matters.',
];

export function App() {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <a className="brand" href="#main" aria-label="Casual PDF, home">
          <img src={`${BASE}logo.svg`} alt="" width={26} height={26} />
          <span>Casual PDF</span>
        </a>
        <nav aria-label="Primary" className="top__nav">
          <a href="#can">Features</a>
          <a href="#developers">Developers</a>
          <a href="#faq">Questions</a>
          <a href={REPO_URL}>Source</a>
        </nav>
        <ThemeToggle />
        <a className="btn btn--blue btn--small" href={EDITOR_URL}>
          Open the editor
        </a>
      </header>

      <main id="main">
        <article className="sheet">
          <header className="lede">
            <h1>Edit PDFs without sending them anywhere.</h1>
            <p className="lede__sub">
              Casual PDF opens, marks up, signs, redacts and scans your documents on your own computer. Nothing is uploaded, and there’s no
              account.
            </p>
            <p className="lede__actions">
              <a className="btn btn--blue" href={EDITOR_URL}>
                Open the editor
              </a>
              <a className="btn btn--quiet" href={REPO_URL}>
                Read the source
              </a>
            </p>
          </header>

          <Shot name="editor" eager className="shot--bleed" alt="The Casual PDF editor with a rental agreement open, a highlighted clause and a comment thread in the side panel." />

          <section aria-labelledby="redact-title">
            <h2 id="redact-title">Redaction that removes the words</h2>
            <p>
              A black rectangle over text hides nothing: copy the page and the words are still there. Casual PDF deletes the marked characters
              from the page and keeps everything else as real, selectable text. Try it:
            </p>
            <RedactionDemo />
          </section>

          <section id="can" aria-labelledby="can-title">
            <h2 id="can-title">What you can do</h2>
            <dl className="can">
              {CAN.map(([k, v]) => (
                <div key={k} className="can__row">
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>

          <Shot name="sign" className="shot--bleed" alt="The signature details dialog reporting a valid signature: the document is unchanged since signing and the signature checks out." />

          <section aria-labelledby="where-title">
            <h2 id="where-title">Where your file goes</h2>
            <p>Most online PDF tools upload your document to process it. Here is the difference.</p>
            <div className="table-scroll">
              <table className="where">
                <thead>
                  <tr>
                    <th scope="col">
                      <span className="sr-only">Question</span>
                    </th>
                    <th scope="col">Upload-based tools</th>
                    <th scope="col">Casual PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {WHERE.map(([q, them, us]) => (
                    <tr key={q}>
                      <th scope="row">{q}</th>
                      <td>{them}</td>
                      <td>{us}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="aside">
              Two features use a network, and only when you turn them on: co-editing syncs annotations and comments through a server, and Ask AI
              runs on a local model in the desktop app or on a server your team sets up.
            </p>
          </section>

          <section aria-labelledby="not-title">
            <h2 id="not-title">What it doesn’t do</h2>
            <ul className="not">
              {NOT.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </section>

          <section id="developers" aria-labelledby="dev-title">
            <h2 id="dev-title">For developers</h2>
            <p>
              The editor is a React component. The same PDFium engine renders pages in the browser, in the desktop app and in yours, so a document
              looks the same everywhere.
            </p>
            <pre className="code" aria-label="Example code" tabIndex={0}>
              <code>{`import { CasualPdf } from '@casualoffice/pdf';

<CasualPdf
  src="/contracts/agreement.pdf"
  mode="edit"
  onEdited={() => setDirty(true)}
/>`}</code>
            </pre>
            <p className="aside">
              Signing, verification, redaction, OCR and each tool are separate imports, loaded only when used. The package is used from the
              repository today; an npm release is planned.
            </p>
          </section>

          <section id="faq" aria-labelledby="faq-title">
            <h2 id="faq-title">Questions</h2>
            {FAQ.map((f) => (
              <details key={f.q} className="faq">
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </section>

          <footer className="sheet__end">
            <p>
              Casual PDF is free and open source under the Apache-2.0 license. <a href={REPO_URL}>Read the code on GitHub</a>, or{' '}
              <a href={EDITOR_URL}>open the editor</a>.
            </p>
          </footer>
        </article>
      </main>

      <footer className="foot">
        <span>Screenshots show the real editor with a fictional document.</span>
        <a href={`${REPO_URL}/blob/main/LICENSE`}>License</a>
      </footer>
    </>
  );
}
