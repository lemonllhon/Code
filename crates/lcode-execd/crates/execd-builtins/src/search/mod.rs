mod fd_find;
mod rg_grep;

use std::path::Path;

use globset::{Glob, GlobSet, GlobSetBuilder};

pub use fd_find::{builtin_fd, builtin_find};
pub use rg_grep::builtin_rg;

pub(super) fn push_glob(raw: &str, include: &mut Vec<String>, exclude: &mut Vec<String>) {
    if let Some(neg) = raw.strip_prefix('!') {
        exclude.push(normalize_glob_pattern(neg));
    } else {
        include.push(normalize_glob_pattern(raw));
    }
}

fn normalize_glob_pattern(g: &str) -> String {
    if g.contains('/') || g.starts_with("**") {
        g.trim_start_matches("./").to_string()
    } else {
        format!("**/{}", g)
    }
}

pub(super) fn compile_glob_set(patterns: &[String]) -> Result<Option<GlobSet>, String> {
    if patterns.is_empty() {
        return Ok(None);
    }
    let mut builder = GlobSetBuilder::new();
    for p in patterns {
        let g = Glob::new(p).map_err(|e| e.to_string())?;
        builder.add(g);
    }
    builder.build().map(Some).map_err(|e| e.to_string())
}

pub(super) fn matches_filters(
    path: &Path,
    cwd: &Path,
    inc: Option<&GlobSet>,
    exc: Option<&GlobSet>,
    type_exts: &[&str],
) -> bool {
    if !type_exts.is_empty() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !type_exts.iter().any(|&wanted| wanted == ext) {
            return false;
        }
    }
    if inc.is_none() && exc.is_none() {
        return true;
    }
    let rel = path
        .strip_prefix(cwd)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/");
    if let Some(e) = exc {
        if e.is_match(&rel) {
            return false;
        }
    }
    if let Some(i) = inc {
        if !i.is_match(&rel) {
            return false;
        }
    }
    true
}

pub(super) fn map_file_type(t: &str) -> Option<&'static [&'static str]> {
    match t {
        "ts" | "typescript" => Some(&["ts", "tsx", "mts", "cts"]),
        "js" | "javascript" => Some(&["js", "jsx", "mjs", "cjs"]),
        "rust" | "rs" => Some(&["rs"]),
        "py" | "python" => Some(&["py", "pyi"]),
        "go" => Some(&["go"]),
        "java" => Some(&["java"]),
        "c" => Some(&["c", "h"]),
        "cpp" => Some(&["cc", "cpp", "cxx", "h", "hpp", "hxx"]),
        "json" => Some(&["json"]),
        "yaml" | "yml" => Some(&["yaml", "yml"]),
        "toml" => Some(&["toml"]),
        "md" | "markdown" => Some(&["md", "mdx"]),
        "html" => Some(&["html", "htm"]),
        "css" => Some(&["css", "scss", "less"]),
        "sh" => Some(&["sh", "bash", "zsh"]),
        _ => None,
    }
}

pub fn display_rel_path(path: &Path, cwd: &Path, original_target: &str) -> String {
    let norm_cwd = execd_vfs::normalize_key_path(cwd);
    if let Ok(rel) = path
        .strip_prefix(&norm_cwd)
        .or_else(|_| path.strip_prefix(cwd))
    {
        let s = rel.to_string_lossy().replace('\\', "/");
        if original_target == "." {
            return s;
        }
        return s;
    }
    path.to_string_lossy().replace('\\', "/")
}

