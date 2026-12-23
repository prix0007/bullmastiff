// No console window on Windows release builds (desktop-windows); harmless on macOS.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    bullmastiff_desktop::run();
}
