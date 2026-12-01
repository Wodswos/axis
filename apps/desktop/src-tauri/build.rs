fn main() {
    for name in ["AXIS_DESKTOP_API_ORIGIN", "NEXUS_DESKTOP_API_ORIGIN", "CORTEX_DESKTOP_API_ORIGIN"] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    tauri_build::build()
}
