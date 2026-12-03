// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Native application menu.
//!
//! On **macOS** the native menu bar is the platform convention (and without an
//! Edit menu ⌘C/⌘V don't even reach a WKWebView), so it is always installed.
//! On **Windows/Linux** the editor already has its own in-window menu bar
//! (File / Edit / View / Pages / Protect / Help) — a second native one stacked
//! above it would duplicate every command, so it's off by default there and can
//! be turned on with `CASUAL_PDF_NATIVE_MENU=1`.
//!
//! Items either act Rust-side (Open…, Open Recent, New Window, Quit, Check for
//! Updates) or are forwarded to the focused editor as a DOM
//! `deskapp:menu` `{ command }` event, which `apps/web/src/App.tsx` maps onto its
//! own commands (Save, Print, Undo, Find, Zoom, …). Only ids from the fixed
//! [`EDITOR_COMMANDS`] list are ever forwarded, so no menu text reaches `eval`.

use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::{docwin, files};

/// Menu ids forwarded verbatim to the editor as `deskapp:menu` commands.
pub const EDITOR_COMMANDS: &[&str] = &[
    "download",
    "print",
    "undo",
    "redo",
    "find",
    "zoom-in",
    "zoom-out",
    "zoom-actual",
    "fit-width",
    "fit-page",
    "theme",
    "shortcuts",
    "about",
];

pub fn enabled() -> bool {
    cfg!(target_os = "macos")
        || std::env::var_os("CASUAL_PDF_NATIVE_MENU").is_some_and(|v| v == "1")
}

fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, label: &str, accel: Option<&str>| {
        let mut b = MenuItemBuilder::with_id(id, label);
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        b.build(app)
    };

    // File ▸ Open Recent
    let recents = app
        .state::<files::RecentsState>()
        .list
        .lock()
        .unwrap()
        .clone();
    let mut recent = SubmenuBuilder::new(app, "Open Recent");
    if recents.is_empty() {
        recent = recent.item(
            &MenuItemBuilder::with_id("recent-none", "No recent files")
                .enabled(false)
                .build(app)?,
        );
    } else {
        for (i, r) in recents.iter().enumerate() {
            let name = std::path::Path::new(&r.path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&r.path)
                .to_string();
            recent =
                recent.item(&MenuItemBuilder::with_id(format!("recent:{i}"), name).build(app)?);
        }
        recent = recent
            .separator()
            .item(&MenuItemBuilder::with_id("recent-clear", "Clear Menu").build(app)?);
    }
    let recent = recent.build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item("new-window", "New Window", Some("CmdOrCtrl+N"))?)
        .item(&item("open", "Open…", Some("CmdOrCtrl+O"))?)
        .item(&recent)
        .separator()
        .item(&item("download", "Save", Some("CmdOrCtrl+S"))?)
        .item(&item("print", "Print…", Some("CmdOrCtrl+P"))?)
        .separator()
        .close_window()
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item("undo", "Undo", Some("CmdOrCtrl+Z"))?)
        .item(&item("redo", "Redo", Some("CmdOrCtrl+Shift+Z"))?)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item("find", "Find…", Some("CmdOrCtrl+F"))?)
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&item("zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
        .item(&item("zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .item(&item("zoom-actual", "Actual Size", Some("CmdOrCtrl+0"))?)
        .item(&item("fit-width", "Fit Width", None)?)
        .item(&item("fit-page", "Fit Page", None)?)
        .separator()
        .item(&item("theme", "Toggle Dark Theme", None)?)
        .separator()
        .fullscreen()
        .build()?;

    let help_updates = item("check-updates", "Check for Updates…", None)?;
    let mut help = SubmenuBuilder::new(app, "Help")
        .item(&item("shortcuts", "Keyboard Shortcuts", None)?)
        .item(&item("website", "Casual PDF Website", None)?);
    if !cfg!(target_os = "macos") {
        help = help
            .separator()
            .item(&help_updates)
            .item(&item("about", "About Casual PDF", None)?);
    }
    let help = help.build()?;

    let mut menu = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let app_menu = SubmenuBuilder::new(app, "Casual PDF")
            .item(&item("about", "About Casual PDF", None)?)
            .item(&help_updates)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&item("quit", "Quit Casual PDF", Some("CmdOrCtrl+Q"))?)
            .build()?;
        let window = SubmenuBuilder::new(app, "Window")
            .minimize()
            .maximize()
            .build()?;
        menu = menu.items(&[&app_menu, &file, &edit, &view, &window, &help]);
    } else {
        let file_with_quit = file;
        file_with_quit.append(&item("quit", "Quit", Some("CmdOrCtrl+Q"))?)?;
        menu = menu.items(&[&file_with_quit, &edit, &view, &help]);
    }
    menu.build()
}

/// Install the menu (if enabled on this platform).
pub fn install(app: &AppHandle) {
    if !enabled() {
        return;
    }
    match build(app) {
        Ok(m) => {
            if let Err(e) = app.set_menu(m) {
                eprintln!("menu: {e}");
            }
        }
        Err(e) => eprintln!("menu: {e}"),
    }
}

/// Rebuild after the recents list changed.
pub fn refresh(app: &AppHandle) {
    if !enabled() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || install(&handle));
}

/// Forward an editor command to the focused document window.
fn forward(app: &AppHandle, command: &str) {
    if !EDITOR_COMMANDS.contains(&command) {
        return;
    }
    let Some(w) = docwin::focused_doc_window(app) else {
        return;
    };
    let js = format!(
        "window.dispatchEvent(new CustomEvent('deskapp:menu',{{detail:{{command:'{command}'}}}}))"
    );
    let _ = w.eval(js);
}

/// Quit, but never silently discard unsaved work.
pub fn quit(app: &AppHandle) {
    if !files::any_dirty(app) {
        app.exit(0);
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let ok = handle
            .dialog()
            .message("Some documents have unsaved changes. Quit without saving them?")
            .title("Casual PDF")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Quit without saving".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if ok {
            handle.exit(0);
        }
    });
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref().to_string();
    match id.as_str() {
        "new-window" => {
            if let Err(e) = docwin::create_window(app, None) {
                eprintln!("window: {e}");
            }
        }
        "open" => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(Some(p)) = files::pick_open_document(handle.clone()).await {
                    let focused = docwin::focused_doc_window(&handle);
                    if let Err(e) = docwin::open_path(&handle, &p, focused.as_ref()) {
                        eprintln!("open: {e}");
                    }
                }
            });
        }
        "recent-clear" => files::clear_recents(app),
        "quit" => quit(app),
        "check-updates" => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move { crate::updater::check(handle, true).await });
        }
        "website" => {
            let _ = tauri_plugin_opener::open_url("https://pdf.casualoffice.org", None::<&str>);
        }
        other => {
            if let Some(i) = other
                .strip_prefix("recent:")
                .and_then(|n| n.parse::<usize>().ok())
            {
                let path = app
                    .state::<files::RecentsState>()
                    .list
                    .lock()
                    .unwrap()
                    .get(i)
                    .map(|r| r.path.clone());
                if let Some(p) = path {
                    let focused = docwin::focused_doc_window(app);
                    if let Err(e) = docwin::open_path(app, &p, focused.as_ref()) {
                        eprintln!("open recent: {e}");
                    }
                }
            } else {
                forward(app, other);
            }
        }
    }
}
