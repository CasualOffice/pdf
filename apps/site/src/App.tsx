// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Casual PDF marketing page. Every claim here maps to a shipped feature in the
// repo (see CLAUDE.md status); limits are stated, not hidden.
import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  Code2,
  FileLock2,
  FileSearch,
  FileSignature,
  Github,
  HardDrive,
  Highlighter,
  Layers,
  Monitor,
  Moon,
  Sparkles,
  Sun,
  Users,
  EyeOff,
} from 'lucide-react';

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
    <button type="button" className="iconbtn" onClick={toggle} aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}>
      {dark ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
    </button>
  );
}

function Shot({ name, alt, eager = false }: { name: string; alt: string; eager?: boolean }) {
  return (
    <figure className="shot">
      <img
        src={`${BASE}shots/${name}.webp`}
        alt={alt}
        width={2880}
        height={1800}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
      />
    </figure>
  );
}

function Feature({
  id,
  eyebrow,
  title,
  children,
  shot,
  alt,
  flip = false,
}: {
  id: string;
  eyebrow: string;
  title: string;
  children: ReactNode;
  shot: string;
  alt: string;
  flip?: boolean;
}) {
  return (
    <section className={`feature${flip ? ' feature--flip' : ''}`} aria-labelledby={`${id}-title`}>
      <div className="feature__text">
        <p className="eyebrow">{eyebrow}</p>
        <h2 id={`${id}-title`}>{title}</h2>
        {children}
      </div>
      <Shot name={shot} alt={alt} />
    </section>
  );
}

const MORE = [
  { icon: Layers, title: 'Organize pages', body: 'Reorder by dragging, rotate, delete, extract a selection to a new PDF, or insert another PDF.' },
  { icon: FileSearch, title: 'Watermark, headers, Bates', body: 'Diagonal watermarks, header and footer bands with page numbers and dates, and sequential Bates stamps.' },
  { icon: FileLock2, title: 'Permissions', body: 'AES-256 restrictions on printing, copying and editing for compliant readers. It limits actions, not who can open the file.' },
  { icon: Users, title: 'Co-editing', body: 'Share a link and edit together: live presence, cursors, comments and suggestions an owner can accept or reject.' },
  { icon: Sparkles, title: 'Ask this PDF', body: 'Chat with the document: summaries with page citations, search, PII detection, and redaction marks for you to review.' },
  { icon: Highlighter, title: 'Quick text edits', body: 'Fix a typo or a figure in place, keeping a matching typeface where one is available. One line at a time, no paragraph reflow.' },
];

export function App() {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="nav">
        <div className="wrap nav__inner">
          <a className="brand" href="#top" aria-label="Casual PDF, home">
            <img src={`${BASE}logo.svg`} alt="" width={28} height={28} />
            <span>Casual PDF</span>
          </a>
          <nav aria-label="Primary" className="nav__links">
            <a href="#features">Features</a>
            <a href="#privacy">Privacy</a>
            <a href="#developers">Developers</a>
            <a href="#faq">FAQ</a>
            <a href={REPO_URL}>GitHub</a>
          </nav>
          <div className="nav__end">
            <ThemeToggle />
            <a className="btn btn--primary btn--sm" href={EDITOR_URL}>
              Open the editor
            </a>
          </div>
        </div>
      </header>

      <main id="main">
        <section className="hero" id="top" aria-labelledby="hero-title">
          <div className="wrap hero__text">
            <p className="eyebrow">Open-source PDF editor</p>
            <h1 id="hero-title">Edit, sign and redact PDFs without uploading them anywhere.</h1>
            <p className="lede">
              Casual PDF runs in your browser and as a desktop app. Your documents are opened, edited and saved on your own
              device, not sent to a conversion server.
            </p>
            <div className="cta">
              <a className="btn btn--primary" href={EDITOR_URL}>
                Open the editor <ArrowRight size={18} aria-hidden="true" />
              </a>
              <a className="btn btn--ghost" href={REPO_URL}>
                <Github size={18} aria-hidden="true" /> Source on GitHub
              </a>
            </div>
            <p className="fine">Free. No account. Apache-2.0.</p>
          </div>
          <div className="wrap hero__shot">
            <Shot
              eager
              name="editor"
              alt="The Casual PDF editor in Edit mode: a rental agreement with a highlighted payment clause and a comment thread in the side panel."
            />
          </div>
        </section>

        <div className="wrap" id="features">
          <Feature
            id="annotate"
            eyebrow="Review"
            title="Mark up, comment and fill in"
            shot="editor"
            alt="A highlighted clause and a threaded comment with a reply."
          >
            <p>
              Highlight, underline, draw, add notes, text boxes and images. Comments are threaded, can be resolved, and can be
              pinned to a passage. Interactive form fields fill in place. Everything you add is written into the PDF when you
              download it, so it opens the same in any reader.
            </p>
            <p>View, Suggest and Edit are separate modes, so reading a document never changes it by accident.</p>
          </Feature>

          <Feature
            id="sign"
            eyebrow="Signatures"
            title="Signatures anyone can verify"
            shot="sign"
            alt="The signature details dialog reporting a valid signature: content digest matches and the signature is cryptographically valid, with a self-signed certificate caveat."
            flip
          >
            <p>
              Draw or type a visible signature, and certify the document with a standard PKCS#7 digital signature. Use your own
              certificate (.p12 / .pfx, read locally and never uploaded) or a generated one.
            </p>
            <p>
              Open a signed PDF and the built-in verifier checks it: is the document intact since signing, is the signature
              mathematically valid, and who issued the certificate. It tells you plainly when a certificate is self-signed.
            </p>
          </Feature>

          <Feature
            id="redact"
            eyebrow="Redaction"
            title="Redaction that removes the text"
            shot="redact"
            alt="Two redaction marks over a renter's address and a bank account number, with an Apply redactions bar."
          >
            <p>
              A black box drawn over text hides nothing: the words are still in the file. Casual PDF deletes the marked glyphs
              from the page content, keeps the rest of the page as real, selectable text, and falls back to flattening a page
              when it cannot prove the region is clean.
            </p>
            <p>Mark by dragging, from a text selection, or every match of a search. Nothing is removed until you apply.</p>
          </Feature>

          <Feature
            id="ocr"
            eyebrow="OCR"
            title="Scans become searchable, on your device"
            shot="ocr"
            alt="A scanned invoice with a banner: this PDF looks scanned, with a Make searchable button."
            flip
          >
            <p>
              Open a scanned document and the editor notices. One click runs text recognition in a background worker on your
              own machine and adds an invisible text layer, so the page looks the same but you can search, select and copy.
            </p>
            <p>The recognition models are downloaded once and cached; your pages are never sent anywhere to be read.</p>
          </Feature>

          <section className="more" aria-labelledby="more-title">
            <h2 id="more-title">And the rest of the job</h2>
            <ul className="grid">
              {MORE.map(({ icon: I, title, body }) => (
                <li key={title} className="card">
                  <I size={22} aria-hidden="true" className="card__icon" />
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="band" id="privacy" aria-labelledby="privacy-title">
          <div className="wrap band__inner">
            <div>
              <p className="eyebrow">Privacy</p>
              <h2 id="privacy-title">Your files stay on your device</h2>
              <p>
                Most online PDF tools upload your document to their servers to edit, sign or convert it. Casual PDF does that
                work locally: rendering, editing, redaction, signing and OCR run in your browser through WebAssembly, or natively
                in the desktop app.
              </p>
            </div>
            <ul className="checks">
              <li>
                <HardDrive size={20} aria-hidden="true" />
                <span>
                  <strong>Local by default.</strong> Opening a file reads it into the page; nothing is uploaded.
                </span>
              </li>
              <li>
                <Users size={20} aria-hidden="true" />
                <span>
                  <strong>Sharing is opt-in.</strong> Co-editing syncs annotations and comments through a collaboration server
                  only when you start a session.
                </span>
              </li>
              <li>
                <Sparkles size={20} aria-hidden="true" />
                <span>
                  <strong>AI runs where you choose.</strong> A local model in the desktop app, or your own team server. There is
                  no hidden third-party call.
                </span>
              </li>
              <li>
                <EyeOff size={20} aria-hidden="true" />
                <span>
                  <strong>Removal, not covering.</strong> Redacted text is deleted from the bytes you download.
                </span>
              </li>
            </ul>
          </div>
        </section>

        <div className="wrap">
          <section className="feature feature--flip" id="developers" aria-labelledby="dev-title">
            <div className="feature__text">
              <p className="eyebrow">Desktop and developers</p>
              <h2 id="dev-title">One engine on the web, the desktop and in your app</h2>
              <p>
                The same PDFium engine renders every page everywhere, so a document looks identical in the browser and the
                desktop app. The desktop app (Tauri) works offline, opens .pdf files from your system and saves with crash
                recovery.
              </p>
              <p>
                The editor is also a React component, <code>@casualoffice/pdf</code>, with the viewer, signing, verification,
                redaction and OCR available as separate entry points so you only load what you use.
              </p>
              <ul className="pills" aria-label="Available on">
                <li>
                  <Monitor size={16} aria-hidden="true" /> Web
                </li>
                <li>
                  <HardDrive size={16} aria-hidden="true" /> Desktop
                </li>
                <li>
                  <Code2 size={16} aria-hidden="true" /> React SDK
                </li>
              </ul>
            </div>
            <figure className="code" aria-label="Embedding example">
              <figcaption>App.tsx</figcaption>
              <pre tabIndex={0}>
                <code>{`import { CasualPdf } from '@casualoffice/pdf';

export function ContractReview() {
  return (
    <CasualPdf
      src="/contracts/rental-agreement.pdf"
      mode="edit"
      onEdited={() => setDirty(true)}
    />
  );
}`}</code>
              </pre>
            </figure>
          </section>

          <Feature
            id="dark"
            eyebrow="Built to be used all day"
            title="Calm, keyboard-friendly, light or dark"
            shot="dark"
            alt="The editor in its dark theme with a document open."
          >
            <p>
              One tool strip that never rearranges itself, a command palette (⌘K) that reaches every action, full keyboard
              support and screen-reader labels, and a dark theme that keeps the page itself readable.
            </p>
          </Feature>

          <section className="faq" id="faq" aria-labelledby="faq-title">
            <h2 id="faq-title">Questions</h2>
            <dl>
              {FAQ.map(({ q, a }) => (
                <div key={q} className="faq__item">
                  <dt>{q}</dt>
                  <dd>{a}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="oss" aria-labelledby="oss-title">
            <Github size={28} aria-hidden="true" className="oss__icon" />
            <h2 id="oss-title">Open source, Apache-2.0</h2>
            <p>
              Read the code, run it yourself, or build on it. Casual PDF is built from permissively licensed parts: PDFium,
              pdf-lib, Yjs, PaddleOCR models and fonts under the SIL Open Font License.
            </p>
            <div className="cta cta--center">
              <a className="btn btn--primary" href={EDITOR_URL}>
                Open the editor <ArrowRight size={18} aria-hidden="true" />
              </a>
              <a className="btn btn--ghost" href={REPO_URL}>
                <FileSignature size={18} aria-hidden="true" /> Read the source
              </a>
            </div>
          </section>
        </div>
      </main>

      <footer className="footer">
        <div className="wrap footer__inner">
          <div className="brand brand--muted">
            <img src={`${BASE}logo.svg`} alt="" width={22} height={22} />
            <span>Casual PDF</span>
          </div>
          <nav aria-label="Footer">
            <a href={EDITOR_URL}>Editor</a>
            <a href={REPO_URL}>GitHub</a>
            <a href={`${REPO_URL}/blob/main/LICENSE`}>License</a>
          </nav>
          <p className="footer__note">Screenshots show the real editor working on a fictional document.</p>
        </div>
      </footer>
    </>
  );
}
