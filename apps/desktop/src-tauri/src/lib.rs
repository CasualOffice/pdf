// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Casual PDF — standalone desktop app (Tauri 2).
//!
//! Hosts the `apps/web` editor build directly (one window per document) and
//! implements the native side of its desk bridge
//! (`apps/web/src/desk-bridge-bootstrap.ts`). The bridge commands are the SAME
//! names and argument shapes as the Casual Office multi-editor shell
//! (`CasualOffice/desktop`), whose implementations were copied here:
//!
//! | bridge call | module |
//! |---|---|
//! | document_size, read_document_chunk, begin/write/commit_save_document, write/read/clear_recovery, add_recent_file, set_window_dirty, pick_save_path, pick_open_document | [`files`] |
//! | open_document_window | [`docwin`] |
//! | resolve_system_font | [`fonts`] |
//! | print_pdf | [`print`] |
//! | identity_get/set, token_get/set | [`vault`] |

mod docwin;
mod files;
mod fonts;
mod menu;
mod print;
mod updater;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be the first plugin: a second launch (file-manager double-click,
        // "Open with", `casual-pdf a.pdf`) forwards its argv here and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = docwin::pdf_args(&args, Some(std::path::Path::new(&cwd)));
            if paths.is_empty() {
                docwin::focus_or_new(app);
            }
            for p in paths {
                if let Err(e) = docwin::open_path(app, &p, None) {
                    eprintln!("open: {e}");
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(files::RecentsState {
                list: std::sync::Mutex::new(files::load_recents(&handle)),
            });
            app.manage(files::SaveState::default());
            app.manage(files::DirtyState::default());
            app.manage(files::WatchState::default());
            app.manage(docwin::PristineState::default());

            menu::install(&handle);
            app.on_menu_event(menu::on_event);

            // Files passed on the command line (Linux/Windows file associations
            // and "Open with" deliver the path in argv); otherwise one empty
            // window showing the editor's welcome screen. On macOS the path
            // arrives later as RunEvent::Opened and replaces that empty window.
            let args: Vec<String> = std::env::args().collect();
            let paths = docwin::pdf_args(&args, None);
            if paths.is_empty() {
                docwin::create_window(&handle, None)?;
            }
            for p in paths {
                if let Err(e) = docwin::open_path(&handle, &p, None) {
                    eprintln!("open: {e}");
                }
            }

            updater::spawn_startup_check(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            docwin::open_document_window,
            files::document_size,
            files::read_document_chunk,
            files::begin_save_document,
            files::write_save_chunk,
            files::commit_save_document,
            files::set_window_dirty,
            files::pick_save_path,
            files::pick_open_document,
            files::add_recent_file,
            files::write_recovery,
            files::read_recovery,
            files::clear_recovery,
            fonts::resolve_system_font,
            print::print_pdf,
            vault::identity_get,
            vault::identity_set,
            vault::token_get,
            vault::token_set,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Casual PDF app");

    app.run(|app, event| match event {
        // macOS: file associations / "Open With" / dock drops arrive as an
        // Apple Event, not argv.
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        tauri::RunEvent::Opened { urls } => {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    let p = path.to_string_lossy().into_owned();
                    if let Err(e) = docwin::open_path(app, &p, None) {
                        eprintln!("open: {e}");
                    }
                }
            }
        }
        // macOS keeps running with no windows (menu bar app convention); a
        // dock click then opens a fresh window. Explicit Quit passes a code.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => docwin::focus_or_new(app),
        _ => {
            let _ = app;
        }
    });
}
