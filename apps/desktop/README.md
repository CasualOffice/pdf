# Casual PDF — desktop app

A standalone desktop build of Casual PDF for Windows, macOS and Linux, made
with Tauri 2. It hosts the `apps/web` editor build directly. Each window holds
one document. It also implements the native side of the editor's desk bridge
(`apps/web/src/desk-bridge-bootstrap.ts`).

The same editor also ships inside the multi-editor
[Casual Office desktop shell](https://github.com/CasualOffice/desktop). Both
apps use the **same bridge command names and argument shapes**. Their Rust
implementations were copied from the shell (`apps/shell/src-tauri`, commit
`aae377d`, Apache-2.0) with attribution headers. Fix a bug in one, fix it in
both.

| Bridge command(s) | Module |
| --- | --- |
| `document_size`, `read_document_chunk` (chunked load) | `src/files.rs` |
| `begin_save_document` / `write_save_chunk` / `commit_save_document` (atomic save) | `src/files.rs` |
| `write_recovery` / `read_recovery` / `clear_recovery` (crash sidecar) | `src/files.rs` |
| `add_recent_file`, `set_window_dirty`, `pick_save_path`, `pick_open_document` | `src/files.rs` |
| `open_document_window` | `src/docwin.rs` |
| `resolve_system_font` | `src/fonts.rs` |
| `print_pdf` | `src/print.rs` |
| `identity_get/set`, `token_get/set` (OS keychain) | `src/vault.rs` |

## What it does

- **One window per document.** Opening a file that is already open focuses its
  window. Opening a file from an untouched, empty welcome window loads it into
  that window.
- **File association** for `.pdf`, with *Open with* support. Paths arrive in
  argv on Windows/Linux and as `RunEvent::Opened` on macOS.
- **Single instance.** A second launch forwards its files to the running app.
- **Drag and drop** onto a window opens each PDF in its own window (handled by
  the bridge).
- **Recent files**, plus the native *File ▸ Open Recent* menu.
- **Close guard.** A window with unsaved changes asks before closing. Quit and
  updates refuse to discard unsaved work.
- **Native menu.** On macOS it is always on: app, File, Edit, View, Window and
  Help menus. Editor items (Save, Print, Undo, Find, Zoom and others) reach the
  focused editor as a DOM `deskapp:menu` event, which `apps/web/src/App.tsx`
  maps to its own commands. On Windows and Linux the editor's in-window menu
  bar already does this job, so the native menu is off. Set
  `CASUAL_PDF_NATIVE_MENU=1` to turn it on there.
- **Auto-update** from GitHub Releases (see below). The update check runs in
  Rust only. Webviews show untrusted PDFs, so the updater and process plugins
  are not exposed to them (`capabilities/default.json`).

## Develop and build

Prerequisites are Node 22, pnpm, stable Rust and the
[Tauri system dependencies](https://tauri.app/start/prerequisites/). On
Debian/Ubuntu:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
  libayatana-appindicator3-dev patchelf libssl-dev libdbus-1-dev
```

```sh
pnpm install
pnpm --filter @casual-pdf/desktop desktop:dev     # runs the web dev server + the app
pnpm --filter @casual-pdf/desktop desktop:build   # web build (PAGES_BASE=./) + bundles
```

`desktop:build` makes the bundles for the host platform under
`src-tauri/target/release/bundle/`. To build a subset, pass
`-- --bundles deb,appimage`. Add `--debug` to skip release optimisation.

Checks (as CI runs them, in `src-tauri/`; the web app must be built first,
for example with `node apps/desktop/scripts/build-web.mjs`):

```sh
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

The crate is **not** a member of the root Cargo workspace, so `cargo` at the
repo root keeps working without GTK headers.

Icons in `src-tauri/icons/` come from `apps/web/public/logo.svg`. Regenerate
them with `pnpm --filter @casual-pdf/desktop desktop:icons`, then delete the
generated `android/` and `ios/` folders.

## Release

1. Bump `version` in `apps/desktop/package.json`. The app version is read from
   there. Keep `src-tauri/Cargo.toml` in step.
2. Tag and push: `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`.
   You can also run **Release desktop** manually from the Actions tab.
3. `.github/workflows/release-desktop.yml` builds every target and uploads
   everything to one **draft** GitHub Release, including `latest.json`:

   | Platform | Artifacts |
   | --- | --- |
   | Windows x64 and arm64 | NSIS `-setup.exe` (auto-updates), `.msi` |
   | macOS universal | `.dmg`, plus `.app.tar.gz` for the updater |
   | Linux x64 | `.AppImage` (auto-updates), `.deb`, `.rpm` |

4. Check the draft, then **publish** it. The updater and the website download
   link only see published, non-prerelease releases.

**macOS runners:** they currently appear to be unavailable to this
organisation. In `CasualOffice/desktop` the macOS jobs are cancelled straight
away. The macOS leg is therefore `continue-on-error`. It never blocks the
Windows or Linux artifacts. If it doesn't run, the release has no macOS build.

## Auto-update key (required for updates)

Updates are signed with a minisign key pair. The app checks each download
against `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.

The committed public key comes from a **throwaway test key pair**. Its private
key was never committed, so nobody can sign updates for it. **Generate your
own key pair before the first real release:**

```sh
pnpm --filter @casual-pdf/desktop tauri signer generate -w ~/.tauri/casual-pdf.key
```

Then:

- Put the contents of `~/.tauri/casual-pdf.key.pub` into `tauri.conf.json` →
  `plugins.updater.pubkey` and commit it. As an alternative, set it as the repo
  **variable** `TAURI_UPDATER_PUBKEY`, which CI injects at build time.
- Add repo **secrets** `TAURI_SIGNING_PRIVATE_KEY` (the private key file's
  contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- **Never commit the private key.** If you lose it, installed apps can't
  update again until users reinstall.

Without `TAURI_SIGNING_PRIVATE_KEY`, releases still build, but without updater
artifacts. Those builds work; they just don't update themselves.

Only these install types update in place: AppImage on Linux, NSIS or MSI on
Windows, and the `.app` from the DMG on macOS. Installs from `.deb` or `.rpm`
are updated by the package manager. *Help ▸ Check for Updates…* says so.

## Code signing (optional)

Unsigned builds work. Windows SmartScreen and macOS Gatekeeper show a warning
on first launch: on macOS, right-click ▸ Open. Each signing step runs only when
its secrets exist.

| Platform | Secrets |
| --- | --- |
| macOS signing | `APPLE_CERTIFICATE` (base64 `.p12` "Developer ID Application"), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `KEYCHAIN_PASSWORD` |
| macOS notarization | `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID` |
| Windows Authenticode | `WINDOWS_CERTIFICATE` (base64 `.pfx`), `WINDOWS_CERTIFICATE_PASSWORD` |

To encode a certificate: `base64 -i cert.p12 | pbcopy` on macOS, or
`[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))` in
PowerShell. Windows signing imports the `.pfx` into the runner's certificate
store and passes its thumbprint to the bundler (SHA-256, DigiCert timestamp).
EV certificates kept on hardware tokens or in cloud HSMs need a custom
`bundle.windows.signCommand` instead.
