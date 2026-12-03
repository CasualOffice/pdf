# Casual PDF conversion service

This is an optional, self-hosted server that gives the web editor Office ⇄ PDF
conversion, PDF/A, and PDF/A and PDF/UA validation. Run it on your own machine
or next to your collaboration server. Files are handled in memory for one
request and are never stored or logged.

```sh
cd services/convert
cp .env.example .env      # set CONVERT_TOKEN (openssl rand -hex 32) and CONVERT_CORS_ORIGINS
docker compose up -d
curl http://localhost:8090/health
```

Then, in the editor, open **All tools → Convert**, enter the server address
and token in the settings shown there, and choose **Save and connect**. To
point every user of a build at your server, set `VITE_CONVERT_URL` (and
optionally `VITE_CONVERT_TOKEN`) when building the editor.

The desktop app doesn't need this service for conversion. It uses LibreOffice
on the same computer. It only needs the service for validation, Markdown, and
web-page capture.

## What it does

| Endpoint | Does | Engine |
| --- | --- | --- |
| `POST /v1/to-pdf` | DOCX/DOC/ODT/RTF/TXT, XLSX/XLS/ODS/CSV, PPTX/PPT/ODP to PDF (optionally `pdfa`, `pdfua`) | Gotenberg + LibreOffice |
| | HTML (single file) and Markdown to PDF | Gotenberg + Chromium |
| `POST /v1/url-to-pdf` | A public web page to PDF. Private, loopback and link-local addresses are refused | Gotenberg + Chromium |
| `POST /v1/pdfa` | PDF to PDF/A-1b, 2b (default) or 3b | Gotenberg + LibreOffice |
| `POST /v1/from-pdf` | PDF to DOCX or PPTX | LibreOffice PDF import, run inside the API container |
| `POST /v1/validate` | PDF/A-1a/1b/2a/2b/2u/3a/3b/3u/4, PDF/UA-1/2. Returns veraPDF's JSON report | veraPDF REST |
| `GET /v1/capabilities` | What this server can do. Also confirms the token works | |
| `GET /health`, `GET /openapi.json` | Health check and the OpenAPI 3.1 document (no token needed) | |

What to expect from each conversion:

- **PDF to Word or PowerPoint** keeps the look of each page, but every line
  becomes a positioned text box. That's fine for copying or small fixes. It
  isn't reflowable prose.
- **PDF to Excel** isn't done here. LibreOffice has no PDF-to-spreadsheet
  import, so the editor rebuilds the table on the user's device instead.
- **PDF/A conversion** re-creates the file with LibreOffice. Fonts get
  embedded, colours get tagged and XMP metadata is added. Form fields,
  comments and signatures may be flattened or dropped. The editor tells the
  user to keep their original.

## Configuration (`.env`)

| Variable | Default | |
| --- | --- | --- |
| `CONVERT_TOKEN` | (required) | Shared bearer token. The API refuses to start without one (`CONVERT_ALLOW_NO_AUTH=1` is for local development only) |
| `CONVERT_CORS_ORIGINS` | `https://pdf.casualoffice.org` | Editor origins allowed to call the API, comma-separated (`*` allows any) |
| `CONVERT_MAX_MB` | `50` | Upload size limit. Larger files get 413 before any work starts |
| `CONVERT_TIMEOUT_S` | `120` | Time limit per conversion, applied to both the API and Gotenberg |
| `CONVERT_MAX_CONCURRENT` | `4` | Busy limit. Extra requests get 503 with `Retry-After` |
| `CONVERT_URL_ENABLED` | `true` | Turns web-page capture on or off |
| `CONVERT_PORT` | `8090` | Published port |

Put the API behind your usual TLS reverse proxy, the same way as the
collaboration server.

## Licence boundary

- **Our code** (`src/`) is Apache-2.0 and has no npm dependencies.
- **Gotenberg** (Apache-2.0) runs in its own container. It drives
  **LibreOffice** (MPL-2.0) and **Chromium** (BSD) inside that container.
- **veraPDF** (GPL-3.0+ / MPL-2.0+ dual licence) runs in its own container,
  `verapdf/rest`.
- The API image installs LibreOffice from Debian and runs `soffice` as a child
  process.

Nothing copyleft is linked into or bundled with Casual PDF's code. All the
pieces talk over HTTP or a process boundary, and none of them ships inside the
editor.

## Security notes

- Every `/v1/*` call needs `Authorization: Bearer <CONVERT_TOKEN>`, compared in
  constant time.
- Gotenberg and veraPDF aren't published. veraPDF sits on an internal network
  with no outbound route. Gotenberg runs with `--chromium-deny-private-ips`,
  `--libreoffice-deny-private-ips`, download-from turned off and webhooks
  turned off.
- Uploaded file names are never forwarded or logged. Gotenberg receives
  `document.<ext>`. Every response sends `Cache-Control: no-store`, and
  LibreOffice's scratch space is a tmpfs.

## Development and tests

```sh
node --experimental-strip-types src/main.ts         # Node ≥ 22.6, needs CONVERT_TOKEN
node --experimental-transform-types --test ../../tools/render-parity/verify-convert-service.test.ts
node ../../tools/render-parity/verify-convert-docker.mjs   # full stack; skips without Docker
```
