use execd_vfs::{resolve_scoped_path, PathAccess, WorkspaceCache};
use regex::{Regex, RegexBuilder};
use crate::{BuiltinCtx, StepResult};
use super::{compile_glob_set, display_rel_path};

pub fn builtin_fd(args: &[String], ctx: &mut BuiltinCtx) -> StepResult {
    let mut extensions: Vec<String> = Vec::new();
    let mut only_files = false;
    let mut only_dirs = false;
    let mut include_hidden = false;
    let mut no_ignore = false;
    let mut absolute_path = false;
    let mut fixed = false;
    let mut ignore_case = false;
    let mut case_sensitive = false;
    let mut glob_mode = false;
    let mut print0 = false;
    let mut max_depth: Option<usize> = None;
    let mut excludes: Vec<String> = Vec::new();
    let mut positionals: Vec<String> = Vec::new();

    let mut i = 0usize;
    let mut double_dash = false;
    while i < args.len() {
        let arg = &args[i];
        if double_dash {
            positionals.push(arg.clone());
            i += 1;
            continue;
        }
        if arg == "--" {
            double_dash = true;
            i += 1;
            continue;
        }
        if !arg.starts_with('-') {
            positionals.push(arg.clone());
            i += 1;
            continue;
        }
        match arg.as_str() {
            "-H" | "--hidden" => include_hidden = true,
            "-I" | "--no-ignore" => no_ignore = true,
            "-a" | "--absolute-path" => absolute_path = true,
            "-F" | "--fixed-strings" => fixed = true,
            "-i" | "--ignore-case" => ignore_case = true,
            "-s" | "--case-sensitive" => case_sensitive = true,
            "-g" | "--glob" => glob_mode = true,
            "-0" | "--print0" => print0 = true,
            "-e" | "--extension" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                extensions.push(args[i].trim_start_matches('.').to_ascii_lowercase());
            }
            "-t" | "--type" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                match args[i].as_str() {
                    "f" | "file" => only_files = true,
                    "d" | "dir" | "directory" => only_dirs = true,
                    _ => return StepResult::Unsupported,
                }
            }
            "-d" | "--max-depth" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                match args[i].parse::<usize>() {
                    Ok(n) => max_depth = Some(n),
                    Err(_) => return StepResult::Unsupported,
                }
            }
            "-E" | "--exclude" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                excludes.push(args[i].clone());
            }
            // Clustered short flags like `-HI`, `-tf`
            _ if !arg.starts_with("--") && arg.len() > 2 => {
                let chars: Vec<char> = arg[1..].chars().collect();
                let mut k = 0usize;
                while k < chars.len() {
                    match chars[k] {
                        'H' => include_hidden = true,
                        'I' => no_ignore = true,
                        'a' => absolute_path = true,
                        'F' => fixed = true,
                        'i' => ignore_case = true,
                        's' => case_sensitive = true,
                        'g' => glob_mode = true,
                        '0' => print0 = true,
                        't' if k + 1 < chars.len() => {
                            let rest: String = chars[k + 1..].iter().collect();
                            match rest.as_str() {
                                "f" => only_files = true,
                                "d" => only_dirs = true,
                                _ => return StepResult::Unsupported,
                            }
                            break;
                        }
                        _ => return StepResult::Unsupported,
                    }
                    k += 1;
                }
            }
            _ => return StepResult::Unsupported,
        }
        i += 1;
    }

    let include_files = only_files || !only_dirs;
    let include_dirs = only_dirs || (!only_files && extensions.is_empty());

    let pattern = positionals.first().cloned().filter(|p| p != ".");
    let search_roots: Vec<String> = if positionals.len() >= 2 {
        positionals[1..].to_vec()
    } else {
        vec![".".to_string()]
    };

    let exc_set = match compile_glob_set(&excludes) {
        Ok(s) => s,
        Err(_) => return StepResult::Unsupported,
    };

    let pat_regex = if let Some(pat) = &pattern {
        let has_upper = pat.chars().any(|c| c.is_uppercase());
        let ci = if case_sensitive {
            false
        } else if ignore_case {
            true
        } else {
            !has_upper
        };
        if glob_mode {
            let mut gb = globset::GlobBuilder::new(pat);
            gb.case_insensitive(ci);
            let Ok(g) = gb.build() else {
                return StepResult::err(2, "fd: invalid glob pattern\n".to_string());
            };
            Some(FdPattern::Glob(g.compile_matcher()))
        } else {
            let expr = if fixed {
                regex::escape(pat)
            } else {
                pat.clone()
            };
            let Ok(re) = RegexBuilder::new(&expr).case_insensitive(ci).build() else {
                return StepResult::err(2, "fd: invalid regex pattern\n".to_string());
            };
            Some(FdPattern::Regex(re))
        }
    } else {
        None
    };

    let sep_byte = if print0 { b'\0' } else { b'\n' };
    let mut out = Vec::new();

    for root_str in &search_roots {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        let Ok(resolved_root) = resolve_scoped_path(
            root_str,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            PathAccess::Read,
        ) else {
            return StepResult::Unsupported;
        };
        if ctx.dry_run {
            continue;
        }
        let files =
            match WorkspaceCache::global().walk_files(&resolved_root, include_hidden, !no_ignore) {
                Ok(f) => f,
                Err(e) => return StepResult::err(1, format!("fd: {}\n", e)),
            };

        let mut seen_dirs = std::collections::BTreeSet::new();
        if include_dirs && !include_files {
            // Walk directories directly so empty directories are also discovered for `fd -t d`
            let mut wb = ignore::WalkBuilder::new(&resolved_root);
            wb.hidden(!include_hidden)
                .git_ignore(!no_ignore)
                .git_global(!no_ignore)
                .git_exclude(!no_ignore)
                .max_depth(max_depth);
            for entry in wb.build().flatten() {
                let p = entry.path();
                if p == resolved_root || !entry.file_type().is_some_and(|ft| ft.is_dir()) {
                    continue;
                }
                if !include_hidden && p.file_name().and_then(|n| n.to_str()) == Some(".git") {
                    continue;
                }
                let rel_from_root = p.strip_prefix(&resolved_root).unwrap_or(p);
                if let Some(exc) = &exc_set {
                    let rel_s = rel_from_root.to_string_lossy().replace('\\', "/");
                    if exc.is_match(&rel_s) {
                        continue;
                    }
                }
                seen_dirs.insert(p.to_path_buf());
            }
        }

        for f in files.iter() {
            let rel_from_root = f.strip_prefix(&resolved_root).unwrap_or(f);
            let depth = rel_from_root.components().count();
            if let Some(md) = max_depth {
                if depth > md {
                    continue;
                }
            }
            if let Some(exc) = &exc_set {
                let rel_s = rel_from_root.to_string_lossy().replace('\\', "/");
                if exc.is_match(&rel_s) {
                    continue;
                }
            }

            if include_dirs && include_files {
                let mut cur = rel_from_root.parent();
                while let Some(d) = cur {
                    if !d.as_os_str().is_empty() {
                        let d_depth = d.components().count();
                        if max_depth.is_none_or(|md| d_depth <= md) {
                            seen_dirs.insert(resolved_root.join(d));
                        }
                    }
                    cur = d.parent();
                }
            }

            if !include_files {
                continue;
            }

            if !extensions.is_empty() {
                let ext = f
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !extensions.iter().any(|wanted| wanted == &ext) {
                    continue;
                }
            }

            let file_name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if let Some(matcher) = &pat_regex {
                if !matcher.is_match(file_name) {
                    continue;
                }
            }

            let disp = if absolute_path {
                f.to_string_lossy().replace('\\', "/")
            } else {
                display_rel_path(f, &ctx.cwd, root_str)
            };
            out.extend_from_slice(disp.as_bytes());
            out.push(sep_byte);
        }

        if include_dirs {
            for d in seen_dirs {
                let name = d.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if let Some(matcher) = &pat_regex {
                    if !matcher.is_match(name) {
                        continue;
                    }
                }
                let disp = if absolute_path {
                    d.to_string_lossy().replace('\\', "/")
                } else {
                    display_rel_path(&d, &ctx.cwd, root_str)
                };
                out.extend_from_slice(disp.as_bytes());
                out.push(sep_byte);
            }
        }
    }

    StepResult::ok(out)
}

pub fn builtin_find(args: &[String], ctx: &mut BuiltinCtx) -> StepResult {
    let mut roots: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < args.len() && !args[i].starts_with('-') && args[i] != "(" && args[i] != "!" {
        roots.push(args[i].clone());
        i += 1;
    }
    if roots.is_empty() {
        roots.push(".".to_string());
    }

    let mut max_depth: Option<usize> = None;
    let mut only_type: Option<char> = None;
    let mut name_glob: Option<(String, bool)> = None;
    let mut print0 = false;

    while i < args.len() {
        match args[i].as_str() {
            "-maxdepth" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                let Ok(n) = args[i].parse::<usize>() else {
                    return StepResult::Unsupported;
                };
                max_depth = Some(n);
            }
            "-type" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                match args[i].as_str() {
                    "f" => only_type = Some('f'),
                    "d" => only_type = Some('d'),
                    _ => return StepResult::Unsupported,
                }
            }
            "-name" | "-iname" => {
                if name_glob.is_some() || i + 1 >= args.len() {
                    // Multiple `-name -o -name` predicates -> defer to real find/bfs
                    return StepResult::Unsupported;
                }
                let ci = args[i] == "-iname";
                i += 1;
                name_glob = Some((args[i].clone(), ci));
            }
            "-print" => {}
            "-print0" => print0 = true,
            _ => return StepResult::Unsupported,
        }
        i += 1;
    }

    let mut fd_args = Vec::new();
    fd_args.push("-HI".to_string());
    if print0 {
        fd_args.push("-0".to_string());
    }
    if let Some(t) = only_type {
        fd_args.push("-t".to_string());
        fd_args.push(t.to_string());
    }
    if let Some(d) = max_depth {
        fd_args.push("-d".to_string());
        fd_args.push(d.to_string());
    }
    if let Some((g, ci)) = name_glob {
        fd_args.push("-g".to_string());
        if ci {
            fd_args.push("-i".to_string());
        } else {
            fd_args.push("-s".to_string());
        }
        fd_args.push(g);
    } else {
        fd_args.push(".".to_string());
    }
    fd_args.extend(roots);
    builtin_fd(&fd_args, ctx)
}

enum FdPattern {
    Glob(globset::GlobMatcher),
    Regex(Regex),
}

impl FdPattern {
    fn is_match(&self, name: &str) -> bool {
        match self {
            Self::Glob(g) => g.is_match(name),
            Self::Regex(r) => r.is_match(name),
        }
    }
}

