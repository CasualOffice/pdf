// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Local document conversion for the Casual PDF desktop app.
//!
//! Runs the user's **installed LibreOffice** (`soffice --headless`) as a separate
//! process — LibreOffice (MPL-2.0) is never linked or bundled — to convert:
//!
//! * Word / Excel / PowerPoint / ODF / RTF / TXT / CSV / HTML → PDF (optionally PDF/A);
//! * PDF → PDF/A-1b / 2b / 3b (needs LibreOffice ≥ 7.4 for the level option);
//! * PDF → Word (`.docx`) / PowerPoint (`.pptx`) via LibreOffice's PDF import
//!   (layout-preserving frames, not reflowable text — say so in the UI).
//!
//! Every run uses its own temp directory and LibreOffice profile (safe to run
//! in parallel, never touches the user's LibreOffice settings) and deletes it
//! afterwards. Runs are bounded by a timeout and killed when it expires.
//!
//! ```no_run
//! use casual_pdf_convert::{convert, Target, PdfaLevel};
//! let docx = std::fs::read("report.docx").unwrap();
//! let pdf = convert(&docx, "docx", Target::Pdf).unwrap();
//! let archived = convert(&pdf, "pdf", Target::PdfA(PdfaLevel::A2b)).unwrap();
//! ```
//!
//! Wiring into Tauri (in the desktop app — see README.md): expose
//! [`info`] as `convert_info` and [`convert`] as `convert_document`.

use std::ffi::OsString;
use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Where to send people who don't have LibreOffice yet.
pub const DOWNLOAD_URL: &str = "https://www.libreoffice.org/download/download-libreoffice/";

/// Default upper bound for one conversion.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// PDF/A conformance level LibreOffice can write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdfaLevel {
    A1b,
    A2b,
    A3b,
}

impl PdfaLevel {
    /// LibreOffice's `SelectPdfVersion` value (1 = PDF/A-1b, 2 = -2b, 3 = -3b).
    fn select_version(self) -> u8 {
        match self {
            PdfaLevel::A1b => 1,
            PdfaLevel::A2b => 2,
            PdfaLevel::A3b => 3,
        }
    }

    /// Parse "1b" / "2b" / "3b" (also "PDF/A-2b").
    pub fn parse(s: &str) -> Option<Self> {
        let s = s.trim().to_ascii_lowercase();
        let s = s.trim_start_matches("pdf/a-").trim_start_matches("pdf/a");
        match s {
            "1b" => Some(Self::A1b),
            "2b" => Some(Self::A2b),
            "3b" => Some(Self::A3b),
            _ => None,
        }
    }
}

/// What to produce.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Pdf,
    PdfA(PdfaLevel),
    Docx,
    Pptx,
}

impl Target {
    /// Parse the bridge's `to` string: `pdf`, `pdfa` (+ level), `docx`, `pptx`.
    pub fn parse(to: &str, pdfa_level: Option<&str>) -> Option<Self> {
        match to.trim().to_ascii_lowercase().as_str() {
            "pdf" => Some(Target::Pdf),
            "pdfa" => Some(Target::PdfA(
                pdfa_level
                    .and_then(PdfaLevel::parse)
                    .unwrap_or(PdfaLevel::A2b),
            )),
            "docx" => Some(Target::Docx),
            "pptx" => Some(Target::Pptx),
            _ => None,
        }
    }

    fn ext(self) -> &'static str {
        match self {
            Target::Pdf | Target::PdfA(_) => "pdf",
            Target::Docx => "docx",
            Target::Pptx => "pptx",
        }
    }
}

/// Which LibreOffice application opens a source format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum App {
    Writer,
    WriterWeb,
    Calc,
    Impress,
    Draw,
}

fn app_for(from: &str) -> Option<App> {
    Some(match from {
        "doc" | "docx" | "odt" | "rtf" | "txt" => App::Writer,
        "html" | "htm" => App::WriterWeb,
        "xls" | "xlsx" | "ods" | "csv" => App::Calc,
        "ppt" | "pptx" | "odp" => App::Impress,
        "pdf" => App::Draw,
        _ => return None,
    })
}

#[derive(Debug)]
pub enum ConvertError {
    /// LibreOffice isn't installed (offer [`DOWNLOAD_URL`] or a conversion server).
    NotInstalled,
    /// This source/target pair isn't something LibreOffice can do.
    Unsupported(String),
    /// PDF/A level selection needs LibreOffice ≥ 7.4.
    NeedsNewerLibreOffice {
        found: String,
    },
    Timeout(Duration),
    /// LibreOffice ran but produced no output (message is its stderr tail).
    Failed(String),
    Io(io::Error),
}

impl fmt::Display for ConvertError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConvertError::NotInstalled => write!(f, "LibreOffice is not installed on this device"),
            ConvertError::Unsupported(m) => write!(f, "{m}"),
            ConvertError::NeedsNewerLibreOffice { found } => write!(
                f,
                "PDF/A conversion needs LibreOffice 7.4 or newer (found {found})"
            ),
            ConvertError::Timeout(d) => write!(f, "conversion timed out after {}s", d.as_secs()),
            ConvertError::Failed(m) => write!(f, "LibreOffice could not convert this file: {m}"),
            ConvertError::Io(e) => write!(f, "file error: {e}"),
        }
    }
}

impl std::error::Error for ConvertError {}

impl From<io::Error> for ConvertError {
    fn from(e: io::Error) -> Self {
        ConvertError::Io(e)
    }
}

/// An installed LibreOffice.
#[derive(Debug, Clone)]
pub struct Soffice {
    pub path: PathBuf,
    /// e.g. "7.6.4.1"; `None` when the binary doesn't print it (Windows GUI build).
    pub version: Option<String>,
}

/// Parse "LibreOffice 7.3.7.2 30(Build:2)" → "7.3.7.2".
pub fn parse_version(out: &str) -> Option<String> {
    out.split_whitespace()
        .find(|w| {
            w.chars().next().is_some_and(|c| c.is_ascii_digit())
                && w.contains('.')
                && w.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
        .map(str::to_string)
}

fn major_minor(v: &str) -> Option<(u32, u32)> {
    let mut it = v.split('.').map(|p| p.parse::<u32>().ok());
    Some((it.next()??, it.next()??))
}

impl Soffice {
    /// Find LibreOffice: `$CASUAL_PDF_SOFFICE`, then `PATH`, then the standard
    /// install locations for macOS / Windows / Linux.
    pub fn detect() -> Option<Soffice> {
        candidates()
            .into_iter()
            .find(|p| p.is_file())
            .map(Soffice::at)
    }

    /// Use a specific `soffice` binary (reads its version).
    pub fn at(path: PathBuf) -> Soffice {
        let version = version_of(&path);
        Soffice { path, version }
    }

    /// Choosing a PDF/A level from the command line (JSON filter options)
    /// arrived in LibreOffice 7.4; older versions silently write plain PDF.
    /// Unknown version (Windows GUI binary prints nothing) → assume current.
    pub fn supports_pdfa(&self) -> bool {
        match self.version.as_deref().and_then(major_minor) {
            Some((maj, min)) => maj > 7 || (maj == 7 && min >= 4),
            None => true,
        }
    }

    /// Convert `input` (a file of format `from`, by extension) to `to`.
    pub fn convert(
        &self,
        input: &[u8],
        from: &str,
        to: Target,
        timeout: Duration,
    ) -> Result<Vec<u8>, ConvertError> {
        let from = from.trim().trim_start_matches('.').to_ascii_lowercase();
        if matches!(to, Target::PdfA(_)) && !self.supports_pdfa() {
            return Err(ConvertError::NeedsNewerLibreOffice {
                found: self.version.clone().unwrap_or_default(),
            });
        }
        let work = TempDir::new()?;
        let input_path = work.path().join(format!("document.{from}"));
        std::fs::write(&input_path, input)?;
        let out_dir = work.path().join("out");
        std::fs::create_dir_all(&out_dir)?;
        let args = soffice_args(
            &work.path().join("profile"),
            &out_dir,
            &input_path,
            &from,
            to,
        )?;

        let mut child = Command::new(&self.path)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        let started = Instant::now();
        let status = loop {
            if let Some(s) = child.try_wait()? {
                break s;
            }
            if started.elapsed() > timeout {
                let _ = child.kill();
                let _ = child.wait();
                return Err(ConvertError::Timeout(timeout));
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let mut stderr = String::new();
        if let Some(mut e) = child.stderr.take() {
            use std::io::Read;
            let _ = e.read_to_string(&mut stderr);
        }
        let out = out_dir.join(format!("document.{}", to.ext()));
        match std::fs::read(&out) {
            Ok(bytes) if !bytes.is_empty() => Ok(bytes),
            _ => {
                let tail: String = stderr
                    .lines()
                    .filter(|l| !l.contains("javaldx"))
                    .collect::<Vec<_>>()
                    .join(" ");
                Err(ConvertError::Failed(if tail.trim().is_empty() {
                    format!("no output (exit status {status})")
                } else {
                    tail.chars()
                        .rev()
                        .take(300)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect()
                }))
            }
        }
    }
}

/// Build the `soffice` argument list. Pure (unit-tested).
pub fn soffice_args(
    profile_dir: &Path,
    out_dir: &Path,
    input: &Path,
    from: &str,
    to: Target,
) -> Result<Vec<OsString>, ConvertError> {
    let app = app_for(from)
        .ok_or_else(|| ConvertError::Unsupported(format!("“.{from}” files can’t be converted")))?;
    let mut infilter: Option<&str> = match from {
        "txt" => Some("Text (encoded):UTF8"),
        "csv" => Some("CSV:44,34,76"), // comma, double quote, UTF-8
        _ => None,
    };
    let convert_to: String = match (app, to) {
        (App::Draw, Target::Pdf) => {
            return Err(ConvertError::Unsupported(
                "the file is already a PDF".into(),
            ))
        }
        (App::Draw, Target::PdfA(l)) => {
            infilter = Some("draw_pdf_import");
            pdf_export("draw_pdf_Export", Some(l))
        }
        (App::Draw, Target::Docx) => {
            infilter = Some("writer_pdf_import");
            "docx:MS Word 2007 XML".into()
        }
        (App::Draw, Target::Pptx) => {
            infilter = Some("impress_pdf_import");
            "pptx:Impress MS PowerPoint 2007 XML".into()
        }
        (_, Target::Docx | Target::Pptx) => {
            return Err(ConvertError::Unsupported(
                "only PDFs can be converted to Word or PowerPoint here".into(),
            ))
        }
        (app, Target::Pdf | Target::PdfA(_)) => {
            let filter = match app {
                App::Writer => "writer_pdf_Export",
                App::WriterWeb => "writer_web_pdf_Export",
                App::Calc => "calc_pdf_Export",
                App::Impress => "impress_pdf_Export",
                App::Draw => unreachable!(),
            };
            pdf_export(
                filter,
                match to {
                    Target::PdfA(l) => Some(l),
                    _ => None,
                },
            )
        }
    };
    let mut args: Vec<OsString> = vec![
        format!("-env:UserInstallation={}", file_url(profile_dir)).into(),
        "--headless".into(),
        "--invisible".into(),
        "--norestore".into(),
        "--nologo".into(),
        "--nodefault".into(),
        "--nolockcheck".into(),
    ];
    if let Some(f) = infilter {
        args.push(format!("--infilter={f}").into());
    }
    args.push("--convert-to".into());
    args.push(convert_to.into());
    args.push("--outdir".into());
    args.push(out_dir.as_os_str().to_owned());
    args.push(input.as_os_str().to_owned());
    Ok(args)
}

fn pdf_export(filter: &str, pdfa: Option<PdfaLevel>) -> String {
    match pdfa {
        None => format!("pdf:{filter}"),
        Some(l) => format!(
            "pdf:{filter}:{{\"SelectPdfVersion\":{{\"type\":\"long\",\"value\":\"{}\"}}}}",
            l.select_version()
        ),
    }
}

/// `file://` URL for LibreOffice's `-env:UserInstallation`.
pub fn file_url(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let mut enc = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            ' ' => enc.push_str("%20"),
            '%' => enc.push_str("%25"),
            '#' => enc.push_str("%23"),
            '?' => enc.push_str("%3F"),
            c => enc.push(c),
        }
    }
    if enc.starts_with('/') {
        format!("file://{enc}")
    } else {
        format!("file:///{enc}") // C:/Users/…
    }
}

fn version_of(path: &Path) -> Option<String> {
    // On Windows soffice.exe is a GUI binary; soffice.com prints to the console.
    let console = path.with_extension("com");
    let bin = if cfg!(windows) && console.is_file() {
        console
    } else {
        path.to_path_buf()
    };
    let out = Command::new(bin)
        .arg("--version")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

fn candidates() -> Vec<PathBuf> {
    let mut c: Vec<PathBuf> = Vec::new();
    if let Some(p) = std::env::var_os("CASUAL_PDF_SOFFICE") {
        c.push(PathBuf::from(p));
    }
    let names: &[&str] = if cfg!(windows) {
        &["soffice.exe"]
    } else {
        &["soffice", "libreoffice"]
    };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for n in names {
                c.push(dir.join(n));
            }
        }
    }
    if cfg!(target_os = "macos") {
        c.push("/Applications/LibreOffice.app/Contents/MacOS/soffice".into());
        if let Some(home) = std::env::var_os("HOME") {
            c.push(PathBuf::from(home).join("Applications/LibreOffice.app/Contents/MacOS/soffice"));
        }
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
            if let Some(pf) = std::env::var_os(var) {
                c.push(
                    PathBuf::from(pf)
                        .join("LibreOffice")
                        .join("program")
                        .join("soffice.exe"),
                );
            }
        }
    } else {
        c.push("/usr/lib/libreoffice/program/soffice".into());
        c.push("/usr/lib64/libreoffice/program/soffice".into());
        c.push("/snap/bin/libreoffice".into());
        if let Ok(rd) = std::fs::read_dir("/opt") {
            let mut opt: Vec<PathBuf> = rd
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .is_some_and(|n| n.to_string_lossy().starts_with("libreoffice"))
                })
                .map(|p| p.join("program").join("soffice"))
                .collect();
            opt.sort();
            opt.reverse(); // newest version directory first
            c.extend(opt);
        }
    }
    c
}

/// What the desktop UI needs to know (serialise this in the Tauri command).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Info {
    pub available: bool,
    pub version: Option<String>,
    pub pdfa: bool,
    pub path: Option<PathBuf>,
    pub download_url: &'static str,
}

/// Detect LibreOffice and report what it can do.
pub fn info() -> Info {
    match Soffice::detect() {
        Some(s) => Info {
            available: true,
            pdfa: s.supports_pdfa(),
            version: s.version,
            path: Some(s.path),
            download_url: DOWNLOAD_URL,
        },
        None => Info {
            available: false,
            version: None,
            pdfa: false,
            path: None,
            download_url: DOWNLOAD_URL,
        },
    }
}

/// Convert with the detected LibreOffice and [`DEFAULT_TIMEOUT`].
pub fn convert(input: &[u8], from: &str, to: Target) -> Result<Vec<u8>, ConvertError> {
    Soffice::detect()
        .ok_or(ConvertError::NotInstalled)?
        .convert(input, from, to, DEFAULT_TIMEOUT)
}

/// A private scratch directory removed on drop (no file outlives a conversion).
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> io::Result<TempDir> {
        static N: AtomicU64 = AtomicU64::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let p = std::env::temp_dir().join(format!(
            "casual-pdf-convert-{}-{nanos}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&p)?;
        Ok(TempDir(p))
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(from: &str, to: Target) -> Vec<String> {
        soffice_args(
            Path::new("/tmp/p"),
            Path::new("/tmp/o"),
            Path::new("/tmp/document.x"),
            from,
            to,
        )
        .unwrap()
        .into_iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
    }

    #[test]
    fn office_to_pdf_uses_the_right_export_filter() {
        assert!(args("docx", Target::Pdf).contains(&"pdf:writer_pdf_Export".to_string()));
        assert!(args("xlsx", Target::Pdf).contains(&"pdf:calc_pdf_Export".to_string()));
        assert!(args("pptx", Target::Pdf).contains(&"pdf:impress_pdf_Export".to_string()));
        assert!(args("html", Target::Pdf).contains(&"pdf:writer_web_pdf_Export".to_string()));
        let a = args("docx", Target::Pdf);
        assert_eq!(a[0], "-env:UserInstallation=file:///tmp/p");
        assert!(a.contains(&"--headless".to_string()));
        assert_eq!(a.last().unwrap(), "/tmp/document.x");
    }

    #[test]
    fn text_and_csv_are_read_as_utf8() {
        assert!(args("txt", Target::Pdf).contains(&"--infilter=Text (encoded):UTF8".to_string()));
        assert!(args("csv", Target::Pdf).contains(&"--infilter=CSV:44,34,76".to_string()));
    }

    #[test]
    fn pdfa_selects_the_level() {
        let a = args("pdf", Target::PdfA(PdfaLevel::A2b));
        assert!(a.contains(&"--infilter=draw_pdf_import".to_string()));
        assert!(a.contains(
            &r#"pdf:draw_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"2"}}"#.to_string()
        ));
        let b = args("docx", Target::PdfA(PdfaLevel::A1b));
        assert!(b
            .iter()
            .any(|x| x.starts_with("pdf:writer_pdf_Export:") && x.contains("\"1\"")));
    }

    #[test]
    fn pdf_to_office_uses_import_filters() {
        let a = args("pdf", Target::Docx);
        assert!(a.contains(&"--infilter=writer_pdf_import".to_string()));
        assert!(a.contains(&"docx:MS Word 2007 XML".to_string()));
        let b = args("pdf", Target::Pptx);
        assert!(b.contains(&"--infilter=impress_pdf_import".to_string()));
    }

    #[test]
    fn rejects_what_libreoffice_cannot_do() {
        let e = |from: &str, to| {
            soffice_args(Path::new("/p"), Path::new("/o"), Path::new("/i"), from, to).is_err()
        };
        assert!(e("pdf", Target::Pdf));
        assert!(e("docx", Target::Docx));
        assert!(e("exe", Target::Pdf));
    }

    #[test]
    fn parses_targets_versions_and_urls() {
        assert_eq!(
            Target::parse("pdfa", Some("3b")),
            Some(Target::PdfA(PdfaLevel::A3b))
        );
        assert_eq!(
            Target::parse("pdfa", None),
            Some(Target::PdfA(PdfaLevel::A2b))
        );
        assert_eq!(Target::parse("xlsx", None), None);
        assert_eq!(PdfaLevel::parse("PDF/A-1b"), Some(PdfaLevel::A1b));
        assert_eq!(
            parse_version("LibreOffice 7.3.7.2 30(Build:2)\n"),
            Some("7.3.7.2".into())
        );
        assert_eq!(
            parse_version("LibreOffice 24.8.4.2 480(Build:2)"),
            Some("24.8.4.2".into())
        );
        let old = Soffice {
            path: "/x".into(),
            version: Some("7.3.7.2".into()),
        };
        let new = Soffice {
            path: "/x".into(),
            version: Some("24.2.1.1".into()),
        };
        assert!(!old.supports_pdfa());
        assert!(new.supports_pdfa());
        assert_eq!(
            file_url(Path::new("C:\\Users\\a b\\p")),
            "file:///C:/Users/a%20b/p"
        );
    }

    /// Runs only when LibreOffice is installed (skips otherwise).
    #[test]
    fn converts_text_to_pdf_and_pdf_to_docx_when_installed() {
        let Some(s) = Soffice::detect() else {
            eprintln!("skipping: LibreOffice (soffice) not installed");
            return;
        };
        let pdf = s
            .convert(
                b"Hello from Casual PDF\nsecond line\n",
                "txt",
                Target::Pdf,
                DEFAULT_TIMEOUT,
            )
            .expect("txt -> pdf");
        assert!(pdf.starts_with(b"%PDF-"));
        let docx = s
            .convert(&pdf, "pdf", Target::Docx, DEFAULT_TIMEOUT)
            .expect("pdf -> docx");
        assert!(docx.starts_with(b"PK"), "docx is a zip");
        if s.supports_pdfa() {
            let a = s
                .convert(&pdf, "pdf", Target::PdfA(PdfaLevel::A2b), DEFAULT_TIMEOUT)
                .expect("pdf -> pdf/a");
            let text = String::from_utf8_lossy(&a);
            assert!(text.contains("pdfaid:part"), "declares PDF/A in XMP");
        } else {
            assert!(matches!(
                s.convert(&pdf, "pdf", Target::PdfA(PdfaLevel::A2b), DEFAULT_TIMEOUT),
                Err(ConvertError::NeedsNewerLibreOffice { .. })
            ));
        }
    }
}
