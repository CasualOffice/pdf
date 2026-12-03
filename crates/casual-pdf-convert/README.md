# casual-pdf-convert

Local Office ⇄ PDF and PDF/A conversion for the Casual PDF desktop app. It runs
the user's **installed LibreOffice** (`soffice --headless`) as a separate
process. LibreOffice (MPL-2.0) is never linked or bundled. This crate has no
dependencies.

| From | To | Notes |
| --- | --- | --- |
| docx doc odt rtf txt, xlsx xls ods csv, pptx ppt odp, html | PDF or PDF/A-1b/2b/3b | Same engine Gotenberg uses on the server |
| pdf | PDF/A-1b/2b/3b | Needs LibreOffice 7.4 or newer (older versions ignore the level and write plain PDF) |
| pdf | docx, pptx | Uses LibreOffice's PDF import. Text lands in positioned frames, so it looks like the PDF but doesn't reflow |

PDF to Excel isn't here because LibreOffice has no PDF-to-spreadsheet import.
The editor does that one itself (`@casualoffice/pdf/convert` `pdfToExcel`, which arrives with the
conversion service in PR #124).
Validation (veraPDF) isn't here either. It runs on the self-hosted service.

## Wiring into the desktop app (`apps/desktop`)

The web editor's desktop bridge (`apps/web/src/desk-bridge-bootstrap.ts`) calls
two optional commands. A shell build without them still works: the editor falls
back to the conversion server, or explains how to enable conversion.

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ConvertInfo { available: bool, version: Option<String>, pdfa: bool, download_url: String }

#[tauri::command]
async fn convert_info() -> ConvertInfo {
    let i = tauri::async_runtime::spawn_blocking(casual_pdf_convert::info).await.unwrap();
    ConvertInfo { available: i.available, version: i.version, pdfa: i.pdfa, download_url: i.download_url.into() }
}

#[tauri::command]
async fn convert_document(bytes: Vec<u8>, from: String, to: String, pdfa: Option<String>) -> Result<tauri::ipc::Response, String> {
    let target = casual_pdf_convert::Target::parse(&to, pdfa.as_deref()).ok_or("unsupported target")?;
    tauri::async_runtime::spawn_blocking(move || casual_pdf_convert::convert(&bytes, &from, target))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}
```

Set `CASUAL_PDF_SOFFICE` to point at a specific `soffice` binary. Otherwise
`PATH` and the standard macOS, Windows and Linux install locations are searched.

## Tests

`cargo test -p casual-pdf-convert` checks argument building. If LibreOffice is
installed, it also runs a real TXT → PDF → DOCX (and PDF/A on 7.4 or newer)
round trip. Without LibreOffice that test prints a skip message and passes.
