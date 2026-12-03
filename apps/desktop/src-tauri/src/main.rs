// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

// No console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    casual_pdf_desktop_lib::run()
}
