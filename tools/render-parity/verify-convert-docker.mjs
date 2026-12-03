// Integration: the real conversion stack (services/convert/docker-compose.yml —
// our API + Gotenberg + veraPDF). Spins it up, converts a generated DOCX → PDF,
// a plain PDF → PDF/A-2b, validates both (FAIL for the plain PDF, PASS for the
// PDF/A), and PDF → Word, then tears it down.
//
// SKIPS (exit 0, clear message) when Docker isn't available.
// Usage: node tools/render-parity/verify-convert-docker.mjs   (KEEP=1 leaves it running)
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const svcDir = resolve(here, '../../services/convert');
const port = Number(process.env.CONVERT_PORT || 18090);
const TOKEN = 'integration-test-token';
const env = { ...process.env, CONVERT_TOKEN: TOKEN, CONVERT_PORT: String(port), CONVERT_CORS_ORIGINS: 'http://localhost:5173' };
const compose = (...args) => execFileSync('docker', ['compose', '-p', 'cpdf-convert-it', ...args], { cwd: svcDir, env, stdio: 'inherit' });

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0 || spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status !== 0) {
  console.log('SKIP: Docker (with the compose plugin) is not available — the conversion-service integration test needs it.');
  process.exit(0);
}

// ── A minimal real DOCX (STORE zip) ──────────────────────────────────────────
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (d) => { let c = ~0 >>> 0; for (const b of d) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return ~c >>> 0; };
function zip(files) {
  const parts = []; const central = []; let off = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name); const d = Buffer.from(text); const crc = crc32(d);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(l, n, d); central.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
const docx = zip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ['word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Casual PDF integration test</w:t></w:r></w:p></w:body></w:document>'],
]);

const plain = await PDFDocument.create();
const font = await plain.embedFont(StandardFonts.Helvetica);
plain.addPage([612, 792]).drawText('Plain PDF, not PDF/A', { x: 72, y: 700, size: 18, font });
const plainPdf = await plain.save();

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const base = `http://127.0.0.1:${port}`;
const auth = { Authorization: `Bearer ${TOKEN}` };
const call = async (path, fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) typeof v === 'string' ? f.append(k, v) : f.append(k, new Blob([v[1]]), v[0]);
  return fetch(base + path, { method: 'POST', headers: auth, body: f });
};
const compliant = async (pdf, profile) => {
  const r = await call('/v1/validate', { file: ['x.pdf', pdf], profile });
  const j = await r.json();
  return j.report.jobs[0].validationResult[0].compliant;
};

try {
  compose('up', '-d', '--build');
  let up = false;
  for (let i = 0; i < 90 && !up; i++) {
    try { up = (await fetch(`${base}/health`)).ok; } catch { /* starting */ }
    if (!up) await new Promise((r) => setTimeout(r, 2000));
  }
  assert(up, '/health reports ok (Gotenberg + veraPDF up)');
  assert((await fetch(`${base}/v1/capabilities`)).status === 401, 'token required');

  const r1 = await call('/v1/to-pdf', { file: ['Letter.docx', docx] });
  const pdf = new Uint8Array(await r1.arrayBuffer());
  assert(r1.status === 200 && Buffer.from(pdf.subarray(0, 5)).toString() === '%PDF-', `DOCX → PDF (${pdf.length} bytes)`);

  assert(await compliant(plainPdf, '2b') === false, 'plain PDF FAILS PDF/A-2b validation');
  const r2 = await call('/v1/pdfa', { file: ['plain.pdf', plainPdf], level: '2b' });
  const pdfa = new Uint8Array(await r2.arrayBuffer());
  assert(r2.status === 200, `PDF → PDF/A-2b (${pdfa.length} bytes)`);
  assert(await compliant(pdfa, '2b') === true, 'converted file PASSES PDF/A-2b validation');

  const r3 = await call('/v1/from-pdf', { file: ['x.pdf', plainPdf], to: 'docx' });
  const out = new Uint8Array(await r3.arrayBuffer());
  assert(r3.status === 200 && out[0] === 0x50 && out[1] === 0x4b, 'PDF → Word (a .docx zip)');
} catch (e) {
  console.log('FAIL:', e?.message || e);
  failed = true;
} finally {
  if (!process.env.KEEP) { try { compose('down', '-v'); } catch { /* best effort */ } }
}
process.exit(failed ? 1 : 0);
