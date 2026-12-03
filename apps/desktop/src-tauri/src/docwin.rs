// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Document windows: one top-level window per PDF.
//!
//! Every window is labelled `doc-N` and loads the editor at
//! `index.html?desk=1[&file=<path>]&theme=system` — the same URL contract the
//! Casual Office shell uses (there it's mounted under `/pdf/`), so
//! `desk-bridge-bootstrap.ts` runs unchanged. Opening a file that is already
//! open focuses its window; opening a file while an untouched, empty window is
//! showing (the welcome screen) loads it into that window instead of leaving a
//! stray blank window behind.
//!
//! `open_document_window` and the unsaved-changes close guard are adapted from
//! `CasualOffice/desktop` `apps/shell/src-tauri/src/lib.rs` (commit `aae377d`,
//! Apache-2.0); the command name and its `{ kind, filePath }` arguments are
//! unchanged so the bridge's `openFile()` and drag-drop work as-is.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::files::{self, DirtyState};

static WINDOW_SEQ: AtomicU32 = AtomicU32::new(0);

/// Windows created WITHOUT a file that have not been edited or bound to a path
/// since. Such a window may be reused for the next opened file.
#[derive(Default)]
pub struct PristineState {
    labels: Mutex<HashSet<String>>,
}

/// The bridge sends `kind: 'pdf'` (shared contract with the multi-editor shell).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DocKind {
    Pdf,
}

pub fn mark_touched(app: &AppHandle, label: &str) {
    app.state::<PristineState>()
        .labels
        .lock()
        .unwrap()
        .remove(label);
}

/// A window got a real on-disk path (Save As): no longer reusable; watch it.
pub fn mark_bound(app: &AppHandle, label: &str, path: &str) {
    mark_touched(app, label);
    files::stop_file_watch(app, label);
    files::start_file_watch(app, label, path);
}

fn is_pristine(app: &AppHandle, label: &str) -> bool {
    app.state::<PristineState>()
        .labels
        .lock()
        .unwrap()
        .contains(label)
}

fn is_dirty(app: &AppHandle, label: &str) -> bool {
    app.state::<DirtyState>()
        .flags
        .lock()
        .unwrap()
        .get(label)
        .copied()
        .unwrap_or(false)
}

/// Percent-encode a path for the `file=` query value.
pub fn urlencoding_lite(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Query string for a document window (no leading `?`).
fn query_for(file: Option<&str>) -> String {
    let mut q = String::from("desk=1");
    if let Some(p) = file {
        q.push_str("&file=");
        q.push_str(&urlencoding_lite(p));
    }
    q.push_str("&theme=system");
    q
}

fn title_for(file: Option<&str>) -> String {
    match file {
        Some(p) => format!(
            "{} — Casual PDF",
            Path::new(p)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(p)
        ),
        None => "Casual PDF".to_string(),
    }
}

/// The decoded `file` query param of a window, if any.
fn window_file(window: &WebviewWindow) -> Option<String> {
    window.url().ok().and_then(|url| {
        url.query_pairs()
            .find(|(k, _)| k == "file")
            .map(|(_, v)| v.into_owned())
    })
}

fn doc_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let mut v: Vec<WebviewWindow> = app
        .webview_windows()
        .into_values()
        .filter(|w| w.label().starts_with("doc-"))
        .collect();
    v.sort_by_key(|w| w.label().to_string());
    v
}

fn focus(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Normalise a path argument: strip a `file://` prefix, resolve relative paths
/// against `cwd`, canonicalise when it exists.
pub fn normalize_path(arg: &str, cwd: Option<&Path>) -> PathBuf {
    let raw = if let Ok(url) = tauri::Url::parse(arg) {
        if url.scheme() == "file" {
            url.to_file_path().unwrap_or_else(|_| PathBuf::from(arg))
        } else {
            PathBuf::from(arg)
        }
    } else {
        PathBuf::from(arg)
    };
    let abs = if raw.is_absolute() {
        raw
    } else {
        match cwd {
            Some(c) => c.join(raw),
            None => std::env::current_dir().map(|c| c.join(&raw)).unwrap_or(raw),
        }
    };
    let canon = std::fs::canonicalize(&abs).unwrap_or(abs);
    // Windows canonicalize yields `\\?\C:\…` verbatim paths; strip the prefix
    // so titles, recents and the dialogs see an ordinary path.
    #[cfg(windows)]
    {
        let s = canon.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return PathBuf::from(rest.to_string());
            }
        }
    }
    canon
}

/// PDF paths among process arguments (skipping argv[0] and flags).
pub fn pdf_args(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| normalize_path(a, cwd))
        .filter(|p| files::is_pdf_path(&p.to_string_lossy()))
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Create a new document window (optionally bound to `file`).
pub fn create_window(app: &AppHandle, file: Option<&str>) -> Result<WebviewWindow, String> {
    let id = WINDOW_SEQ.fetch_add(1, Ordering::SeqCst);
    let label = format!("doc-{id}");
    let url = format!("index.html?{}", query_for(file));
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(title_for(file))
        .inner_size(1280.0, 880.0)
        .min_inner_size(720.0, 480.0)
        .resizable(true)
        .center()
        .focused(true)
        // Start hidden; shown when the page has loaded so the first frame is the
        // editor, not WebKitGTK's blank initial surface.
        .visible(false)
        .on_page_load(|win, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                focus(&win);
            }
        })
        // Links to the web (About, docs, …) open in the system browser; the
        // webview itself only ever shows the bundled editor.
        .on_navigation(move |url| {
            if is_app_url(url) {
                return true;
            }
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .build()
        .map_err(|e| e.to_string())?;

    attach_unsaved_guard(app, &window);
    match file {
        Some(p) => {
            files::touch_recent(app, p);
            files::start_file_watch(app, &label, p);
        }
        None => {
            app.state::<PristineState>()
                .labels
                .lock()
                .unwrap()
                .insert(label.clone());
        }
    }
    Ok(window)
}

/// URLs that belong to the bundled app (custom protocol or the dev server).
fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "blob" | "data" | "about" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some("tauri.localhost") | Some("localhost") | Some("127.0.0.1")
        ),
        _ => false,
    }
}

/// Load `file` into an existing window (reusing an empty welcome window).
fn load_into(app: &AppHandle, window: &WebviewWindow, file: &str) -> Result<(), String> {
    let mut url = window.url().map_err(|e| e.to_string())?;
    url.set_query(Some(&query_for(Some(file))));
    url.set_fragment(None);
    mark_touched(app, window.label());
    window.navigate(url).map_err(|e| e.to_string())?;
    let _ = window.set_title(&title_for(Some(file)));
    files::touch_recent(app, file);
    files::stop_file_watch(app, window.label());
    files::start_file_watch(app, window.label(), file);
    focus(window);
    Ok(())
}

/// Open `path`: focus its window if already open, else reuse an untouched empty
/// window, else create a new one. `prefer` is the window that asked (if any).
pub fn open_path(
    app: &AppHandle,
    path: &str,
    prefer: Option<&WebviewWindow>,
) -> Result<String, String> {
    if !files::is_pdf_path(path) {
        return Err(format!("not a PDF: {path}"));
    }
    let target = std::fs::canonicalize(path).ok();
    let same_file = |candidate: &str| match &target {
        Some(t) => std::fs::canonicalize(candidate).ok().as_ref() == Some(t),
        None => candidate == path,
    };
    let windows = doc_windows(app);
    for w in &windows {
        if window_file(w).is_some_and(|f| same_file(&f)) {
            focus(w);
            return Ok(w.label().to_string());
        }
    }
    let reusable = |w: &WebviewWindow| is_pristine(app, w.label()) && !is_dirty(app, w.label());
    let candidate = prefer
        .filter(|w| reusable(w))
        .cloned()
        .or_else(|| windows.iter().find(|w| reusable(w)).cloned());
    if let Some(w) = candidate {
        load_into(app, &w, path)?;
        return Ok(w.label().to_string());
    }
    create_window(app, Some(path)).map(|w| w.label().to_string())
}

/// Focus the most recent document window, or open an empty one.
pub fn focus_or_new(app: &AppHandle) {
    if let Some(w) = doc_windows(app).pop() {
        focus(&w);
    } else if let Err(e) = create_window(app, None) {
        eprintln!("window: {e}");
    }
}

/// The window the user is looking at (for menu commands).
pub fn focused_doc_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = doc_windows(app);
    windows
        .iter()
        .find(|w| w.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| windows.last().cloned())
}

/// Bridge command (shared contract with the Casual Office shell): open a file
/// in its own window. `kind` is always `'pdf'` here.
#[tauri::command]
pub async fn open_document_window(
    app: AppHandle,
    window: WebviewWindow,
    kind: DocKind,
    file_path: Option<String>,
) -> Result<String, String> {
    let DocKind::Pdf = kind;
    match file_path {
        Some(p) => {
            let p = normalize_path(&p, None).to_string_lossy().into_owned();
            open_path(&app, &p, Some(&window))
        }
        None => create_window(&app, None).map(|w| w.label().to_string()),
    }
}

/// Prompt before closing a window with unsaved edits; a clean window always
/// closes freely. The dialog runs off the UI thread (blocking_show).
fn attach_unsaved_guard(app: &AppHandle, window: &WebviewWindow) {
    let handle = app.clone();
    let win = window.clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            if !is_dirty(&handle, &label) {
                return;
            }
            api.prevent_close();
            let dlg_handle = handle.clone();
            let dlg_win = win.clone();
            let dlg_label = label.clone();
            std::thread::spawn(move || {
                let confirmed = dlg_handle
                    .dialog()
                    .message("You have unsaved changes. Close without saving?")
                    .title("Casual PDF")
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "Close without saving".into(),
                        "Cancel".into(),
                    ))
                    .blocking_show();
                if confirmed {
                    dlg_handle
                        .state::<DirtyState>()
                        .flags
                        .lock()
                        .unwrap()
                        .remove(&dlg_label);
                    let _ = dlg_win.destroy();
                }
            });
        }
        tauri::WindowEvent::Destroyed => {
            handle
                .state::<DirtyState>()
                .flags
                .lock()
                .unwrap()
                .remove(&label);
            mark_touched(&handle, &label);
            files::stop_file_watch(&handle, &label);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_encodes_path() {
        assert_eq!(
            query_for(Some("/home/me/My File.pdf")),
            "desk=1&file=/home/me/My%20File.pdf&theme=system"
        );
        assert_eq!(query_for(None), "desk=1&theme=system");
    }

    #[cfg(unix)]
    #[test]
    fn pdf_args_filters_flags_and_non_pdfs() {
        let dir = std::env::temp_dir();
        let args = vec![
            "casual-pdf".to_string(),
            "--flag".to_string(),
            "notes.txt".to_string(),
            "/abs/a.pdf".to_string(),
            "rel/b.PDF".to_string(),
        ];
        let out = pdf_args(&args, Some(&dir));
        assert_eq!(out.len(), 2);
        assert_eq!(out[0], "/abs/a.pdf");
        assert!(out[1].ends_with("rel/b.PDF"));
    }

    #[cfg(unix)]
    #[test]
    fn file_urls_become_paths() {
        let p = normalize_path("file:///tmp/x%20y.pdf", None);
        assert_eq!(p, PathBuf::from("/tmp/x y.pdf"));
    }

    #[test]
    fn app_urls_are_recognised() {
        let ok = |s: &str| is_app_url(&tauri::Url::parse(s).unwrap());
        assert!(ok("tauri://localhost/index.html?desk=1"));
        assert!(ok("http://tauri.localhost/index.html"));
        assert!(ok("http://127.0.0.1:5273/"));
        assert!(!ok("https://github.com/CasualOffice/pdf"));
    }
}
