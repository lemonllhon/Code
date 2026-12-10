use std::fs;
use std::path::Path;
use execd_vfs::{is_protected_memory_path, resolve_scoped_path, PathAccess, WorkspaceCache};
use crate::{BuiltinCtx, StepResult};

pub fn builtin_ls(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    let mut show_all = false;
    let mut long_fmt = false;
    let mut one_per_line = false;
    let mut targets = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'a' | 'A' => show_all = true,
                    'l' => long_fmt = true,
                    '1' => one_per_line = true,
                    'h' | 'F' => {}
                    _ => return StepResult::Unsupported,
                }
            }
        } else {
            targets.push(a.as_str());
        }
    }
    let _ = one_per_line;
    if targets.is_empty() {
        targets.push(".");
    }

    let mut out = String::new();
    let multi = targets.len() > 1;
    for (idx, t) in targets.iter().enumerate() {
        let Ok(p) =
            resolve_scoped_path(t, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        if !p.exists() {
            return StepResult::err(
                2,
                format!("ls: cannot access '{}': No such file or directory\n", t),
            );
        }
        if p.is_file() {
            if long_fmt {
                let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                out.push_str(&format!("-rw-r--r-- {:>10} {}\n", sz, t));
            } else {
                out.push_str(t);
                out.push('\n');
            }
            continue;
        }
        if multi {
            if idx > 0 {
                out.push('\n');
            }
            out.push_str(&format!("{}:\n", t));
        }
        let entries = match fs::read_dir(&p) {
            Ok(rd) => rd,
            Err(e) => return StepResult::err(2, format!("ls: {}: {}\n", t, e)),
        };
        let mut items: Vec<(String, Option<fs::Metadata>)> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if !show_all && name.starts_with('.') {
                    return None;
                }
                Some((name, e.metadata().ok()))
            })
            .collect();
        items.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, meta) in items {
            if long_fmt {
                let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
                let sz = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let mode = if is_dir { "drwxr-xr-x" } else { "-rw-r--r--" };
                out.push_str(&format!("{} {:>10} {}\n", mode, sz, name));
            } else {
                out.push_str(&name);
                out.push('\n');
            }
        }
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_stat(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    if args.is_empty() || args.iter().any(|a| a.starts_with('-')) {
        if args.is_empty() {
            return StepResult::err(1, "stat: missing operand\n".to_string());
        }
        return StepResult::Unsupported;
    }
    let mut out = String::new();
    for f in args {
        let Ok(p) =
            resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        let meta = match fs::metadata(&p) {
            Ok(m) => m,
            Err(e) => return StepResult::err(1, format!("stat: {}: {}\n", f, e)),
        };
        let kind = if meta.is_dir() {
            "directory"
        } else if meta.is_file() {
            "regular file"
        } else {
            "other"
        };
        out.push_str(&format!(
            "  File: {}\n  Size: {}\tType: {}\n",
            f,
            meta.len(),
            kind
        ));
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_du(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    let mut summary = false;
    let mut human = false;
    let mut targets = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    's' => summary = true,
                    'h' => human = true,
                    'k' => {}
                    _ => return StepResult::Unsupported,
                }
            }
        } else {
            targets.push(a.as_str());
        }
    }
    if targets.is_empty() {
        targets.push(".");
    }
    let _ = summary;
    let mut out = String::new();
    for t in targets {
        let Ok(p) =
            resolve_scoped_path(t, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        let bytes = compute_path_bytes(&p);
        let disp = if human {
            format_human_size(bytes)
        } else {
            bytes.div_ceil(1024).to_string()
        };
        out.push_str(&format!("{}\t{}\n", disp, t));
    }
    StepResult::ok(out.into_bytes())
}

fn compute_path_bytes(p: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(p) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if meta.is_dir() {
        let Ok(rd) = fs::read_dir(p) else {
            return 0;
        };
        return rd.flatten().map(|e| compute_path_bytes(&e.path())).sum();
    }
    0
}

fn format_human_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.1}G", b / GB)
    } else if b >= MB {
        format!("{:.1}M", b / MB)
    } else if b >= KB {
        format!("{:.1}K", b / KB)
    } else {
        format!("{}B", bytes)
    }
}

pub fn builtin_fs_mut(cmd: &str, args: &[String], ctx: &BuiltinCtx) -> StepResult {
    match cmd {
        "mkdir" => {
            let mut parents = false;
            let mut dirs = Vec::new();
            for a in args {
                if a == "-p" || a == "--parents" {
                    parents = true;
                } else if a.starts_with('-') {
                    return StepResult::Unsupported;
                } else {
                    dirs.push(a.as_str());
                }
            }
            if dirs.is_empty() {
                return StepResult::err(1, "mkdir: missing operand\n".to_string());
            }
            let mut resolved_dirs = Vec::with_capacity(dirs.len());
            for d in dirs {
                let Ok(p) = resolve_scoped_path(
                    d,
                    &ctx.cwd,
                    ctx.workspace_root.as_deref(),
                    PathAccess::Write,
                ) else {
                    return StepResult::Unsupported;
                };
                resolved_dirs.push((d, p));
            }
            if ctx.dry_run {
                return StepResult::ok(Vec::new());
            }
            let mut mutated = Vec::with_capacity(resolved_dirs.len());
            for (d, p) in resolved_dirs {
                let res = if parents {
                    fs::create_dir_all(&p)
                } else {
                    fs::create_dir(&p)
                };
                if let Err(e) = res {
                    return StepResult::err(1, format!("mkdir: {}: {}\n", d, e));
                }
                mutated.push(p);
            }
            WorkspaceCache::global().invalidate_paths(&mutated);
            StepResult::ok(Vec::new())
        }
        "touch" => {
            if args.is_empty() || args.iter().any(|a| a.starts_with('-')) {
                return if args.is_empty() {
                    StepResult::err(1, "touch: missing file operand\n".to_string())
                } else {
                    StepResult::Unsupported
                };
            }
            let mut resolved_files = Vec::with_capacity(args.len());
            for f in args {
                let Ok(p) = resolve_scoped_path(
                    f,
                    &ctx.cwd,
                    ctx.workspace_root.as_deref(),
                    PathAccess::Write,
                ) else {
                    return StepResult::Unsupported;
                };
                resolved_files.push((f, p));
            }
            if ctx.dry_run {
                return StepResult::ok(Vec::new());
            }
            let mut mutated = Vec::with_capacity(resolved_files.len());
            for (f, p) in resolved_files {
                if let Err(e) = fs::OpenOptions::new().create(true).append(true).open(&p) {
                    return StepResult::err(1, format!("touch: {}: {}\n", f, e));
                }
                mutated.push(p);
            }
            WorkspaceCache::global().invalidate_paths(&mutated);
            StepResult::ok(Vec::new())
        }
        "rm" => {
            let mut recursive = false;
            let mut force = false;
            let mut targets = Vec::new();
            for a in args {
                if a.starts_with('-') && a.len() > 1 {
                    for c in a[1..].chars() {
                        match c {
                            'r' | 'R' => recursive = true,
                            'f' => force = true,
                            _ => return StepResult::Unsupported,
                        }
                    }
                } else {
                    targets.push(a.as_str());
                }
            }
            if targets.is_empty() {
                return if force {
                    StepResult::ok(Vec::new())
                } else {
                    StepResult::err(1, "rm: missing operand\n".to_string())
                };
            }
            let mut resolved_targets = Vec::with_capacity(targets.len());
            for t in targets {
                let Ok(p) = resolve_scoped_path(
                    t,
                    &ctx.cwd,
                    ctx.workspace_root.as_deref(),
                    PathAccess::Write,
                ) else {
                    return StepResult::Unsupported;
                };
                resolved_targets.push((t, p));
            }
            if ctx.dry_run {
                return StepResult::ok(Vec::new());
            }
            let mut mutated = Vec::with_capacity(resolved_targets.len());
            for (t, p) in resolved_targets {
                if !p.exists() {
                    if force {
                        continue;
                    }
                    return StepResult::err(1, format!("rm: {}: No such file or directory\n", t));
                }
                let res = if p.is_dir() {
                    if recursive {
                        fs::remove_dir_all(&p)
                    } else {
                        return StepResult::err(1, format!("rm: {}: Is a directory\n", t));
                    }
                } else {
                    fs::remove_file(&p)
                };
                if let Err(e) = res {
                    if !force {
                        return StepResult::err(1, format!("rm: {}: {}\n", t, e));
                    }
                }
                mutated.push(p);
            }
            WorkspaceCache::global().invalidate_paths(&mutated);
            StepResult::ok(Vec::new())
        }
        "cp" | "mv" => {
            let mut recursive = false;
            let mut targets = Vec::new();
            for a in args {
                if a.starts_with('-') && a.len() > 1 {
                    for c in a[1..].chars() {
                        match c {
                            'r' | 'R' if cmd == "cp" => recursive = true,
                            'f' => {}
                            _ => return StepResult::Unsupported,
                        }
                    }
                } else {
                    targets.push(a.as_str());
                }
            }
            if targets.len() != 2 {
                return StepResult::Unsupported;
            }
            let src_access = if cmd == "mv" {
                PathAccess::Write
            } else {
                PathAccess::Read
            };
            let Ok(src) = resolve_scoped_path(
                targets[0],
                &ctx.cwd,
                ctx.workspace_root.as_deref(),
                src_access,
            ) else {
                return StepResult::Unsupported;
            };
            let Ok(mut dst) = resolve_scoped_path(
                targets[1],
                &ctx.cwd,
                ctx.workspace_root.as_deref(),
                PathAccess::Write,
            ) else {
                return StepResult::Unsupported;
            };
            let treat_dst_as_dir =
                dst.is_dir() || targets[1].ends_with('/') || targets[1].ends_with('\\');
            if treat_dst_as_dir {
                if let Some(name) = src.file_name() {
                    let candidate = dst.join(name);
                    if is_protected_memory_path(&candidate) {
                        return StepResult::Unsupported;
                    }
                    if dst.is_dir() {
                        dst = candidate;
                    }
                }
            }
            if ctx.dry_run {
                return StepResult::ok(Vec::new());
            }
            let res = if cmd == "cp" {
                if src.is_dir() {
                    if !recursive {
                        return StepResult::err(
                            1,
                            format!(
                                "cp: -r not specified; omitting directory '{}'\n",
                                targets[0]
                            ),
                        );
                    }
                    copy_dir_recursive(&src, &dst, 0)
                } else {
                    fs::copy(&src, &dst).map(|_| ())
                }
            } else {
                fs::rename(&src, &dst)
            };
            if let Err(e) = res {
                return StepResult::err(1, format!("{}: {}\n", cmd, e));
            }
            WorkspaceCache::global().invalidate_paths(&[src, dst]);
            StepResult::ok(Vec::new())
        }
        _ => StepResult::Unsupported,
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path, depth: usize) -> std::io::Result<()> {
    if depth > 64 {
        return Err(std::io::Error::other(
            "maximum directory recursion depth exceeded",
        ));
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_recursive(&from, &to, depth + 1)?;
        } else if ft.is_file() {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

