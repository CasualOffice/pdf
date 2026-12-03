// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

//! Auto-update via `tauri-plugin-updater`, driven entirely from Rust.
//!
//! The updater IPC is deliberately NOT exposed to the webviews (they render
//! untrusted PDFs; a script foothold must not be able to drive
//! download-and-install). Instead: a quiet check shortly after launch (release
//! builds only) plus Help → Check for Updates…, each asking with a native dialog.
//!
//! Update feed: `latest.json` attached to the newest published GitHub Release
//! (see `.github/workflows/release-desktop.yml`), verified against the
//! minisign public key in `tauri.conf.json` (`plugins.updater.pubkey`).

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::files;

/// Whether this install can update itself in place. Linux: only the AppImage
/// (`$APPIMAGE` is set) — a .deb/.rpm install is updated by the package manager.
pub fn supported() -> bool {
    if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").is_some()
    } else {
        true
    }
}

/// Background check after launch. Skipped in debug builds and when
/// `CASUAL_PDF_NO_UPDATE_CHECK=1`.
pub fn spawn_startup_check(app: AppHandle) {
    if cfg!(debug_assertions)
        || std::env::var_os("CASUAL_PDF_NO_UPDATE_CHECK").is_some_and(|v| v == "1")
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio_sleep(std::time::Duration::from_secs(8)).await;
        check(app, false).await;
    });
}

async fn tokio_sleep(d: std::time::Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

async fn ask(app: &AppHandle, title: &str, msg: String, ok: &str, cancel: Option<&str>) -> bool {
    let mut dlg = app.dialog().message(msg).title(title);
    dlg = match cancel {
        Some(c) => dlg.buttons(MessageDialogButtons::OkCancelCustom(ok.into(), c.into())),
        None => dlg.buttons(MessageDialogButtons::OkCustom(ok.into())),
    };
    tauri::async_runtime::spawn_blocking(move || dlg.blocking_show())
        .await
        .unwrap_or(false)
}

async fn tell(app: &AppHandle, msg: String, error: bool) {
    let mut dlg = app.dialog().message(msg).title("Casual PDF");
    if error {
        dlg = dlg.kind(MessageDialogKind::Error);
    }
    let _ = tauri::async_runtime::spawn_blocking(move || dlg.blocking_show()).await;
}

/// Check for an update; when `interactive`, report "up to date" and errors too.
pub async fn check(app: AppHandle, interactive: bool) {
    if !supported() {
        if interactive {
            tell(
                &app,
                "This copy of Casual PDF was installed by your package manager — update it there, or use the AppImage for automatic updates.".into(),
                false,
            )
            .await;
        }
        return;
    }
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            if interactive {
                tell(&app, format!("Couldn't check for updates: {e}"), true).await;
            }
            return;
        }
    };
    let update = match updater.check().await {
        Ok(Some(u)) => u,
        Ok(None) => {
            if interactive {
                tell(
                    &app,
                    format!(
                        "You're up to date (Casual PDF {}).",
                        app.package_info().version
                    ),
                    false,
                )
                .await;
            }
            return;
        }
        Err(e) => {
            if interactive {
                tell(&app, format!("Couldn't check for updates: {e}"), true).await;
            }
            return;
        }
    };
    let yes = ask(
        &app,
        "Update available",
        format!(
            "Casual PDF {} is available (you have {}). Install it and restart now?",
            update.version, update.current_version
        ),
        "Install and Restart",
        Some("Later"),
    )
    .await;
    if !yes {
        return;
    }
    // Restarting tears every window down without the per-window close guard —
    // never do that over unsaved work.
    if files::any_dirty(&app) {
        tell(
            &app,
            "Save your open documents first, then choose Help → Check for Updates… to install the update.".into(),
            false,
        )
        .await;
        return;
    }
    match update.download_and_install(|_, _| {}, || {}).await {
        Ok(()) => app.restart(),
        Err(e) => tell(&app, format!("The update couldn't be installed: {e}"), true).await,
    }
}
