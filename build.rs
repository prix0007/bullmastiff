// Rebuild when the embedded v2 HUD (frontend/dist, via include_dir!) changes.
fn main() {
    println!("cargo:rerun-if-changed=frontend/dist");
}
