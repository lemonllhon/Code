use super::{compile_glob_set, display_rel_path, map_file_type, matches_filters, push_glob};
use crate::{BuiltinCtx, StepResult};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder};
use execd_vfs::{
    decode_bytes_cow, is_probably_binary, resolve_read_path_with_extra_roots, resolve_scoped_path,
    PathAccess, ScopedReadPath, WorkspaceCache,
};
use regex::{Regex, RegexBuilder};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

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
    let mut max_depth: Option<usize> = None;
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
                "max-depth" | "maxdepth" if !is_grep => match take_val(&mut i, inline_val)
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                {
                    Some(n) => max_depth = Some(n),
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
                'd' if !is_grep => {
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
                    max_depth = Some(n);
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
                if !within_max_depth(&p, f, max_depth) {
                    continue;
                }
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
        let text = match decode_bytes_cow(stdin, encoding.as_deref()) {
            Ok(t) => t,
            Err(e) => return StepResult::err(2, format!("rg: {}\n", e)),
        };
        let mut out = Vec::new();
        let matched = search_single_text(
            text.as_ref(),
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

    // (resolved_path, display_label, use_vfs_cache)
    let mut candidate_files: Vec<(PathBuf, String, bool)> = Vec::new();
    let mut any_dir_target = false;
    let mut had_io_error = false;
    let mut err_buf = String::new();

    for t in &targets {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        let Ok(scoped) = resolve_read_path_with_extra_roots(
            t,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            &ctx.extra_read_roots,
        ) else {
            return StepResult::Unsupported;
        };
        if ctx.dry_run {
            continue;
        }
        match scoped {
            ScopedReadPath::ExtraReadRootFile(resolved) => {
                // 受信任持久输出日志直接只读扫描，不进入工作区 VFS 缓存。
                let disp = display_rel_path(&resolved, &ctx.cwd, t);
                candidate_files.push((resolved, disp, false));
            }
            ScopedReadPath::InWorkspace(resolved) => {
                if resolved.is_file() {
                    let disp = display_rel_path(&resolved, &ctx.cwd, t);
                    candidate_files.push((resolved, disp, true));
                } else if resolved.is_dir() {
                    any_dir_target = true;
                    match WorkspaceCache::global().walk_files(&resolved, include_hidden, !no_ignore)
                    {
                        Ok(walked) => {
                            for f in walked.iter() {
                                if !within_max_depth(&resolved, f, max_depth) {
                                    continue;
                                }
                                if matches_filters(
                                    f,
                                    &ctx.cwd,
                                    inc_set.as_ref(),
                                    exc_set.as_ref(),
                                    &type_exts,
                                ) {
                                    let disp = display_rel_path(f, &ctx.cwd, t);
                                    candidate_files.push((f.clone(), disp, true));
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
        }
    }

    if ctx.dry_run {
        return StepResult::ok(Vec::new());
    }
    let multi_file =
        candidate_files.len() > 1 || any_dir_target || targets.iter().any(|t| t == ".");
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

    if candidate_files.len() < 32 {
        for (path, disp, use_vfs) in &candidate_files {
            if ctx.cancel.is_cancelled() {
                return StepResult::Cancelled;
            }
            let bytes = match read_rg_candidate(cache, path, *use_vfs) {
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
            let text = match decode_bytes_cow(&bytes, encoding.as_deref()) {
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
            if search_single_text(text.as_ref(), label, &matcher, &opts, &mut out) {
                any_match = true;
                if quiet {
                    return StepResult::ok(Vec::new());
                }
            }
        }
    } else {
        struct RgFileOutcome {
            idx: usize,
            matched: bool,
            out: Vec<u8>,
            err: Option<String>,
        }

        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4)
            .min((candidate_files.len() / 16).max(1));
        let cursor = AtomicUsize::new(0);
        let cancelled_flag = AtomicBool::new(false);
        let quiet_hit = AtomicBool::new(false);
        let enc_ref = encoding.as_deref();

        let worker_results: Vec<Vec<RgFileOutcome>> = std::thread::scope(|s| {
            let mut handles = Vec::with_capacity(worker_count);
            for _ in 0..worker_count {
                handles.push(s.spawn(|| {
                    let mut local = Vec::new();
                    let total = candidate_files.len();
                    loop {
                        if ctx.cancel.is_cancelled() {
                            cancelled_flag.store(true, Ordering::Relaxed);
                            break;
                        }
                        if quiet && quiet_hit.load(Ordering::Relaxed) {
                            break;
                        }
                        let start = cursor.fetch_add(16, Ordering::Relaxed);
                        if start >= total {
                            break;
                        }
                        let end = (start + 16).min(total);
                        for idx in start..end {
                            if ctx.cancel.is_cancelled() {
                                cancelled_flag.store(true, Ordering::Relaxed);
                                return local;
                            }
                            if quiet && quiet_hit.load(Ordering::Relaxed) {
                                return local;
                            }
                            let (path, disp, use_vfs) = &candidate_files[idx];
                            let bytes = match read_rg_candidate(cache, path, *use_vfs) {
                                Ok(b) => b,
                                Err(e) => {
                                    local.push(RgFileOutcome {
                                        idx,
                                        matched: false,
                                        out: Vec::new(),
                                        err: Some(format!("rg: {}\n", e)),
                                    });
                                    continue;
                                }
                            };
                            if !treat_binary_as_text
                                && enc_ref.is_none()
                                && is_probably_binary(&bytes)
                            {
                                continue;
                            }
                            let text = match decode_bytes_cow(&bytes, enc_ref) {
                                Ok(t) => t,
                                Err(e) => {
                                    local.push(RgFileOutcome {
                                        idx,
                                        matched: false,
                                        out: Vec::new(),
                                        err: Some(format!("rg: {}: {}\n", disp, e)),
                                    });
                                    continue;
                                }
                            };
                            let label =
                                if show_filename || files_with_matches || files_without_match {
                                    Some(disp.as_str())
                                } else {
                                    None
                                };
                            let mut file_out = Vec::new();
                            let matched = search_single_text(
                                text.as_ref(),
                                label,
                                &matcher,
                                &opts,
                                &mut file_out,
                            );
                            if matched && quiet {
                                quiet_hit.store(true, Ordering::Relaxed);
                            }
                            if matched || !file_out.is_empty() {
                                local.push(RgFileOutcome {
                                    idx,
                                    matched,
                                    out: file_out,
                                    err: None,
                                });
                            }
                        }
                    }
                    local
                }));
            }
            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_default())
                .collect()
        });

        if cancelled_flag.load(Ordering::Relaxed) || ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        if quiet && quiet_hit.load(Ordering::Relaxed) {
            return StepResult::ok(Vec::new());
        }

        let mut all_outcomes: Vec<RgFileOutcome> = Vec::new();
        for chunk in worker_results {
            all_outcomes.extend(chunk);
        }
        all_outcomes.sort_by_key(|r| r.idx);
        for item in all_outcomes {
            if let Some(e) = item.err {
                had_io_error = true;
                err_buf.push_str(&e);
            }
            if item.matched {
                any_match = true;
            }
            if !item.out.is_empty() {
                out.extend_from_slice(&item.out);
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

fn within_max_depth(root: &Path, candidate: &Path, max_depth: Option<usize>) -> bool {
    let Some(limit) = max_depth else {
        return true;
    };
    let Ok(rel) = candidate.strip_prefix(root) else {
        return true;
    };
    rel.components().count() <= limit
}

fn read_rg_candidate(
    cache: &WorkspaceCache,
    path: &Path,
    use_vfs: bool,
) -> Result<std::sync::Arc<[u8]>, String> {
    if use_vfs {
        cache.read_file_bytes(path)
    } else {
        fs::read(path)
            .map(std::sync::Arc::from)
            .map_err(|e| format!("{}: {}", path.display(), e))
    }
}

fn has_lone_cr(bytes: &[u8]) -> bool {
    let mut pos = 0usize;
    while let Some(rel) = memchr::memchr(b'\r', &bytes[pos..]) {
        let idx = pos + rel;
        if bytes.get(idx + 1) != Some(&b'\n') {
            return true;
        }
        pos = idx + 2;
    }
    false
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
    Literal {
        ac: AhoCorasick,
        word_regexp: bool,
    },
    Regex {
        line_re: Regex,
        precheck_lf: Option<Regex>,
        precheck_crlf: Option<Regex>,
    },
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
        let line_re = RegexBuilder::new(&expr)
            .case_insensitive(ignore_case)
            .build()
            .map_err(|e| e.to_string())?;
        let allow_precheck = !expr.contains(r"\A")
            && !expr.contains(r"\z")
            && !expr.contains(r"\Z")
            && !expr.contains("-m");
        let precheck_lf = if allow_precheck {
            RegexBuilder::new(&expr)
                .case_insensitive(ignore_case)
                .multi_line(true)
                .dot_matches_new_line(false)
                .build()
                .ok()
        } else {
            None
        };
        let precheck_crlf = if allow_precheck {
            RegexBuilder::new(&expr)
                .case_insensitive(ignore_case)
                .multi_line(true)
                .crlf(true)
                .dot_matches_new_line(false)
                .build()
                .ok()
        } else {
            None
        };
        Ok(Self::Regex {
            line_re,
            precheck_lf,
            precheck_crlf,
        })
    }

    #[inline]
    fn may_match_whole(&self, text: &str) -> bool {
        match self {
            Self::Literal { ac, .. } => ac.is_match(text),
            Self::Regex {
                precheck_lf,
                precheck_crlf,
                ..
            } => {
                let bytes = text.as_bytes();
                if memchr::memchr(b'\r', bytes).is_none() {
                    return precheck_lf.as_ref().is_none_or(|re| re.is_match(text));
                }
                if !has_lone_cr(bytes) {
                    return precheck_crlf.as_ref().is_none_or(|re| re.is_match(text));
                }
                true
            }
        }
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
            Self::Regex { line_re, .. } => line_re.is_match(line),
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
            Self::Regex { line_re, .. } => {
                for m in line_re.find_iter(line) {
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
    if !opts.invert && !opts.files_without_match && !matcher.may_match_whole(text) {
        return false;
    }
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
