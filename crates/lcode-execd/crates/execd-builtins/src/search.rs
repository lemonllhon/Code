use std::path::{Path, PathBuf};

use aho_corasick::{AhoCorasick, AhoCorasickBuilder};
use execd_vfs::{
    decode_bytes_with_encoding, is_probably_binary, resolve_scoped_path, PathAccess, WorkspaceCache,
};
use globset::{Glob, GlobSet, GlobSetBuilder};
use regex::{Regex, RegexBuilder};

use crate::{BuiltinCtx, StepResult};

pub fn builtin_rg(
    args: &[String],
    stdin: &[u8],
    ctx: &mut BuiltinCtx,
    is_grep: bool,
) -> StepResult {
    let mut fixed = false;
    let mut ignore_case = false;
    let mut case_sensitive = false;
    let mut smart_case = false;
    let mut word_regexp = false;
    let mut invert = false;
    let mut line_number: Option<bool> = None;
    let mut with_filename: Option<bool> = None;
    let mut files_with_matches = false;
    let mut files_without_match = false;
    let mut count_lines = false;
    let mut count_matches = false;
    let mut only_matching = false;
    let mut quiet = false;
    let mut include_hidden = false;
    let mut no_ignore = false;
    let mut treat_binary_as_text = false;
    let mut list_files_only = false;
    let mut max_count: Option<usize> = None;
    let mut before_ctx: usize = 0;
    let mut after_ctx: usize = 0;
    let mut encoding: Option<String> = None;
    let mut include_globs: Vec<String> = Vec::new();
    let mut exclude_globs: Vec<String> = Vec::new();
    let mut type_exts: Vec<&'static str> = Vec::new();
    let mut patterns: Vec<String> = Vec::new();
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
        if !arg.starts_with('-') || arg == "-" {
            positionals.push(arg.clone());
            i += 1;
            continue;
        }

        if let Some(long) = arg.strip_prefix("--") {
            let (flag, inline_val) = match long.split_once('=') {
                Some((k, v)) => (k, Some(v.to_string())),
                None => (long, None),
            };
            let take_val = |i: &mut usize, inline: Option<String>| -> Result<String, ()> {
                if let Some(v) = inline {
                    return Ok(v);
                }
                if *i + 1 < args.len() {
                    *i += 1;
                    Ok(args[*i].clone())
                } else {
                    Err(())
                }
            };
            match flag {
                "fixed-strings" => fixed = true,
                "ignore-case" => {
                    ignore_case = true;
                    case_sensitive = false;
                }
                "case-sensitive" => {
                    case_sensitive = true;
                    ignore_case = false;
                }
                "smart-case" => smart_case = true,
                "word-regexp" => word_regexp = true,
                "invert-match" => invert = true,
                "line-number" => line_number = Some(true),
                "no-line-number" => line_number = Some(false),
                "with-filename" => with_filename = Some(true),
                "no-filename" => with_filename = Some(false),
                "files-with-matches" => files_with_matches = true,
                "files-without-match" => files_without_match = true,
                "count" => count_lines = true,
                "count-matches" => count_matches = true,
                "only-matching" => only_matching = true,
                "quiet" | "silent" => quiet = true,
                "hidden" => include_hidden = true,
                "no-ignore" => no_ignore = true,
                "text" => treat_binary_as_text = true,
                "files" if !is_grep => list_files_only = true,
                "no-heading" | "color" => {
                    if flag == "color" {
                        let _ = inline_val;
                    }
                }
                "regexp" => match take_val(&mut i, inline_val) {
                    Ok(v) => patterns.push(v),
                    Err(()) => return StepResult::Unsupported,
                },
                "glob" | "include" => match take_val(&mut i, inline_val) {
                    Ok(v) => push_glob(&v, &mut include_globs, &mut exclude_globs),
                    Err(()) => return StepResult::Unsupported,
                },
                "exclude" => match take_val(&mut i, inline_val) {
                    Ok(v) => exclude_globs.push(v),
                    Err(()) => return StepResult::Unsupported,
                },
                "type" => match take_val(&mut i, inline_val) {
                    Ok(v) => match map_file_type(&v) {
                        Some(exts) => type_exts.extend_from_slice(exts),
                        None => return StepResult::Unsupported,
                    },
                    Err(()) => return StepResult::Unsupported,
                },
                "max-count" => match take_val(&mut i, inline_val)
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                {
                    Some(n) => max_count = Some(n),
                    None => return StepResult::Unsupported,
                },
                "after-context" => match take_val(&mut i, inline_val)
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                {
                    Some(n) => after_ctx = n,
                    None => return StepResult::Unsupported,
                },
                "before-context" => match take_val(&mut i, inline_val)
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                {
                    Some(n) => before_ctx = n,
                    None => return StepResult::Unsupported,
                },
                "context" => match take_val(&mut i, inline_val)
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                {
                    Some(n) => {
                        before_ctx = n;
                        after_ctx = n;
                    }
                    None => return StepResult::Unsupported,
                },
                "encoding" => match take_val(&mut i, inline_val) {
                    Ok(v) => encoding = Some(v),
                    Err(()) => return StepResult::Unsupported,
                },
                _ => return StepResult::Unsupported,
            }
            i += 1;
            continue;
        }

        // Short flags (may be clustered, e.g. `-rnI`, `-e pat`)
        let shorts: Vec<char> = arg[1..].chars().collect();
        let mut s_idx = 0usize;
        while s_idx < shorts.len() {
            let c = shorts[s_idx];
            let rest_inline = if s_idx + 1 < shorts.len() {
                Some(shorts[s_idx + 1..].iter().collect::<String>())
            } else {
                None
            };
            match c {
                'F' => fixed = true,
                'E' if is_grep => {}
                'E' if !is_grep => {
                    let val = if let Some(v) = rest_inline {
                        v
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return StepResult::Unsupported;
                    };
                    encoding = Some(val);
                    break;
                }
                'i' => {
                    ignore_case = true;
                    case_sensitive = false;
                }
                's' if !is_grep => {
                    case_sensitive = true;
                    ignore_case = false;
                }
                'S' if !is_grep => smart_case = true,
                'w' => word_regexp = true,
                'v' => invert = true,
                'n' => line_number = Some(true),
                'N' if !is_grep => line_number = Some(false),
                'H' => with_filename = Some(true),
                'h' if is_grep => with_filename = Some(false),
                'I' if !is_grep => with_filename = Some(false),
                'I' if is_grep => treat_binary_as_text = false,
                'l' => files_with_matches = true,
                'c' => count_lines = true,
                'o' => only_matching = true,
                'q' => quiet = true,
                '.' if !is_grep => include_hidden = true,
                'u' if !is_grep => no_ignore = true,
                'a' => treat_binary_as_text = true,
                'r' | 'R' if is_grep => {}
                'e' => {
                    let val = if let Some(v) = rest_inline {
                        v
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return StepResult::Unsupported;
                    };
                    patterns.push(val);
                    break;
                }
                'g' if !is_grep => {
                    let val = if let Some(v) = rest_inline {
                        v
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return StepResult::Unsupported;
                    };
                    push_glob(&val, &mut include_globs, &mut exclude_globs);
                    break;
                }
                't' if !is_grep => {
                    let val = if let Some(v) = rest_inline {
                        v
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return StepResult::Unsupported;
                    };
                    match map_file_type(&val) {
                        Some(exts) => type_exts.extend_from_slice(exts),
                        None => return StepResult::Unsupported,
                    }
                    break;
                }
                'm' | 'A' | 'B' | 'C' => {
                    let val = if let Some(v) = rest_inline {
                        v
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return StepResult::Unsupported;
                    };
                    let Ok(n) = val.parse::<usize>() else {
                        return StepResult::Unsupported;
                    };
                    match c {
                        'm' => max_count = Some(n),
                        'A' => after_ctx = n,
                        'B' => before_ctx = n,
                        'C' => {
                            before_ctx = n;
                            after_ctx = n;
                        }
                        _ => unreachable!(),
                    }
                    break;
                }
                _ => return StepResult::Unsupported,
            }
            s_idx += 1;
        }
        i += 1;
    }

    if (before_ctx > 0 || after_ctx > 0)
        && (only_matching
            || count_lines
            || count_matches
            || files_with_matches
            || files_without_match)
    {
        return StepResult::Unsupported;
    }

    let inc_set = match compile_glob_set(&include_globs) {
        Ok(s) => s,
        Err(_) => return StepResult::Unsupported,
    };
    let exc_set = match compile_glob_set(&exclude_globs) {
        Ok(s) => s,
        Err(_) => return StepResult::Unsupported,
    };

    if list_files_only {
        let targets = if positionals.is_empty() {
            vec![".".to_string()]
        } else {
            positionals
        };
        let mut out = Vec::new();
        for t in &targets {
            if ctx.cancel.is_cancelled() {
                return StepResult::Cancelled;
            }
            let Ok(p) =
                resolve_scoped_path(t, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
            else {
                return StepResult::Unsupported;
            };
            if ctx.dry_run {
                continue;
            }
            let files = match WorkspaceCache::global().walk_files(&p, include_hidden, !no_ignore) {
                Ok(f) => f,
                Err(e) => return StepResult::err(2, format!("rg: {}\n", e)),
            };
            for f in files.iter() {
                if !matches_filters(f, &ctx.cwd, inc_set.as_ref(), exc_set.as_ref(), &type_exts) {
                    continue;
                }
                let disp = display_rel_path(f, &ctx.cwd, t);
                out.extend_from_slice(disp.as_bytes());
                out.push(b'\n');
            }
        }
        return StepResult::ok(out);
    }

    if patterns.is_empty() {
        if positionals.is_empty() {
            return StepResult::err(2, "rg: missing search pattern\n".to_string());
        }
        patterns.push(positionals.remove(0));
    }

    if smart_case && !case_sensitive && !ignore_case {
        let has_upper = patterns.iter().any(|p| p.chars().any(|c| c.is_uppercase()));
        ignore_case = !has_upper;
    }

    let matcher = match CompiledMatcher::build(&patterns, fixed, ignore_case, word_regexp) {
        Ok(m) => m,
        Err(e) => return StepResult::err(2, format!("rg: regex parse error: {}\n", e)),
    };

    // Stdin mode when no paths provided and stdin is piped (or explicit `-`)
    if (positionals.is_empty() && ctx.has_piped_stdin)
        || (positionals.len() == 1 && positionals[0] == "-")
    {
        let text = match decode_bytes_with_encoding(stdin, encoding.as_deref()) {
            Ok(t) => t,
            Err(e) => return StepResult::err(2, format!("rg: {}\n", e)),
        };
        let mut out = Vec::new();
        let matched = search_single_text(
            &text,
            None,
            &matcher,
            &SearchOpts {
                invert,
                show_line_num: line_number.unwrap_or(false),
                files_with_matches,
                files_without_match,
                count_lines,
                count_matches,
                only_matching,
                quiet,
                max_count,
                before_ctx,
                after_ctx,
            },
            &mut out,
        );
        return StepResult::with_code(if matched { 0 } else { 1 }, out);
    }

    let targets = if positionals.is_empty() {
        if is_grep {
            // Un-piped grep without file operand waits on stdin in POSIX; route externally or empty.
            let text = String::from_utf8_lossy(stdin);
            let mut out = Vec::new();
            let matched = search_single_text(
                &text,
                None,
                &matcher,
                &SearchOpts {
                    invert,
                    show_line_num: line_number.unwrap_or(false),
                    files_with_matches,
                    files_without_match,
                    count_lines,
                    count_matches,
                    only_matching,
                    quiet,
                    max_count,
                    before_ctx,
                    after_ctx,
                },
                &mut out,
            );
            return StepResult::with_code(if matched { 0 } else { 1 }, out);
        }
        vec![".".to_string()]
    } else {
        positionals
    };

    let mut candidate_files: Vec<(PathBuf, String)> = Vec::new();
    let mut had_io_error = false;
    let mut err_buf = String::new();

    for t in &targets {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        let Ok(resolved) =
            resolve_scoped_path(t, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        if ctx.dry_run {
            continue;
        }
        if resolved.is_file() {
            let disp = display_rel_path(&resolved, &ctx.cwd, t);
            candidate_files.push((resolved, disp));
        } else if resolved.is_dir() {
            match WorkspaceCache::global().walk_files(&resolved, include_hidden, !no_ignore) {
                Ok(walked) => {
                    for f in walked.iter() {
                        if matches_filters(
                            f,
                            &ctx.cwd,
                            inc_set.as_ref(),
                            exc_set.as_ref(),
                            &type_exts,
                        ) {
                            let disp = display_rel_path(f, &ctx.cwd, t);
                            candidate_files.push((f.clone(), disp));
                        }
                    }
                }
                Err(e) => {
                    had_io_error = true;
                    err_buf.push_str(&format!("rg: {}\n", e));
                }
            }
        } else {
            had_io_error = true;
            err_buf.push_str(&format!("rg: {}: No such file or directory\n", t));
        }
    }

    if ctx.dry_run {
        return StepResult::ok(Vec::new());
    }
    let multi_file =
        candidate_files.len() > 1 || targets.iter().any(|t| t == "." || Path::new(t).is_dir());
    let show_filename = with_filename.unwrap_or(multi_file);
    let show_line_num = line_number.unwrap_or(!is_grep);

    let opts = SearchOpts {
        invert,
        show_line_num,
        files_with_matches,
        files_without_match,
        count_lines,
        count_matches,
        only_matching,
        quiet,
        max_count,
        before_ctx,
        after_ctx,
    };

    let mut out = Vec::new();
    let mut any_match = false;
    let cache = WorkspaceCache::global();

    for (path, disp) in &candidate_files {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        let bytes = match cache.read_file_bytes(path) {
            Ok(b) => b,
            Err(e) => {
                had_io_error = true;
                err_buf.push_str(&format!("rg: {}\n", e));
                continue;
            }
        };
        if !treat_binary_as_text && encoding.is_none() && is_probably_binary(&bytes) {
            continue;
        }
        let text = match decode_bytes_with_encoding(&bytes, encoding.as_deref()) {
            Ok(t) => t,
            Err(e) => {
                had_io_error = true;
                err_buf.push_str(&format!("rg: {}: {}\n", disp, e));
                continue;
            }
        };

        let label = if show_filename || files_with_matches || files_without_match {
            Some(disp.as_str())
        } else {
            None
        };
        if search_single_text(&text, label, &matcher, &opts, &mut out) {
            any_match = true;
            if quiet {
                return StepResult::ok(Vec::new());
            }
        }
    }

    let code = if had_io_error {
        2
    } else if any_match {
        0
    } else {
        1
    };
    StepResult::full(code, out, err_buf.into_bytes())
}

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

struct SearchOpts {
    invert: bool,
    show_line_num: bool,
    files_with_matches: bool,
    files_without_match: bool,
    count_lines: bool,
    count_matches: bool,
    only_matching: bool,
    quiet: bool,
    max_count: Option<usize>,
    before_ctx: usize,
    after_ctx: usize,
}

enum CompiledMatcher {
    Literal { ac: AhoCorasick, word_regexp: bool },
    Regex(Regex),
}

impl CompiledMatcher {
    fn build(
        patterns: &[String],
        fixed: bool,
        ignore_case: bool,
        word_regexp: bool,
    ) -> Result<Self, String> {
        let can_use_ac = fixed
            || (!ignore_case
                && patterns
                    .iter()
                    .all(|p| !p.chars().any(|c| ".+*?^$()[]{}|\\".contains(c))));
        if can_use_ac && !patterns.iter().any(|p| p.is_empty()) {
            let ac = AhoCorasickBuilder::new()
                .ascii_case_insensitive(ignore_case)
                .build(patterns)
                .map_err(|e| e.to_string())?;
            if !ignore_case || patterns.iter().all(|p| p.is_ascii()) {
                return Ok(Self::Literal { ac, word_regexp });
            }
        }

        let joined = if patterns.len() == 1 {
            let p = &patterns[0];
            if fixed {
                regex::escape(p)
            } else {
                p.clone()
            }
        } else {
            patterns
                .iter()
                .map(|p| {
                    if fixed {
                        format!("(?:{})", regex::escape(p))
                    } else {
                        format!("(?:{})", p)
                    }
                })
                .collect::<Vec<_>>()
                .join("|")
        };
        let expr = if word_regexp {
            format!(r"\b(?:{})\b", joined)
        } else {
            joined
        };
        let re = RegexBuilder::new(&expr)
            .case_insensitive(ignore_case)
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self::Regex(re))
    }

    fn is_match(&self, line: &str) -> bool {
        match self {
            Self::Literal { ac, word_regexp } => {
                if !*word_regexp {
                    ac.is_match(line)
                } else {
                    ac.find_iter(line)
                        .any(|m| is_word_boundary(line, m.start(), m.end()))
                }
            }
            Self::Regex(re) => re.is_match(line),
        }
    }

    fn find_all(&self, line: &str, spans: &mut Vec<(usize, usize)>) {
        spans.clear();
        match self {
            Self::Literal { ac, word_regexp } => {
                for m in ac.find_iter(line) {
                    if !*word_regexp || is_word_boundary(line, m.start(), m.end()) {
                        spans.push((m.start(), m.end()));
                    }
                }
            }
            Self::Regex(re) => {
                for m in re.find_iter(line) {
                    spans.push((m.start(), m.end()));
                }
            }
        }
    }
}

fn is_word_boundary(line: &str, start: usize, end: usize) -> bool {
    let before_ok = line[..start]
        .chars()
        .next_back()
        .is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
    let after_ok = line[end..]
        .chars()
        .next()
        .is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
    before_ok && after_ok
}

fn search_single_text(
    text: &str,
    file_label: Option<&str>,
    matcher: &CompiledMatcher,
    opts: &SearchOpts,
    out: &mut Vec<u8>,
) -> bool {
    let lines: Vec<&str> = text.split('\n').collect();
    let line_count = if lines.last() == Some(&"") && text.ends_with('\n') {
        lines.len() - 1
    } else {
        lines.len()
    };

    let mut matched_line_indices: Vec<usize> = Vec::new();
    let mut total_occurrences = 0usize;
    let mut spans = Vec::new();

    for (idx, raw_line) in lines.iter().take(line_count).enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if opts.only_matching || opts.count_matches {
            matcher.find_all(line, &mut spans);
            let hit = if opts.invert {
                spans.is_empty()
            } else {
                !spans.is_empty()
            };
            if hit {
                matched_line_indices.push(idx);
                total_occurrences += if opts.invert { 1 } else { spans.len() };
                if opts.only_matching
                    && !opts.quiet
                    && !opts.files_with_matches
                    && !opts.count_lines
                    && !opts.count_matches
                {
                    for &(s, e) in &spans {
                        write_prefix(out, file_label, opts.show_line_num, idx + 1, b':');
                        out.extend_from_slice(&line.as_bytes()[s..e]);
                        out.push(b'\n');
                    }
                }
                if opts
                    .max_count
                    .is_some_and(|mc| matched_line_indices.len() >= mc)
                {
                    break;
                }
            }
        } else {
            let hit = matcher.is_match(line) ^ opts.invert;
            if hit {
                matched_line_indices.push(idx);
                total_occurrences += 1;
                if opts.quiet || opts.files_with_matches {
                    return true;
                }
                if opts
                    .max_count
                    .is_some_and(|mc| matched_line_indices.len() >= mc)
                {
                    break;
                }
            }
        }
    }

    let has_match = !matched_line_indices.is_empty();
    if opts.files_without_match {
        if !has_match {
            if let Some(lbl) = file_label {
                out.extend_from_slice(lbl.as_bytes());
                out.push(b'\n');
            }
            return true;
        }
        return false;
    }

    if !has_match {
        return false;
    }

    if opts.quiet {
        return true;
    }

    if opts.files_with_matches {
        if let Some(lbl) = file_label {
            out.extend_from_slice(lbl.as_bytes());
            out.push(b'\n');
        }
        return true;
    }

    if opts.count_lines || opts.count_matches {
        let n = if opts.count_matches {
            total_occurrences
        } else {
            matched_line_indices.len()
        };
        if let Some(lbl) = file_label {
            out.extend_from_slice(lbl.as_bytes());
            out.push(b':');
        }
        out.extend_from_slice(n.to_string().as_bytes());
        out.push(b'\n');
        return true;
    }

    if opts.only_matching {
        return true;
    }

    if opts.before_ctx == 0 && opts.after_ctx == 0 {
        for &idx in &matched_line_indices {
            let line = lines[idx].strip_suffix('\r').unwrap_or(lines[idx]);
            write_prefix(out, file_label, opts.show_line_num, idx + 1, b':');
            out.extend_from_slice(line.as_bytes());
            out.push(b'\n');
        }
    } else {
        let match_set: std::collections::HashSet<usize> =
            matched_line_indices.iter().copied().collect();
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for &m in &matched_line_indices {
            let s = m.saturating_sub(opts.before_ctx);
            let e = (m + opts.after_ctx).min(line_count.saturating_sub(1));
            if let Some(last) = ranges.last_mut() {
                if s <= last.1 + 1 {
                    last.1 = last.1.max(e);
                    continue;
                }
            }
            ranges.push((s, e));
        }
        for (r_idx, &(s, e)) in ranges.iter().enumerate() {
            if r_idx > 0 {
                out.extend_from_slice(b"--\n");
            }
            for (idx, raw) in lines.iter().enumerate().take(e + 1).skip(s) {
                let sep = if match_set.contains(&idx) { b':' } else { b'-' };
                let line = raw.strip_suffix('\r').unwrap_or(raw);
                write_prefix(out, file_label, opts.show_line_num, idx + 1, sep);
                out.extend_from_slice(line.as_bytes());
                out.push(b'\n');
            }
        }
    }

    true
}

fn write_prefix(
    out: &mut Vec<u8>,
    file_label: Option<&str>,
    show_line_num: bool,
    line_no: usize,
    sep: u8,
) {
    if let Some(lbl) = file_label {
        out.extend_from_slice(lbl.as_bytes());
        out.push(sep);
    }
    if show_line_num {
        out.extend_from_slice(line_no.to_string().as_bytes());
        out.push(sep);
    }
}

fn push_glob(raw: &str, include: &mut Vec<String>, exclude: &mut Vec<String>) {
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

fn compile_glob_set(patterns: &[String]) -> Result<Option<GlobSet>, String> {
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

fn matches_filters(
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

fn map_file_type(t: &str) -> Option<&'static [&'static str]> {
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
