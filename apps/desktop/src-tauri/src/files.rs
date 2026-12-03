// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Native file I/O behind the editor's desk bridge
//! (`apps/web/src/desk-bridge-bootstrap.ts`).
//!
//! ATTRIBUTION: copied from the Casual Office desktop shell —
//! `CasualOffice/desktop` `apps/shell/src-tauri/src/lib.rs` (commit `aae377d`,
//! Apache-2.0, same organisation) — with the docx/sheets-only parts removed.
//! The command NAMES and ARGUMENT SHAPES are kept identical on purpose: the same
//! `desk-bridge-bootstrap.ts` drives both this standalone app and the shell, so
//! a rename here would silently break one of them. Behavioural fixes should be
//! made in both places.
//!
//! Contents: chunked load (`document_size` / `read_document_chunk`), atomic
//! chunked save (`begin_save_document` → `write_save_chunk`* →
//! `commit_save_document`), crash-recovery sidecars (`write_recovery` /
//! `read_recovery` / `clear_recovery`), recent files (`add_recent_file`), native
//! pickers (`pick_save_path` / `pick_open_document`), the per-window dirty flag
//! (`set_window_dirty`) and the external-change file watcher.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

pub const MAX_RECENTS: usize = 20;

// ---- State ------------------------------------------------------------------

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RecentFile {
    pub path: String,
    pub last_opened: u64,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Default)]
pub struct RecentsState {
    pub list: Mutex<Vec<RecentFile>>,
}

/// In-progress chunked saves: real path → the temp sibling being written.
#[derive(Default)]
pub struct SaveState {
    in_progress: Mutex<HashMap<String, PathBuf>>,
}

/// Per-window unsaved-changes flag, keyed by window label (`doc-N`).
#[derive(Default)]
pub struct DirtyState {
    pub flags: Mutex<HashMap<String, bool>>,
}

/// Per-window file watchers (dropped — and the watch stopped — with the window).
#[derive(Default)]
pub struct WatchState {
    watchers: Mutex<HashMap<String, RecommendedWatcher>>,
}

/// True if any document window holds unsaved edits.
pub fn any_dirty(app: &AppHandle) -> bool {
    app.state::<DirtyState>()
        .flags
        .lock()
        .unwrap()
        .values()
        .any(|d| *d)
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---- External-change watcher -------------------------------------------------

/// Map a `notify` event to the coarse kind the editor cares about.
fn classify_fs_event(kind: &EventKind) -> Option<&'static str> {
    use notify::event::{ModifyKind, RenameMode};
    match kind {
        EventKind::Remove(_) => Some("removed"),
        EventKind::Modify(ModifyKind::Name(RenameMode::From))
        | EventKind::Modify(ModifyKind::Name(RenameMode::To))
        | EventKind::Modify(ModifyKind::Name(RenameMode::Both))
        | EventKind::Modify(ModifyKind::Name(RenameMode::Any)) => Some("renamed"),
        EventKind::Modify(ModifyKind::Data(_)) | EventKind::Modify(ModifyKind::Any) => {
            Some("modified")
        }
        _ => None,
    }
}

/// Watch the file behind window `label`; on remove/rename/modify emit
/// `deskapp://file-changed` `{ kind, path }` (the bridge re-dispatches it as a
/// DOM `deskapp:file-changed` event). Best effort — never blocks an open.
pub fn start_file_watch(app: &AppHandle, label: &str, path: &str) {
    let watch_path = std::path::Path::new(path).to_path_buf();
    // Watch the parent dir: a watch on the file's inode stops firing once the
    // file is renamed/deleted — exactly the case we most need to detect.
    let watch_target = match watch_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => watch_path.clone(),
    };
    let app_for_cb = app.clone();
    let label_for_cb = label.to_string();
    let path_for_cb = path.to_string();
    let watched_file = watch_path.clone();

    let mut watcher =
        match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            let Some(kind) = classify_fs_event(&event.kind) else {
                return;
            };
            if !event.paths.iter().any(|p| p == &watched_file) {
                return;
            }
            if kind == "removed" {
                if let Some(state) = app_for_cb.try_state::<RecentsState>() {
                    let mut list = state.list.lock().unwrap();
                    let before = list.len();
                    list.retain(|r| r.path != path_for_cb);
                    if list.len() != before {
                        let _ = save_recents(&app_for_cb, list.as_slice());
                    }
                }
            }
            if let Some(window) = app_for_cb.get_webview_window(&label_for_cb) {
                let _ = window.emit(
                    "deskapp://file-changed",
                    serde_json::json!({ "kind": kind, "path": path_for_cb }),
                );
            }
        }) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("file-watch: could not create watcher for {path}: {e}");
                return;
            }
        };
    if let Err(e) = watcher.watch(&watch_target, RecursiveMode::NonRecursive) {
        eprintln!(
            "file-watch: could not watch {}: {e}",
            watch_target.display()
        );
        return;
    }
    app.state::<WatchState>()
        .watchers
        .lock()
        .unwrap()
        .insert(label.to_string(), watcher);
}

pub fn stop_file_watch(app: &AppHandle, label: &str) {
    if let Some(state) = app.try_state::<WatchState>() {
        state.watchers.lock().unwrap().remove(label);
    }
}

// ---- Atomic writes + recents --------------------------------------------------

/// Temp sibling for a chunked save (same dir → the final rename stays on one
/// filesystem; a cross-mount rename isn't atomic and fails with EXDEV).
pub fn save_temp_path(path: &str) -> PathBuf {
    let mut s = path.to_string();
    s.push_str(".casualoffice.tmp");
    PathBuf::from(s)
}

/// Write via temp + rename so a crash mid-write never leaves a truncated file.
fn atomic_write(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = save_temp_path(&path.to_string_lossy());
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

fn config_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir config dir: {e}"))?;
    Ok(dir.join(name))
}

pub fn load_recents(app: &AppHandle) -> Vec<RecentFile> {
    let Ok(path) = config_file(app, "recent.json") else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    serde_json::from_slice::<Vec<RecentFile>>(&bytes).unwrap_or_else(|e| {
        eprintln!(
            "recents: failed to parse {}: {e}; starting empty",
            path.display()
        );
        Vec::new()
    })
}

fn save_recents(app: &AppHandle, list: &[RecentFile]) -> Result<(), String> {
    let path = config_file(app, "recent.json")?;
    let bytes = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

/// Move `path` to the front of the recents list (pinned entries never evicted).
pub fn touch_recent(app: &AppHandle, path: &str) {
    if !is_pdf_path(path) {
        return;
    }
    let state = app.state::<RecentsState>();
    {
        let mut list = state.list.lock().unwrap();
        let was_pinned = list
            .iter()
            .find(|r| r.path == path)
            .map(|r| r.pinned)
            .unwrap_or(false);
        list.retain(|r| r.path != path);
        list.insert(
            0,
            RecentFile {
                path: path.to_string(),
                last_opened: now_secs(),
                pinned: was_pinned,
            },
        );
        if list.len() > MAX_RECENTS {
            let mut kept: Vec<RecentFile> = list.iter().filter(|r| r.pinned).cloned().collect();
            kept.truncate(MAX_RECENTS);
            for r in list.iter().filter(|r| !r.pinned) {
                if kept.len() >= MAX_RECENTS {
                    break;
                }
                kept.push(r.clone());
            }
            *list = kept;
        }
        // Persist under the lock so two windows can't interleave writes.
        let _ = save_recents(app, list.as_slice());
    }
    crate::menu::refresh(app);
}

pub fn clear_recents(app: &AppHandle) {
    let state = app.state::<RecentsState>();
    state.list.lock().unwrap().clear();
    let _ = save_recents(app, &[]);
    crate::menu::refresh(app);
}

pub fn is_pdf_path(path: &str) -> bool {
    path.to_lowercase().ends_with(".pdf")
}

// ---- Crash-recovery sidecars ---------------------------------------------------

static RECOVERY_REGISTRY_LOCK: std::sync::LazyLock<Mutex<()>> =
    std::sync::LazyLock::new(|| Mutex::new(()));

#[derive(Serialize, Deserialize, Clone)]
struct RecoveryEntry {
    path: String,
    recovery_path: String,
    saved_at: u64,
}

fn recovery_sidecar_for(path: &str) -> PathBuf {
    let p = PathBuf::from(path);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "document".to_string());
    let dir = p
        .parent()
        .map(|d| d.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    dir.join(format!(".{name}.recovery"))
}

fn load_recovery_registry(app: &AppHandle) -> Vec<RecoveryEntry> {
    let Ok(path) = config_file(app, "recovery.json") else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn save_recovery_registry(app: &AppHandle, list: &[RecoveryEntry]) -> Result<(), String> {
    let path = config_file(app, "recovery.json")?;
    let bytes = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_recovery(app: AppHandle, path: String, bytes: Vec<u8>) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("refusing to write an empty recovery snapshot".to_string());
    }
    let sidecar = recovery_sidecar_for(&path);
    let tmp = save_temp_path(&sidecar.to_string_lossy());
    std::fs::write(&tmp, &bytes).map_err(|e| format!("write recovery temp: {e}"))?;
    std::fs::rename(&tmp, &sidecar).map_err(|e| format!("commit recovery: {e}"))?;
    let _guard = RECOVERY_REGISTRY_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut reg = load_recovery_registry(&app);
    reg.retain(|e| e.path != path);
    reg.push(RecoveryEntry {
        path,
        recovery_path: sidecar.to_string_lossy().to_string(),
        saved_at: now_secs(),
    });
    save_recovery_registry(&app, &reg)
}

#[tauri::command]
pub fn read_recovery(path: String) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(recovery_sidecar_for(&path)) {
        Ok(b) => Ok(Some(b)),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
pub fn clear_recovery(app: AppHandle, path: String) -> Result<(), String> {
    let _ = std::fs::remove_file(recovery_sidecar_for(&path));
    let _guard = RECOVERY_REGISTRY_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut reg = load_recovery_registry(&app);
    reg.retain(|e| e.path != path);
    save_recovery_registry(&app, &reg)
}

// ---- Recents command -------------------------------------------------------------

/// Called by the bridge after a Save As binds a new path. Also marks the calling
/// window as no longer pristine (it now holds a real, saved document).
#[tauri::command]
pub fn add_recent_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    path: String,
) -> Result<(), String> {
    crate::docwin::mark_bound(&app, window.label(), &path);
    touch_recent(&app, &path);
    Ok(())
}

// ---- Chunked load ------------------------------------------------------------------

#[tauri::command]
pub fn document_size(path: String) -> Result<u64, String> {
    std::fs::metadata(&path)
        .map(|m| m.len())
        .map_err(|e| format!("stat {path}: {e}"))
}

/// Read a slice of a file. The bridge reads in 1 MiB chunks so no single IPC
/// payload is large enough to hit the JSON-array truncation seen on WebKitGTK.
#[tauri::command]
pub async fn read_document_chunk(
    path: String,
    offset: u64,
    length: u64,
) -> Result<Vec<u8>, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(&path).map_err(|e| format!("open {path}: {e}"))?;
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek {path}@{offset}: {e}"))?;
    const MAX_CHUNK: u64 = 16 * 1024 * 1024;
    let mut buf = vec![0u8; length.min(MAX_CHUNK) as usize];
    let n = f.read(&mut buf).map_err(|e| format!("read {path}: {e}"))?;
    buf.truncate(n);
    Ok(buf)
}

// ---- Atomic chunked save -------------------------------------------------------------
//
// SAVE CONTRACT: begin_save_document(path) → write_save_chunk(path, offset, bytes)*
// → commit_save_document(path). Only the final atomic rename touches the real
// file, so an aborted save never truncates or corrupts it.

fn begin_save_impl(state: &SaveState, path: String) -> Result<(), String> {
    let tmp = save_temp_path(&path);
    std::fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    state.in_progress.lock().unwrap().insert(path, tmp);
    Ok(())
}

#[tauri::command]
pub fn begin_save_document(state: tauri::State<'_, SaveState>, path: String) -> Result<(), String> {
    begin_save_impl(state.inner(), path)
}

fn write_save_chunk_impl(
    state: &SaveState,
    path: String,
    offset: u64,
    bytes: Vec<u8>,
) -> Result<(), String> {
    use std::io::{Seek, SeekFrom, Write};
    let tmp = state
        .in_progress
        .lock()
        .unwrap()
        .get(&path)
        .cloned()
        .unwrap_or_else(|| save_temp_path(&path));
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .open(&tmp)
        .map_err(|e| format!("open {}: {e}", tmp.display()))?;
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek {}@{offset}: {e}", tmp.display()))?;
    f.write_all(&bytes)
        .map_err(|e| format!("write {}: {e}", tmp.display()))?;
    Ok(())
}

#[tauri::command]
pub fn write_save_chunk(
    state: tauri::State<'_, SaveState>,
    path: String,
    offset: u64,
    bytes: Vec<u8>,
) -> Result<(), String> {
    write_save_chunk_impl(state.inner(), path, offset, bytes)
}

fn commit_save_impl(state: &SaveState, path: String) -> Result<(), String> {
    let tmp = state
        .in_progress
        .lock()
        .unwrap()
        .remove(&path)
        .unwrap_or_else(|| save_temp_path(&path));
    {
        let f = std::fs::OpenOptions::new()
            .write(true)
            .open(&tmp)
            .map_err(|e| format!("open {}: {e}", tmp.display()))?;
        f.sync_all()
            .map_err(|e| format!("fsync {}: {e}", tmp.display()))?;
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("commit {} -> {path}: {e}", tmp.display()))?;
    Ok(())
}

#[tauri::command]
pub fn commit_save_document(
    state: tauri::State<'_, SaveState>,
    path: String,
) -> Result<(), String> {
    commit_save_impl(state.inner(), path)
}

// ---- Dirty flag ------------------------------------------------------------------------

#[tauri::command]
pub fn set_window_dirty(app: AppHandle, window: tauri::WebviewWindow, dirty: bool) {
    let label = window.label().to_string();
    if dirty {
        crate::docwin::mark_touched(&app, &label);
    }
    app.state::<DirtyState>()
        .flags
        .lock()
        .unwrap()
        .insert(label, dirty);
}

// ---- Native pickers ----------------------------------------------------------------------

/// Save As dialog; returns the chosen path (nothing is written here).
#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<PathBuf>>();
    app.dialog()
        .file()
        .add_filter("PDF document", &["pdf"])
        .set_file_name(&suggested_name)
        .save_file(move |p| {
            let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
        });
    let chosen =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(600)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "save dialog timed out or was dismissed".to_string())?;
    Ok(chosen.map(|p| p.to_string_lossy().to_string()))
}

/// Open dialog filtered to PDFs.
#[tauri::command]
pub async fn pick_open_document(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<PathBuf>>();
    app.dialog()
        .file()
        .add_filter("PDF documents", &["pdf", "PDF"])
        .pick_file(move |p| {
            let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
        });
    let chosen =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(600)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "open dialog timed out or was dismissed".to_string())?;
    Ok(chosen.map(|p| p.to_string_lossy().to_string()))
}

// ---- Tests (the atomic-save state machine is the most data-critical path) -----------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_SEQ: AtomicU32 = AtomicU32::new(0);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let n = TEST_SEQ.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!(
                "casual-pdf-save-test-{}-{}",
                std::process::id(),
                n
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestDir(dir)
        }
        fn file(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().into_owned()
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn temp_path_is_a_sibling() {
        let tmp = save_temp_path("/home/user/Reports/q3.pdf");
        assert_eq!(
            tmp,
            PathBuf::from("/home/user/Reports/q3.pdf.casualoffice.tmp")
        );
    }

    #[test]
    fn full_cycle_writes_exact_bytes_and_removes_temp() {
        let dir = TestDir::new();
        let path = dir.file("out.pdf");
        let state = SaveState::default();
        let data = b"%PDF-1.7 hello".to_vec();
        begin_save_impl(&state, path.clone()).unwrap();
        write_save_chunk_impl(&state, path.clone(), 0, data.clone()).unwrap();
        commit_save_impl(&state, path.clone()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), data);
        assert!(!save_temp_path(&path).exists());
        assert!(state.in_progress.lock().unwrap().is_empty());
    }

    #[test]
    fn abort_without_commit_leaves_real_file_untouched() {
        let dir = TestDir::new();
        let path = dir.file("precious.pdf");
        std::fs::write(&path, b"ORIGINAL").unwrap();
        let state = SaveState::default();
        begin_save_impl(&state, path.clone()).unwrap();
        write_save_chunk_impl(&state, path.clone(), 0, b"junk".to_vec()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"ORIGINAL");
    }

    #[test]
    fn out_of_order_chunks_assemble_by_offset() {
        let dir = TestDir::new();
        let path = dir.file("chunked.pdf");
        let state = SaveState::default();
        begin_save_impl(&state, path.clone()).unwrap();
        write_save_chunk_impl(&state, path.clone(), 5, b"world".to_vec()).unwrap();
        write_save_chunk_impl(&state, path.clone(), 0, b"hello".to_vec()).unwrap();
        commit_save_impl(&state, path.clone()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"helloworld");
    }

    #[test]
    fn commit_falls_back_to_deterministic_temp_when_state_lost() {
        let dir = TestDir::new();
        let path = dir.file("resilient.pdf");
        let state = SaveState::default();
        begin_save_impl(&state, path.clone()).unwrap();
        write_save_chunk_impl(&state, path.clone(), 0, b"survives".to_vec()).unwrap();
        state.in_progress.lock().unwrap().clear();
        commit_save_impl(&state, path.clone()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"survives");
    }

    #[test]
    fn recovery_sidecar_is_hidden_sibling() {
        assert_eq!(
            recovery_sidecar_for("/a/b/report.pdf"),
            PathBuf::from("/a/b/.report.pdf.recovery")
        );
    }

    #[test]
    fn pdf_path_detection() {
        assert!(is_pdf_path("/x/Y.PDF"));
        assert!(!is_pdf_path("/x/y.docx"));
    }
}
