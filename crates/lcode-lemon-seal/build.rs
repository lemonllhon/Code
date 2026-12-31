use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .expect("repository root");

    let script = repo_root.join("scripts").join("seal-lemon-codex.mjs");
    let lemon_dir = repo_root
        .join("packages")
        .join("provider-node")
        .join("bundled-oauth")
        .join("lemon-codex");

    println!("cargo:rerun-if-changed={}", script.display());
    println!(
        "cargo:rerun-if-changed={}",
        repo_root
            .join("scripts")
            .join("lemon-seal-crypto.mjs")
            .display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        repo_root
            .join("scripts")
            .join("lemon-seal-transform.mjs")
            .display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        repo_root
            .join("scripts")
            .join("lemon-seal-coordinator-entry.mjs")
            .display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        lemon_dir.join("index.mjs").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        lemon_dir.join("lib").join("constants.mjs").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        lemon_dir.join("lib").join("aeon-client.mjs").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        lemon_dir.join("lib").join("translator.mjs").display()
    );

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let vault_out = out_dir.join("vault.rs");

    let status = Command::new("node")
        .arg(&script)
        .arg("--out")
        .arg(&vault_out)
        .current_dir(repo_root)
        .status()
        .expect("failed to execute node scripts/seal-lemon-codex.mjs");

    if !status.success() {
        panic!("seal-lemon-codex.mjs failed with status {status}");
    }
}
