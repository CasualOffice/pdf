// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * veraPDF JSON report → a readable list grouped by clause, each with a plain
 * explanation of what the rule means and how it is usually fixed. Pure.
 *
 * Shape (veraPDF-rest 1.30, `Accept: application/json`):
 *   report.jobs[0].validationResult[0] = { compliant, profileName, statement,
 *     details: { passedRules, failedRules, failedChecks, ruleSummaries: [
 *       { specification, clause, testNumber, failedChecks, description, object, checks: [{ context }] } ] } }
 * A job that couldn't be parsed carries `taskResult` / `taskException` instead.
 */

export interface RuleFailure {
  testNumber: number;
  description: string;
  failedChecks: number;
  /** Where (veraPDF object paths), first few only. */
  locations: string[];
  /** 1-based pages the failures were found on, when the path names one. */
  pages: number[];
}

export interface ClauseGroup {
  /** e.g. "6.2.11.4.1" */
  clause: string;
  specification: string;
  /** Plain title, e.g. "Fonts must be embedded". */
  title: string;
  /** What it means, in plain words. */
  explanation: string;
  /** Typical fix. */
  fix?: string;
  failedChecks: number;
  rules: RuleFailure[];
}

export interface ValidationReport {
  compliant: boolean;
  profileName: string;
  standard: 'PDF/A' | 'PDF/UA' | 'other';
  statement: string;
  passedRules: number;
  failedRules: number;
  failedChecks: number;
  groups: ClauseGroup[];
  /** veraPDF couldn't validate the file at all. */
  error?: string;
}

interface Hint { title: string; explanation: string; fix?: string }

const PDFA_FIX_CONVERT = 'Use “Convert to PDF/A”, which rebuilds the file to the standard.';

/** Longest-prefix match on the clause. PDF/A = ISO 19005-1/2/3/4. */
const PDFA_HINTS: [string, Hint][] = [
  ['6.1.2', { title: 'File header', explanation: 'The file must start with a valid PDF header followed by a comment of binary bytes.', fix: PDFA_FIX_CONVERT }],
  ['6.1.3', { title: 'File identifier and trailer', explanation: 'The file needs a permanent ID and must not be encrypted.', fix: PDFA_FIX_CONVERT }],
  ['6.1.4', { title: 'Cross-reference table', explanation: 'The internal index of objects is malformed.', fix: PDFA_FIX_CONVERT }],
  ['6.1.7', { title: 'Streams', explanation: 'Some data streams use features archives don’t allow (external files, or LZW compression).', fix: PDFA_FIX_CONVERT }],
  ['6.1.13', { title: 'Size limits', explanation: 'Something in the file exceeds a size limit readers are guaranteed to support.' }],
  ['6.2.2', { title: 'Output intent (colour profile)', explanation: 'An archive must state which colour profile its colours are meant for, so they look the same in 50 years.', fix: PDFA_FIX_CONVERT }],
  ['6.2.3', { title: 'Colour spaces', explanation: 'Device-dependent colours (plain RGB/CMYK) are used without an embedded colour profile.', fix: PDFA_FIX_CONVERT }],
  ['6.2.4', { title: 'Colour spaces', explanation: 'Device-dependent colours (plain RGB/CMYK/Gray) are used without a matching colour profile.', fix: PDFA_FIX_CONVERT }],
  ['6.2.5', { title: 'Graphics state', explanation: 'A drawing setting (transfer functions, halftones…) that archives don’t allow is used.' }],
  ['6.2.8', { title: 'Images', explanation: 'An image uses a setting archives don’t allow (alternates, interpolation, or an unsupported compression).' }],
  ['6.2.9', { title: 'Form XObjects', explanation: 'A reusable drawing block uses a feature archives don’t allow.' }],
  ['6.2.10', { title: 'Transparency', explanation: 'Transparency is used in a way this PDF/A level doesn’t allow (PDF/A-1 forbids it entirely).', fix: 'Convert to PDF/A-2b or -3b, which allow transparency.' }],
  ['6.2.11', { title: 'Fonts must be embedded', explanation: 'Every font used to draw text must be inside the file, so it displays identically anywhere.', fix: PDFA_FIX_CONVERT }],
  ['6.3', { title: 'Fonts must be embedded', explanation: 'Every font used to draw text must be inside the file, with correct widths and character mapping.', fix: PDFA_FIX_CONVERT }],
  ['6.4', { title: 'Transparency', explanation: 'PDF/A-1 doesn’t allow transparency (soft masks, blend modes).', fix: 'Convert to PDF/A-2b or -3b, which allow transparency.' }],
  ['6.5', { title: 'Annotations', explanation: 'Comments, links or form fields lack a fixed appearance, or are hidden/non-printing in a way archives don’t allow.', fix: 'Flatten annotations and forms, then convert again.' }],
  ['6.6.1', { title: 'Actions and scripts', explanation: 'JavaScript, launching other files, or other actions aren’t allowed in an archive.', fix: 'Remove scripts and actions (Flatten), then convert again.' }],
  ['6.6.2', { title: 'Document metadata (XMP)', explanation: 'The archive must carry standard XMP metadata describing it and declaring the PDF/A level.', fix: PDFA_FIX_CONVERT }],
  ['6.6.3', { title: 'Document metadata (XMP)', explanation: 'The XMP metadata doesn’t match the document information (title, author, dates).', fix: PDFA_FIX_CONVERT }],
  ['6.6.4', { title: 'PDF/A identification', explanation: 'The metadata must declare which PDF/A part and level the file claims.', fix: PDFA_FIX_CONVERT }],
  ['6.7', { title: 'Document metadata (XMP)', explanation: 'The XMP metadata is missing, malformed, or doesn’t match the document information.', fix: PDFA_FIX_CONVERT }],
  ['6.8', { title: 'Embedded files', explanation: 'Attached files aren’t allowed at this level (PDF/A-2 only allows attached PDF/A files; PDF/A-3 allows any with a description).', fix: 'Remove attachments, or convert to PDF/A-3b.' }],
  ['6.9', { title: 'Interactive forms', explanation: 'Form fields must have fixed appearances and no dynamic (XFA) forms.', fix: 'Flatten the form, then convert again.' }],
  ['6.1', { title: 'File structure', explanation: 'A low-level structural requirement of the file format isn’t met.', fix: PDFA_FIX_CONVERT }],
  ['6.2', { title: 'Graphics', explanation: 'Something on a page is drawn in a way archives don’t allow.' }],
  ['6.6', { title: 'Metadata and actions', explanation: 'Metadata is missing, or the file contains actions archives don’t allow.' }],
];

/** PDF/UA-1 = ISO 14289-1 (accessibility). */
const PDFUA_HINTS: [string, Hint][] = [
  ['5', { title: 'PDF/UA identification', explanation: 'The metadata must declare that the file conforms to PDF/UA.' }],
  ['7.1', { title: 'Tagging and reading structure', explanation: 'Screen readers need every piece of content to be tagged (heading, paragraph, figure…) or marked as decoration, with a document title shown in the window.', fix: 'Re-export from the source document with “tagged PDF” / accessibility turned on.' }],
  ['7.2', { title: 'Text language and characters', explanation: 'The document language must be set, and every character must map to real Unicode text so it can be read aloud.', fix: 'Set the document language; re-export with tagging on.' }],
  ['7.3', { title: 'Images need alternative text', explanation: 'Figures must have a short text description for people who can’t see them.', fix: 'Add alt text to images in the source document, then re-export.' }],
  ['7.4', { title: 'Headings', explanation: 'Headings must be tagged and nested in order (H1, then H2…).' }],
  ['7.5', { title: 'Tables', explanation: 'Tables must have header cells so a screen reader can announce rows and columns.' }],
  ['7.6', { title: 'Lists', explanation: 'Lists must be tagged as lists with list items.' }],
  ['7.7', { title: 'Mathematical expressions', explanation: 'Formulas need an alternative text description.' }],
  ['7.9', { title: 'Notes and references', explanation: 'Footnotes and endnotes must be tagged with unique IDs.' }],
  ['7.10', { title: 'Optional content', explanation: 'Layers must have names and must not hide tagged content.' }],
  ['7.11', { title: 'Embedded files', explanation: 'Attached files need a description.' }],
  ['7.15', { title: 'XFA forms', explanation: 'Dynamic (XFA) forms aren’t accessible.' }],
  ['7.16', { title: 'Security', explanation: 'Encryption must not block assistive technology from reading the content.', fix: 'Allow “content accessibility” in the permissions, or remove the restriction.' }],
  ['7.18', { title: 'Annotations', explanation: 'Comments, links and form fields must be tagged, with a description, in reading order.' }],
  ['7.20', { title: 'XObjects', explanation: 'Reference XObjects aren’t allowed.' }],
  ['7.21', { title: 'Fonts', explanation: 'Fonts must be embedded with correct character mapping so text can be read aloud.' }],
];

function hintFor(standard: ValidationReport['standard'], clause: string): Hint | null {
  const table = standard === 'PDF/UA' ? PDFUA_HINTS : PDFA_HINTS;
  let best: Hint | null = null;
  let bestLen = -1;
  for (const [prefix, h] of table) {
    if ((clause === prefix || clause.startsWith(`${prefix}.`)) && prefix.length > bestLen) { best = h; bestLen = prefix.length; }
  }
  return best;
}

export function compareClauses(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? -1) - (pb[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

const pageOf = (ctx: string): number | null => {
  const m = /pages\[(\d+)\]/.exec(ctx);
  return m ? Number(m[1]) + 1 : null;
};

/** Shorten "root/document[0]/pages[0](4 0 obj PDPage)/contentStream[0]/operators[20]/font[0](Helvetica-Bold)" → "Page 1 · font Helvetica-Bold". */
export function describeLocation(ctx: string): string {
  const page = pageOf(ctx);
  const named = [...ctx.matchAll(/\/([a-zA-Z]+)\[\d+\]\(([^)]*)\)/g)].filter((m) => m[1] !== 'pages' && !/ obj /.test(m[2]));
  const last = named[named.length - 1];
  const what = last ? `${last[1].replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} ${last[2]}` : '';
  const parts = [page ? `Page ${page}` : ctx === 'root' || /^root\/document\[0\]$/.test(ctx) ? 'Whole document' : '', what].filter(Boolean);
  return parts.join(' · ') || ctx;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function normalizeVeraPdf(raw: unknown): ValidationReport {
  const job = obj(arr(obj(obj(raw).report).jobs)[0]);
  const vrRaw = job.validationResult;
  const vr = obj(Array.isArray(vrRaw) ? vrRaw[0] : vrRaw);
  const profileName = String(vr.profileName ?? '');
  const standard: ValidationReport['standard'] = /PDF\/UA/i.test(profileName) ? 'PDF/UA' : /PDF\/A/i.test(profileName) ? 'PDF/A' : 'other';
  if (!vr.details) {
    // e.g. taskException: { exception: "Couldn't parse stream", type: "PARSE", exceptionMessage }
    const ex = obj(job.taskException ?? arr(job.taskResult)[0] ?? job.taskResult);
    const kind = String(ex.type ?? '');
    const msg = kind === 'PARSE'
      ? 'This file is damaged or isn’t a valid PDF.'
      : String(ex.exception ?? ex.exceptionMessage ?? ex.message ?? 'The validator could not read this file.');
    return { compliant: false, profileName, standard, statement: '', passedRules: 0, failedRules: 0, failedChecks: 0, groups: [], error: msg };
  }
  const details = obj(vr.details);
  const byClause = new Map<string, ClauseGroup>();
  for (const r of arr(details.ruleSummaries).map(obj)) {
    if (String(r.status ?? r.ruleStatus ?? '').toLowerCase() === 'passed') continue;
    const clause = String(r.clause ?? '?');
    const specification = String(r.specification ?? '');
    const key = `${specification}|${clause}`;
    let g = byClause.get(key);
    if (!g) {
      const hint = hintFor(standard, clause);
      g = {
        clause, specification,
        title: hint?.title ?? `Clause ${clause}`,
        explanation: hint?.explanation ?? '',
        fix: hint?.fix,
        failedChecks: 0, rules: [],
      };
      byClause.set(key, g);
    }
    const checks = arr(r.checks).map(obj).filter((c) => String(c.status ?? 'failed') !== 'passed');
    const contexts = checks.map((c) => String(c.context ?? '')).filter(Boolean);
    const failed = Number(r.failedChecks ?? checks.length) || checks.length;
    g.failedChecks += failed;
    g.rules.push({
      testNumber: Number(r.testNumber ?? 0),
      description: String(r.description ?? ''),
      failedChecks: failed,
      locations: [...new Set(contexts.map(describeLocation))].slice(0, 5),
      pages: [...new Set(contexts.map(pageOf).filter((p): p is number => p != null))].sort((a, b) => a - b),
    });
  }
  const groups = [...byClause.values()].sort((a, b) => compareClauses(a.clause, b.clause));
  for (const g of groups) g.rules.sort((a, b) => a.testNumber - b.testNumber);
  return {
    compliant: vr.compliant === true,
    profileName,
    standard,
    statement: String(vr.statement ?? ''),
    passedRules: Number(details.passedRules ?? 0),
    failedRules: Number(details.failedRules ?? groups.reduce((n, g) => n + g.rules.length, 0)),
    failedChecks: Number(details.failedChecks ?? groups.reduce((n, g) => n + g.failedChecks, 0)),
    groups,
  };
}
