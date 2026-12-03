fn main() {
    tauri_build::build();

    // CI 构建时注入 commit（panic hook 记录用）；本地没有该变量时由 option_env! 回落 "unknown"。
    println!("cargo:rerun-if-env-changed=FOLIO_COMMIT");
    if let Ok(commit) = std::env::var("FOLIO_COMMIT") {
        println!("cargo:rustc-env=FOLIO_COMMIT={commit}");
    }
}
