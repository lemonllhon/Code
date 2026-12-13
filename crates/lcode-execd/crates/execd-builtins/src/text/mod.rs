mod fs_mutation;
mod path_env;
mod stream_lines;
mod structured_data;

use std::fs;
use std::sync::Arc;
use execd_vfs::{resolve_read_path_with_extra_roots, ScopedReadPath, WorkspaceCache};

use crate::{BuiltinCtx, StepResult};

pub use fs_mutation::{builtin_du, builtin_fs_mut, builtin_ls, builtin_stat};
pub use path_env::{builtin_cd, builtin_path_helpers, builtin_pwd};
pub use stream_lines::{
    builtin_cat, builtin_cut, builtin_echo, builtin_head_tail, builtin_nl, builtin_outline_cmd,
    builtin_printf, builtin_slice, builtin_sort, builtin_tr, builtin_uniq, builtin_wc,
};
pub use structured_data::{
    builtin_awk, builtin_diff, builtin_iconv, builtin_jq, builtin_sed, builtin_tee, builtin_xargs,
};

pub(super) fn read_scoped_file_bytes(
    raw: &str,
    ctx: &BuiltinCtx,
    cmd_name: &str,
) -> Result<Arc<[u8]>, StepResult> {
    let scoped = resolve_read_path_with_extra_roots(
        raw,
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        &ctx.extra_read_roots,
    )
    .map_err(|_| StepResult::Unsupported)?;
    if ctx.dry_run {
        return Ok(Arc::from([]));
    }
    match scoped {
        ScopedReadPath::InWorkspace(p) => WorkspaceCache::global()
            .read_file_bytes(&p)
            .map_err(|e| StepResult::err(1, format!("{}: {}\n", cmd_name, e))),
        ScopedReadPath::ExtraReadRootFile(p) => fs::read(&p)
            .map(Arc::from)
            .map_err(|e| StepResult::err(1, format!("{}: {}: {}\n", cmd_name, p.display(), e))),
    }
}

pub(super) fn read_inputs_as_string(
    files: &[&str],
    stdin: &[u8],
    ctx: &BuiltinCtx,
    cmd_name: &str,
) -> Result<String, StepResult> {
    if files.is_empty() {
        return Ok(String::from_utf8_lossy(stdin).into_owned());
    }
    let mut resolved_paths = Vec::with_capacity(files.len());
    for f in files {
        if *f == "-" {
            resolved_paths.push(None);
            continue;
        }
        let scoped = resolve_read_path_with_extra_roots(
            f,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            &ctx.extra_read_roots,
        )
        .map_err(|_| StepResult::Unsupported)?;
        resolved_paths.push(Some((*f, scoped)));
    }
    if ctx.dry_run {
        return Ok(String::new());
    }
    let mut raw = Vec::new();
    for entry in resolved_paths {
        match entry {
            None => raw.extend_from_slice(stdin),
            Some((_f, ScopedReadPath::InWorkspace(p))) => {
                let b = WorkspaceCache::global()
                    .read_file_bytes(&p)
                    .map_err(|e| StepResult::err(1, format!("{}: {}\n", cmd_name, e)))?;
                raw.extend_from_slice(&b);
            }
            Some((_f, ScopedReadPath::ExtraReadRootFile(p))) => {
                let b = fs::read(&p).map_err(|e| {
                    StepResult::err(1, format!("{}: {}: {}\n", cmd_name, p.display(), e))
                })?;
                raw.extend_from_slice(&b);
            }
        }
    }
    Ok(String::from_utf8_lossy(&raw).into_owned())
}

pub(super) fn split_lines_keep_ending(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    for (idx, ch) in text.char_indices() {
        if ch == '\n' {
            out.push(&text[start..=idx]);
            start = idx + 1;
        }
    }
    if start < text.len() {
        out.push(&text[start..]);
    }
    out
}

pub(super) fn bytecount_newlines(buf: &[u8]) -> usize {
    memchr::memchr_iter(b'\n', buf).count()
}

pub(super) fn unescape_c_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            match chars[i + 1] {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                '\\' => out.push('\\'),
                '0' => out.push('\0'),
                other => {
                    out.push('\\');
                    out.push(other);
                }
            }
            i += 2;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

