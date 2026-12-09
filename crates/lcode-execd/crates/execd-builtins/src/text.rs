use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};

use encoding_rs::Encoding;
use execd_os::find_in_path;
use execd_vfs::{
    decode_bytes_with_encoding, is_protected_memory_path, resolve_scoped_path, PathAccess,
    WorkspaceCache,
};
use regex::Regex;
use serde_json::Value;
use similar::TextDiff;

use crate::outline::extract_outline_from_path;
use crate::search::display_rel_path;
use crate::{dispatch_single_builtin, BuiltinCtx, StepResult};

pub fn builtin_echo(args: &[String]) -> StepResult {
    let mut no_newline = false;
    let mut interpret_escapes = false;
    let mut idx = 0usize;
    while idx < args.len() {
        let a = &args[idx];
        if a.starts_with('-') && a.len() > 1 && a[1..].chars().all(|c| matches!(c, 'n' | 'e' | 'E'))
        {
            for c in a[1..].chars() {
                match c {
                    'n' => no_newline = true,
                    'e' => interpret_escapes = true,
                    'E' => interpret_escapes = false,
                    _ => {}
                }
            }
            idx += 1;
        } else {
            break;
        }
    }
    let joined = args[idx..].join(" ");
    let mut out = if interpret_escapes {
        unescape_c_string(&joined).into_bytes()
    } else {
        joined.into_bytes()
    };
    if !no_newline {
        out.push(b'\n');
    }
    StepResult::ok(out)
}

pub fn builtin_printf(args: &[String]) -> StepResult {
    if args.is_empty() {
        return StepResult::ok(Vec::new());
    }
    if args[0].starts_with('-') {
        return StepResult::Unsupported;
    }
    let fmt = &args[0];
    let params = &args[1..];
    // Support simple `%s` / `%d` / `%%` + standard escape sequences; fall back on width/precision modifiers.
    let mut out = String::new();
    let chars: Vec<char> = fmt.chars().collect();
    let mut p_idx = 0usize;
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            match chars[i + 1] {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                '\\' => out.push('\\'),
                '"' => out.push('"'),
                '0' => out.push('\0'),
                other => {
                    out.push('\\');
                    out.push(other);
                }
            }
            i += 2;
            continue;
        }
        if chars[i] == '%' {
            if i + 1 >= chars.len() {
                return StepResult::Unsupported;
            }
            match chars[i + 1] {
                '%' => out.push('%'),
                's' => {
                    if let Some(v) = params.get(p_idx) {
                        out.push_str(v);
                        p_idx += 1;
                    }
                }
                'd' | 'i' => {
                    let n = params
                        .get(p_idx)
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                    p_idx += 1;
                    out.push_str(&n.to_string());
                }
                _ => return StepResult::Unsupported,
            }
            i += 2;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_pwd(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    for a in args {
        if !matches!(a.as_str(), "-P" | "-L") {
            return StepResult::Unsupported;
        }
    }
    let mut s = ctx.cwd.to_string_lossy().replace('\\', "/");
    s.push('\n');
    StepResult::ok(s.into_bytes())
}

pub fn builtin_cd(args: &[String], ctx: &mut BuiltinCtx) -> StepResult {
    if args.len() > 1 {
        return StepResult::Unsupported;
    }
    let raw_arg = args.first().map(|s| s.as_str()).unwrap_or("~");
    let print_new_dir = raw_arg == "-";
    let target_owned: String;
    let target = if print_new_dir {
        let Some(old) = ctx.env.get("OLDPWD").cloned().filter(|s| !s.is_empty()) else {
            return StepResult::err(1, "cd: OLDPWD not set\n".to_string());
        };
        target_owned = old;
        target_owned.as_str()
    } else {
        raw_arg
    };

    let Ok(resolved) = resolve_scoped_path(
        target,
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Read,
    ) else {
        return StepResult::Unsupported;
    };
    if !ctx.dry_run && !resolved.is_dir() {
        return StepResult::err(1, format!("cd: {}: Not a directory\n", target));
    }
    let old_pwd = ctx.cwd.to_string_lossy().replace('\\', "/");
    let new_pwd = resolved.to_string_lossy().replace('\\', "/");
    ctx.env.insert("OLDPWD".to_string(), old_pwd);
    ctx.env.insert("PWD".to_string(), new_pwd.clone());
    ctx.cwd = resolved;
    if print_new_dir {
        StepResult::ok(format!("{}\n", new_pwd).into_bytes())
    } else {
        StepResult::ok(Vec::new())
    }
}

pub fn builtin_cat(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut number_lines = false;
    let mut files = Vec::new();
    let mut dd = false;
    for a in args {
        if dd {
            files.push(a.as_str());
            continue;
        }
        if a == "--" {
            dd = true;
            continue;
        }
        if a == "-n" || a == "--number" {
            number_lines = true;
        } else if a == "-u" {
        } else if a.starts_with('-') && a != "-" {
            return StepResult::Unsupported;
        } else {
            files.push(a.as_str());
        }
    }

    let mut raw = Vec::new();
    if files.is_empty() {
        raw.extend_from_slice(stdin);
    } else {
        for f in files {
            if f == "-" {
                raw.extend_from_slice(stdin);
                continue;
            }
            let Ok(p) =
                resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
            else {
                return StepResult::Unsupported;
            };
            match WorkspaceCache::global().read_file_bytes(&p) {
                Ok(b) => raw.extend_from_slice(&b),
                Err(e) => return StepResult::err(1, format!("cat: {}\n", e)),
            }
        }
    }

    if !number_lines {
        return StepResult::ok(raw);
    }
    let text = String::from_utf8_lossy(&raw);
    let mut out = String::new();
    for (idx, line) in split_lines_keep_ending(&text).into_iter().enumerate() {
        out.push_str(&format!("{:6}\t{}", idx + 1, line));
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_nl(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut files = Vec::new();
    for a in args {
        if a == "-ba" || a == "-b" {
            return StepResult::Unsupported;
        }
        if a.starts_with('-') && a != "-" {
            return StepResult::Unsupported;
        }
        files.push(a.clone());
    }
    let mut cat_args = vec!["-n".to_string()];
    cat_args.extend(files);
    builtin_cat(&cat_args, stdin, ctx)
}

pub fn builtin_head_tail(
    args: &[String],
    stdin: &[u8],
    ctx: &BuiltinCtx,
    is_head: bool,
) -> StepResult {
    let mut count: usize = 10;
    let mut byte_mode = false;
    let mut from_start_plus = false;
    let mut files: Vec<&str> = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-n" || a == "--lines" || a == "-c" || a == "--bytes" {
            if a == "-c" || a == "--bytes" {
                byte_mode = true;
            }
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            let raw_v = &args[i];
            if !is_head && raw_v.starts_with('+') {
                from_start_plus = true;
            }
            let clean = raw_v.trim_start_matches(['+', '-']);
            let Ok(n) = clean.parse::<usize>() else {
                return StepResult::Unsupported;
            };
            count = n;
        } else if let Some(rest) = a.strip_prefix("-n") {
            if !is_head && rest.starts_with('+') {
                from_start_plus = true;
            }
            let Ok(n) = rest.trim_start_matches(['+', '-']).parse::<usize>() else {
                return StepResult::Unsupported;
            };
            count = n;
        } else if a.starts_with('-') && a.len() > 1 && a[1..].chars().all(|c| c.is_ascii_digit()) {
            let Ok(n) = a[1..].parse::<usize>() else {
                return StepResult::Unsupported;
            };
            count = n;
        } else if a.starts_with('-') && a != "-" {
            return StepResult::Unsupported;
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }

    let mut inputs: Vec<(Option<&str>, Vec<u8>)> = Vec::new();
    if files.is_empty() {
        inputs.push((None, stdin.to_vec()));
    } else {
        let show_hdr = files.len() > 1;
        for f in files {
            if f == "-" {
                inputs.push((
                    if show_hdr {
                        Some("standard input")
                    } else {
                        None
                    },
                    stdin.to_vec(),
                ));
                continue;
            }
            let Ok(p) =
                resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
            else {
                return StepResult::Unsupported;
            };
            match WorkspaceCache::global().read_file_bytes(&p) {
                Ok(b) => inputs.push((if show_hdr { Some(f) } else { None }, b.to_vec())),
                Err(e) => {
                    return StepResult::err(
                        1,
                        format!("{}: {}\n", if is_head { "head" } else { "tail" }, e),
                    )
                }
            }
        }
    }

    let mut out = Vec::new();
    for (idx, (hdr, data)) in inputs.into_iter().enumerate() {
        if let Some(h) = hdr {
            if idx > 0 {
                out.push(b'\n');
            }
            out.extend_from_slice(format!("==> {} <==\n", h).as_bytes());
        }
        if byte_mode {
            if is_head {
                let end = count.min(data.len());
                out.extend_from_slice(&data[..end]);
            } else if from_start_plus {
                let start = count.saturating_sub(1).min(data.len());
                out.extend_from_slice(&data[start..]);
            } else {
                let start = data.len().saturating_sub(count);
                out.extend_from_slice(&data[start..]);
            }
        } else {
            let text = String::from_utf8_lossy(&data);
            let lines = split_lines_keep_ending(&text);
            if is_head {
                for l in lines.into_iter().take(count) {
                    out.extend_from_slice(l.as_bytes());
                }
            } else if from_start_plus {
                let skip = count.saturating_sub(1);
                for l in lines.into_iter().skip(skip) {
                    out.extend_from_slice(l.as_bytes());
                }
            } else {
                let start = lines.len().saturating_sub(count);
                for l in lines.into_iter().skip(start) {
                    out.extend_from_slice(l.as_bytes());
                }
            }
        }
    }
    StepResult::ok(out)
}

pub fn builtin_wc(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut show_l = false;
    let mut show_w = false;
    let mut show_c = false;
    let mut show_m = false;
    let mut files: Vec<&str> = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 && a != "--" {
            for ch in a[1..].chars() {
                match ch {
                    'l' => show_l = true,
                    'w' => show_w = true,
                    'c' => show_c = true,
                    'm' => show_m = true,
                    _ => return StepResult::Unsupported,
                }
            }
        } else if a != "--" {
            files.push(a.as_str());
        }
    }
    if !show_l && !show_w && !show_c && !show_m {
        show_l = true;
        show_w = true;
        show_c = true;
    }
    let single_metric = (show_l as u8 + show_w as u8 + show_c as u8 + show_m as u8) == 1;

    let count_buf = |buf: &[u8]| -> (usize, usize, usize, usize) {
        let lines = bytecount_newlines(buf);
        let text = String::from_utf8_lossy(buf);
        let words = text.split_whitespace().count();
        let chars = if show_m { text.chars().count() } else { 0 };
        (lines, words, buf.len(), chars)
    };

    let format_row = |(l, w, c, m): (usize, usize, usize, usize), label: Option<&str>| -> String {
        let mut cols = Vec::new();
        if show_l {
            cols.push(l.to_string());
        }
        if show_w {
            cols.push(w.to_string());
        }
        if show_m {
            cols.push(m.to_string());
        }
        if show_c {
            cols.push(c.to_string());
        }
        if single_metric && label.is_none() {
            format!("{}\n", cols[0])
        } else {
            let joined = cols.join(" ");
            match label {
                Some(lbl) => format!("{} {}\n", joined, lbl),
                None => format!("{}\n", joined),
            }
        }
    };

    if files.is_empty() {
        let stats = count_buf(stdin);
        return StepResult::ok(format_row(stats, None).into_bytes());
    }

    let mut out = String::new();
    let mut tot = (0usize, 0usize, 0usize, 0usize);
    let mut err = String::new();
    let mut exit_code = 0;

    for f in &files {
        let Ok(p) =
            resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        match WorkspaceCache::global().read_file_bytes(&p) {
            Ok(b) => {
                let st = count_buf(&b);
                tot.0 += st.0;
                tot.1 += st.1;
                tot.2 += st.2;
                tot.3 += st.3;
                out.push_str(&format_row(st, Some(f)));
            }
            Err(e) => {
                exit_code = 1;
                err.push_str(&format!("wc: {}\n", e));
            }
        }
    }
    if files.len() > 1 {
        out.push_str(&format_row(tot, Some("total")));
    }
    StepResult::full(exit_code, out.into_bytes(), err.into_bytes())
}

pub fn builtin_slice(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    // Supports `slice path/to/file.ts:10-50` or `slice path/to/file.ts 10 50`
    if args.is_empty() {
        return StepResult::err(1, "slice: usage: slice <file>:<start>-<end>\n".to_string());
    }
    let parse_range = |raw: &str| -> Option<(usize, usize)> {
        if let Some((a, b)) = raw.split_once('-').or_else(|| raw.split_once(':')) {
            let s = if a.is_empty() {
                1
            } else {
                a.parse::<usize>().ok()?
            };
            let e = if b.is_empty() {
                usize::MAX
            } else {
                b.parse::<usize>().ok()?
            };
            Some((s.max(1), e.max(1)))
        } else {
            let n = raw.parse::<usize>().ok()?.max(1);
            Some((n, n))
        }
    };

    let (file_raw, start_line, end_line) = if args.len() == 1 {
        let Some((f, range)) = args[0].rsplit_once(':') else {
            return StepResult::err(1, "slice: expected <file>:<start>-<end>\n".to_string());
        };
        let Some((s, e)) = parse_range(range) else {
            return StepResult::err(1, "slice: invalid range\n".to_string());
        };
        (f.to_string(), s, e)
    } else if args.len() == 2 {
        if let Some((s, e)) = parse_range(&args[1]) {
            (args[0].clone(), s, e)
        } else if let Some((s, e)) = parse_range(&args[0]) {
            (args[1].clone(), s, e)
        } else {
            return StepResult::err(1, "slice: invalid range\n".to_string());
        }
    } else if args.len() == 3 {
        let s = args[1].parse::<usize>().unwrap_or(1).max(1);
        let e = args[2].parse::<usize>().unwrap_or(s).max(s);
        (args[0].clone(), s, e)
    } else {
        return StepResult::Unsupported;
    };

    let Ok(path) = resolve_scoped_path(
        &file_raw,
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Read,
    ) else {
        return StepResult::Unsupported;
    };
    let bytes = match WorkspaceCache::global().read_file_bytes(&path) {
        Ok(b) => b,
        Err(e) => return StepResult::err(1, format!("slice: {}\n", e)),
    };
    let text = match decode_bytes_with_encoding(&bytes, None) {
        Ok(t) => t,
        Err(e) => return StepResult::err(1, format!("slice: {}\n", e)),
    };
    let mut out = String::new();
    for (idx, line) in text.lines().enumerate() {
        let ln = idx + 1;
        if ln < start_line {
            continue;
        }
        if ln > end_line {
            break;
        }
        out.push_str(&format!("{:5}\t{}\n", ln, line));
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_outline_cmd(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    if args.is_empty() || args.iter().any(|a| a.starts_with('-')) {
        if args.is_empty() {
            return StepResult::err(1, "outline: missing file operand\n".to_string());
        }
        return StepResult::Unsupported;
    }
    let mut out = String::new();
    for f in args {
        let Ok(path) =
            resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        let res = match extract_outline_from_path(&path, 500) {
            Ok(r) => r,
            Err(e) => return StepResult::err(1, format!("outline: {}\n", e)),
        };
        out.push_str(&format!(
            "# {} ({}, {} lines)\n",
            display_rel_path(&path, &ctx.cwd, f),
            res.language,
            res.total_lines
        ));
        for sym in res.symbols {
            out.push_str(&format!(
                "L{}-L{}\t[{}]\t{}\n",
                sym.start_line, sym.end_line, sym.kind, sym.signature
            ));
        }
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_sort(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut reverse = false;
    let mut numeric = false;
    let mut unique = false;
    let mut fold_case = false;
    let mut field_sep: Option<char> = None;
    let mut key_col: Option<usize> = None;
    let mut files: Vec<&str> = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-t" {
            if i + 1 >= args.len() || args[i + 1].chars().count() != 1 {
                return StepResult::Unsupported;
            }
            i += 1;
            field_sep = args[i].chars().next();
        } else if a == "-k" {
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            match parse_simple_sort_key(&args[i], &mut numeric, &mut reverse) {
                Some(col) => key_col = Some(col),
                None => return StepResult::Unsupported,
            }
        } else if let Some(rest) = a.strip_prefix("-k") {
            match parse_simple_sort_key(rest, &mut numeric, &mut reverse) {
                Some(col) => key_col = Some(col),
                None => return StepResult::Unsupported,
            }
        } else if a.starts_with('-') && a.len() > 1 {
            for ch in a[1..].chars() {
                match ch {
                    'r' => reverse = true,
                    'n' => numeric = true,
                    'u' => unique = true,
                    'f' => fold_case = true,
                    _ => return StepResult::Unsupported,
                }
            }
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }

    let text = match read_inputs_as_string(&files, stdin, ctx, "sort") {
        Ok(t) => t,
        Err(res) => return res,
    };
    let mut lines: Vec<&str> = text.lines().collect();

    let extract_key = |line: &str| -> String {
        let slice = if let Some(col) = key_col {
            let idx = col.saturating_sub(1);
            match field_sep {
                Some(sep) => line.split(sep).nth(idx).unwrap_or(""),
                None => line.split_whitespace().nth(idx).unwrap_or(""),
            }
        } else {
            line
        };
        if fold_case {
            slice.to_ascii_lowercase()
        } else {
            slice.to_string()
        }
    };

    lines.sort_by(|a, b| {
        let ka = extract_key(a);
        let kb = extract_key(b);
        let cmp = if numeric {
            let na = parse_leading_f64(&ka);
            let nb = parse_leading_f64(&kb);
            na.partial_cmp(&nb)
                .unwrap_or(Ordering::Equal)
                .then_with(|| ka.cmp(&kb))
        } else {
            ka.cmp(&kb)
        };
        if reverse {
            cmp.reverse()
        } else {
            cmp
        }
    });

    if unique {
        lines.dedup_by(|a, b| {
            let ka = extract_key(a);
            let kb = extract_key(b);
            if numeric {
                parse_leading_f64(&ka) == parse_leading_f64(&kb)
            } else {
                ka == kb
            }
        });
    }

    let mut out = String::new();
    for l in lines {
        out.push_str(l);
        out.push('\n');
    }
    StepResult::ok(out.into_bytes())
}

fn parse_simple_sort_key(spec: &str, numeric: &mut bool, reverse: &mut bool) -> Option<usize> {
    let part = spec.split(',').next()?;
    let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
    let col = digits.parse::<usize>().ok()?.max(1);
    for flag in part[digits.len()..].chars() {
        match flag {
            'n' => *numeric = true,
            'r' => *reverse = true,
            _ => return None,
        }
    }
    Some(col)
}

fn parse_leading_f64(s: &str) -> f64 {
    let t = s.trim_start();
    let mut end = 0usize;
    for (idx, ch) in t.char_indices() {
        if (idx == 0 && (ch == '-' || ch == '+')) || ch.is_ascii_digit() || ch == '.' {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    t[..end].parse::<f64>().unwrap_or(0.0)
}

pub fn builtin_uniq(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut show_count = false;
    let mut only_dups = false;
    let mut only_uniq = false;
    let mut ignore_case = false;
    let mut files: Vec<&str> = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'c' => show_count = true,
                    'd' => only_dups = true,
                    'u' => only_uniq = true,
                    'i' => ignore_case = true,
                    _ => return StepResult::Unsupported,
                }
            }
        } else {
            files.push(a.as_str());
        }
    }
    if files.len() > 1 {
        return StepResult::Unsupported;
    }

    let text = match read_inputs_as_string(&files, stdin, ctx, "uniq") {
        Ok(t) => t,
        Err(res) => return res,
    };

    let eq_line = |a: &str, b: &str| {
        if ignore_case {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };

    let mut groups: Vec<(&str, usize)> = Vec::new();
    for line in text.lines() {
        if let Some(last) = groups.last_mut() {
            if eq_line(last.0, line) {
                last.1 += 1;
                continue;
            }
        }
        groups.push((line, 1));
    }

    let mut out = String::new();
    for (line, cnt) in groups {
        if only_dups && cnt < 2 {
            continue;
        }
        if only_uniq && cnt != 1 {
            continue;
        }
        if show_count {
            out.push_str(&format!("{:7} {}\n", cnt, line));
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    StepResult::ok(out.into_bytes())
}

pub fn builtin_cut(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut delim = '\t';
    let mut fields_spec: Option<String> = None;
    let mut chars_spec: Option<String> = None;
    let mut only_delimited = false;
    let mut files: Vec<&str> = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-d" {
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            let mut chs = args[i].chars();
            let Some(c) = chs.next() else {
                return StepResult::Unsupported;
            };
            if chs.next().is_some() {
                return StepResult::Unsupported;
            }
            delim = c;
        } else if let Some(rest) = a.strip_prefix("-d") {
            let mut chs = rest.chars();
            let Some(c) = chs.next() else {
                return StepResult::Unsupported;
            };
            if chs.next().is_some() {
                return StepResult::Unsupported;
            }
            delim = c;
        } else if a == "-f" {
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            fields_spec = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("-f") {
            fields_spec = Some(rest.to_string());
        } else if a == "-c" {
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            chars_spec = Some(args[i].clone());
        } else if let Some(rest) = a.strip_prefix("-c") {
            chars_spec = Some(rest.to_string());
        } else if a == "-s" {
            only_delimited = true;
        } else if a.starts_with('-') {
            return StepResult::Unsupported;
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }

    if fields_spec.is_some() == chars_spec.is_some() {
        return StepResult::Unsupported;
    }
    let spec = fields_spec.as_deref().or(chars_spec.as_deref()).unwrap();
    let Some(ranges) = parse_1based_ranges(spec) else {
        return StepResult::Unsupported;
    };

    let text = match read_inputs_as_string(&files, stdin, ctx, "cut") {
        Ok(t) => t,
        Err(res) => return res,
    };

    let mut out = String::new();
    for line in text.lines() {
        if fields_spec.is_some() {
            if !line.contains(delim) {
                if !only_delimited {
                    out.push_str(line);
                    out.push('\n');
                }
                continue;
            }
            let parts: Vec<&str> = line.split(delim).collect();
            let mut picked = Vec::new();
            for (idx, p) in parts.iter().enumerate() {
                let n = idx + 1;
                if ranges.iter().any(|&(s, e)| n >= s && n <= e) {
                    picked.push(*p);
                }
            }
            out.push_str(&picked.join(&delim.to_string()));
            out.push('\n');
        } else {
            for (idx, ch) in line.chars().enumerate() {
                let n = idx + 1;
                if ranges.iter().any(|&(s, e)| n >= s && n <= e) {
                    out.push(ch);
                }
            }
            out.push('\n');
        }
    }
    StepResult::ok(out.into_bytes())
}

fn parse_1based_ranges(spec: &str) -> Option<Vec<(usize, usize)>> {
    let mut out = Vec::new();
    for part in spec.split(',') {
        if let Some((a, b)) = part.split_once('-') {
            let s = if a.is_empty() {
                1
            } else {
                a.parse::<usize>().ok()?
            };
            let e = if b.is_empty() {
                usize::MAX
            } else {
                b.parse::<usize>().ok()?
            };
            if s == 0 || e < s {
                return None;
            }
            out.push((s, e));
        } else {
            let n = part.parse::<usize>().ok()?;
            if n == 0 {
                return None;
            }
            out.push((n, n));
        }
    }
    Some(out)
}

pub fn builtin_tr(args: &[String], stdin: &[u8]) -> StepResult {
    let mut delete_mode = false;
    let mut squeeze_mode = false;
    let mut sets: Vec<&str> = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'd' => delete_mode = true,
                    's' => squeeze_mode = true,
                    _ => return StepResult::Unsupported,
                }
            }
        } else {
            sets.push(a.as_str());
        }
    }
    if delete_mode && sets.len() == 1 && !squeeze_mode {
        let Some(set1) = expand_tr_set(sets[0]) else {
            return StepResult::Unsupported;
        };
        let input = String::from_utf8_lossy(stdin);
        let out: String = input.chars().filter(|c| !set1.contains(c)).collect();
        return StepResult::ok(out.into_bytes());
    }
    if !delete_mode && sets.len() == 2 {
        let (Some(set1), Some(set2)) = (expand_tr_set(sets[0]), expand_tr_set(sets[1])) else {
            return StepResult::Unsupported;
        };
        if set2.is_empty() {
            return StepResult::Unsupported;
        }
        let input = String::from_utf8_lossy(stdin);
        let mut out = String::with_capacity(input.len());
        let mut prev_squeezed: Option<char> = None;
        for ch in input.chars() {
            let mapped = if let Some(pos) = set1.iter().position(|&x| x == ch) {
                set2[pos.min(set2.len() - 1)]
            } else {
                ch
            };
            if squeeze_mode && set2.contains(&mapped) && prev_squeezed == Some(mapped) {
                continue;
            }
            prev_squeezed = if set2.contains(&mapped) {
                Some(mapped)
            } else {
                None
            };
            out.push(mapped);
        }
        return StepResult::ok(out.into_bytes());
    }
    if !delete_mode && squeeze_mode && sets.len() == 1 {
        let Some(set1) = expand_tr_set(sets[0]) else {
            return StepResult::Unsupported;
        };
        let input = String::from_utf8_lossy(stdin);
        let mut out = String::with_capacity(input.len());
        let mut prev: Option<char> = None;
        for ch in input.chars() {
            if set1.contains(&ch) && prev == Some(ch) {
                continue;
            }
            prev = Some(ch);
            out.push(ch);
        }
        return StepResult::ok(out.into_bytes());
    }
    StepResult::Unsupported
}

fn expand_tr_set(raw: &str) -> Option<Vec<char>> {
    if raw.contains("[:") {
        match raw {
            "[:upper:]" => return Some(('A'..='Z').collect()),
            "[:lower:]" => return Some(('a'..='z').collect()),
            "[:digit:]" => return Some(('0'..='9').collect()),
            "[:space:]" => return Some(vec![' ', '\t', '\n', '\r', '\x0b', '\x0c']),
            _ => return None,
        }
    }
    let unesc: Vec<char> = unescape_c_string(raw).chars().collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < unesc.len() {
        if i + 2 < unesc.len() && unesc[i + 1] == '-' {
            let s = unesc[i] as u32;
            let e = unesc[i + 2] as u32;
            if e < s || e - s > 1024 {
                return None;
            }
            for cp in s..=e {
                if let Some(c) = char::from_u32(cp) {
                    out.push(c);
                }
            }
            i += 3;
        } else {
            out.push(unesc[i]);
            i += 1;
        }
    }
    Some(out)
}

pub fn builtin_sed(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut quiet = false;
    let mut expr: Option<String> = None;
    let mut files: Vec<&str> = Vec::new();

    let mut in_place: Option<String> = None;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-n" || a == "--quiet" || a == "--silent" {
            quiet = true;
        } else if a == "-E" || a == "-r" {
            // Regex extended mode works natively with Rust regex
        } else if a == "-i" || a == "--in-place" {
            if i + 2 < args.len() && args[i + 1].is_empty() {
                in_place = Some(String::new());
                i += 1;
            } else {
                in_place = Some(String::new());
            }
        } else if let Some(suffix) = a
            .strip_prefix("-i")
            .or_else(|| a.strip_prefix("--in-place="))
        {
            in_place = Some(suffix.to_string());
        } else if a == "-e" {
            if expr.is_some() || i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            expr = Some(args[i].clone());
        } else if a.starts_with('-') {
            return StepResult::Unsupported;
        } else if expr.is_none() {
            expr = Some(a.clone());
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }

    let Some(script) = expr else {
        return StepResult::Unsupported;
    };
    let Some(op) = parse_simple_sed_op(script.trim()) else {
        return StepResult::Unsupported;
    };

    let render_sed = |text: &str| -> String {
        if text.is_empty() {
            return String::new();
        }
        let line_ending = if text.contains("\r\n") { "\r\n" } else { "\n" };
        let had_trailing_newline = text.ends_with('\n');
        let raw_lines: Vec<&str> = text.split('\n').collect();
        let effective_count = if had_trailing_newline && raw_lines.last() == Some(&"") {
            raw_lines.len() - 1
        } else {
            raw_lines.len()
        };

        let mut emitted: Vec<String> = Vec::with_capacity(effective_count);
        for (idx, raw_line) in raw_lines.iter().take(effective_count).enumerate() {
            let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
            let ln = idx + 1;
            match &op {
                SedOp::PrintRange(s, e) => {
                    if !quiet {
                        emitted.push(line.to_string());
                    }
                    if ln >= *s && ln <= *e {
                        emitted.push(line.to_string());
                    }
                }
                SedOp::DeleteRange(s, e) => {
                    if ln >= *s && ln <= *e {
                        continue;
                    }
                    if !quiet {
                        emitted.push(line.to_string());
                    }
                }
                SedOp::Substitute {
                    re,
                    replacement,
                    global,
                    print_on_match,
                } => {
                    let matched = re.is_match(line);
                    let replaced = if *global {
                        re.replace_all(line, replacement.as_str())
                    } else {
                        re.replace(line, replacement.as_str())
                    };
                    if !quiet || (*print_on_match && matched) {
                        emitted.push(replaced.into_owned());
                    }
                }
            }
        }
        if emitted.is_empty() {
            return String::new();
        }
        let mut out = emitted.join(line_ending);
        if had_trailing_newline {
            out.push_str(line_ending);
        }
        out
    };

    if let Some(bak_suffix) = in_place {
        if files.is_empty() {
            return StepResult::err(1, "sed: -i requires at least one file\n".to_string());
        }
        let mut resolved_targets = Vec::with_capacity(files.len());
        for f in &files {
            let Ok(path) = resolve_scoped_path(
                f,
                &ctx.cwd,
                ctx.workspace_root.as_deref(),
                PathAccess::Write,
            ) else {
                return StepResult::Unsupported;
            };
            resolved_targets.push((*f, path));
        }
        if ctx.dry_run {
            return StepResult::ok(Vec::new());
        }
        let mut invalidated = Vec::with_capacity(resolved_targets.len());
        for (f, path) in resolved_targets {
            let orig_bytes = match WorkspaceCache::global().read_file_bytes(&path) {
                Ok(b) => b,
                Err(e) => return StepResult::err(1, format!("sed: {}\n", e)),
            };
            let orig_text = match decode_bytes_with_encoding(&orig_bytes, None) {
                Ok(t) => t,
                Err(e) => return StepResult::err(1, format!("sed: {}\n", e)),
            };
            if !bak_suffix.is_empty() {
                let mut bak_os = path.as_os_str().to_os_string();
                bak_os.push(&bak_suffix);
                let bak_path = std::path::PathBuf::from(bak_os);
                let _ = fs::write(&bak_path, &orig_bytes);
                invalidated.push(bak_path);
            }
            let updated = render_sed(&orig_text);
            if let Err(e) = fs::write(&path, updated.as_bytes()) {
                return StepResult::err(1, format!("sed: {}: {}\n", f, e));
            }
            invalidated.push(path);
        }
        WorkspaceCache::global().invalidate_paths(&invalidated);
        return StepResult::ok(Vec::new());
    }

    let text = match read_inputs_as_string(&files, stdin, ctx, "sed") {
        Ok(t) => t,
        Err(res) => return res,
    };

    StepResult::ok(render_sed(&text).into_bytes())
}

enum SedOp {
    PrintRange(usize, usize),
    DeleteRange(usize, usize),
    Substitute {
        re: Regex,
        replacement: String,
        global: bool,
        print_on_match: bool,
    },
}

fn parse_simple_sed_op(script: &str) -> Option<SedOp> {
    if let Some(range_str) = script.strip_suffix('p') {
        if let Some((s, e)) = parse_sed_line_range(range_str) {
            return Some(SedOp::PrintRange(s, e));
        }
    }
    if let Some(range_str) = script.strip_suffix('d') {
        if let Some((s, e)) = parse_sed_line_range(range_str) {
            return Some(SedOp::DeleteRange(s, e));
        }
    }
    if let Some(rest) = script.strip_prefix('s') {
        let mut chars = rest.chars();
        let delim = chars.next()?;
        if delim.is_ascii_alphanumeric() {
            return None;
        }
        let parts = split_unescaped_delim(&rest[delim.len_utf8()..], delim)?;
        if parts.len() != 3 {
            return None;
        }
        let mut global = false;
        let mut case_i = false;
        let mut print_on_match = false;
        for f in parts[2].chars() {
            match f {
                'g' => global = true,
                'i' | 'I' => case_i = true,
                'p' => print_on_match = true,
                _ => return None,
            }
        }
        let re = regex::RegexBuilder::new(&parts[0])
            .case_insensitive(case_i)
            .build()
            .ok()?;
        let rep = unescape_c_string(
            &parts[1]
                .replace("\\1", "$1")
                .replace("\\2", "$2")
                .replace('&', "$0"),
        );
        return Some(SedOp::Substitute {
            re,
            replacement: rep,
            global,
            print_on_match,
        });
    }
    None
}

fn parse_sed_line_range(s: &str) -> Option<(usize, usize)> {
    let t = s.trim();
    if let Some((a, b)) = t.split_once(',') {
        let start = a.trim().parse::<usize>().ok()?;
        let end = if b.trim() == "$" {
            usize::MAX
        } else {
            b.trim().parse::<usize>().ok()?
        };
        if start == 0 || end < start {
            return None;
        }
        Some((start, end))
    } else {
        let n = if t == "$" {
            return None;
        } else {
            t.parse::<usize>().ok()?
        };
        if n == 0 {
            return None;
        }
        Some((n, n))
    }
}

fn split_unescaped_delim(s: &str, delim: char) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut esc = false;
    for ch in s.chars() {
        if esc {
            if ch != delim {
                cur.push('\\');
            }
            cur.push(ch);
            esc = false;
            continue;
        }
        if ch == '\\' {
            esc = true;
            continue;
        }
        if ch == delim {
            parts.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(ch);
    }
    if esc {
        return None;
    }
    parts.push(cur);
    Some(parts)
}

pub fn builtin_jq(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut raw_output = false;
    let mut compact_output = false;
    let mut filter: Option<String> = None;
    let mut files: Vec<&str> = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'r' => raw_output = true,
                    'c' => compact_output = true,
                    _ => return StepResult::Unsupported,
                }
            }
        } else if filter.is_none() {
            filter = Some(a.clone());
        } else {
            files.push(a.as_str());
        }
    }

    let filter_str = filter.as_deref().unwrap_or(".");
    let Some(ops) = parse_simple_jq_filter(filter_str) else {
        return StepResult::Unsupported;
    };

    let text = match read_inputs_as_string(&files, stdin, ctx, "jq") {
        Ok(t) => t,
        Err(res) => return res,
    };

    let de = serde_json::Deserializer::from_str(&text).into_iter::<Value>();
    let mut values = Vec::new();
    for item in de {
        match item {
            Ok(v) => values.push(v),
            Err(e) => return StepResult::err(4, format!("jq: parse error: {}\n", e)),
        }
    }

    let mut current = values;
    for op in &ops {
        let mut next = Vec::new();
        for v in current {
            match apply_jq_op(v, op) {
                Ok(produced) => next.extend(produced),
                Err(()) => return StepResult::Unsupported,
            }
        }
        current = next;
    }

    let mut out = String::new();
    for v in current {
        if raw_output {
            if let Value::String(s) = v {
                out.push_str(&s);
                out.push('\n');
                continue;
            }
        }
        let formatted = if compact_output {
            serde_json::to_string(&v).unwrap_or_default()
        } else {
            serde_json::to_string_pretty(&v).unwrap_or_default()
        };
        out.push_str(&formatted);
        out.push('\n');
    }
    StepResult::ok(out.into_bytes())
}

#[derive(Debug)]
enum JqCmp {
    Eq,
    Ne,
    Gt,
    Ge,
    Lt,
    Le,
}

#[derive(Debug)]
enum JqOp {
    Identity,
    Field(String, bool),
    Index(isize),
    Iterate,
    Keys,
    Length,
    TypeName,
    Select {
        lhs: Vec<JqOp>,
        cmp: Option<(JqCmp, Value)>,
    },
}

fn parse_jq_select(inner: &str) -> Option<JqOp> {
    let inner = inner.trim();
    if inner.is_empty() || inner.contains(" and ") || inner.contains(" or ") || inner.contains('|')
    {
        return None;
    }
    let ops = [
        ("==", JqCmp::Eq),
        ("!=", JqCmp::Ne),
        (">=", JqCmp::Ge),
        ("<=", JqCmp::Le),
        (">", JqCmp::Gt),
        ("<", JqCmp::Lt),
    ];
    for (sym, cmp) in ops {
        if let Some(pos) = inner.find(sym) {
            let lhs_str = inner[..pos].trim();
            let rhs_str = inner[pos + sym.len()..].trim();
            let lhs = parse_simple_jq_filter(lhs_str)?;
            let rhs: Value =
                if rhs_str.starts_with('\'') && rhs_str.ends_with('\'') && rhs_str.len() >= 2 {
                    Value::String(rhs_str[1..rhs_str.len() - 1].to_string())
                } else {
                    serde_json::from_str(rhs_str).ok()?
                };
            return Some(JqOp::Select {
                lhs,
                cmp: Some((cmp, rhs)),
            });
        }
    }
    let lhs = parse_simple_jq_filter(inner)?;
    Some(JqOp::Select { lhs, cmp: None })
}

fn parse_simple_jq_filter(raw: &str) -> Option<Vec<JqOp>> {
    let mut ops = Vec::new();
    for stage in raw.split('|') {
        let t = stage.trim();
        if t == "." {
            ops.push(JqOp::Identity);
            continue;
        }
        if t == "keys" {
            ops.push(JqOp::Keys);
            continue;
        }
        if t == "length" {
            ops.push(JqOp::Length);
            continue;
        }
        if t == "type" {
            ops.push(JqOp::TypeName);
            continue;
        }
        if t.starts_with("select(") && t.ends_with(')') {
            let inner = &t["select(".len()..t.len() - 1];
            ops.push(parse_jq_select(inner)?);
            continue;
        }
        if !t.starts_with('.') {
            return None;
        }
        let mut cursor = &t[1..];
        if cursor.is_empty() {
            ops.push(JqOp::Identity);
            continue;
        }
        while !cursor.is_empty() {
            if let Some(rest) = cursor.strip_prefix("[]") {
                ops.push(JqOp::Iterate);
                cursor = rest.trim_start_matches('.');
                continue;
            }
            if cursor.starts_with('[') {
                let close = cursor.find(']')?;
                let inside = cursor[1..close].trim();
                if inside.starts_with('"') && inside.ends_with('"') && inside.len() >= 2 {
                    let key = inside[1..inside.len() - 1].to_string();
                    let after = &cursor[close + 1..];
                    let opt = after.starts_with('?');
                    ops.push(JqOp::Field(key, opt));
                    cursor = after.trim_start_matches('?').trim_start_matches('.');
                } else {
                    let idx = inside.parse::<isize>().ok()?;
                    ops.push(JqOp::Index(idx));
                    cursor = cursor[close + 1..].trim_start_matches('.');
                }
                continue;
            }
            let end = cursor.find(['.', '[', '?']).unwrap_or(cursor.len());
            if end == 0 {
                return None;
            }
            let name = &cursor[..end];
            if !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                return None;
            }
            let after = &cursor[end..];
            let opt = after.starts_with('?');
            ops.push(JqOp::Field(name.to_string(), opt));
            cursor = after.trim_start_matches('?').trim_start_matches('.');
        }
    }
    Some(ops)
}

fn apply_jq_op(val: Value, op: &JqOp) -> Result<Vec<Value>, ()> {
    match op {
        JqOp::Identity => Ok(vec![val]),
        JqOp::Field(k, opt) => match val {
            Value::Object(mut m) => Ok(vec![m.remove(k).unwrap_or(Value::Null)]),
            Value::Null => Ok(vec![Value::Null]),
            _ if *opt => Ok(Vec::new()),
            _ => Err(()),
        },
        JqOp::Index(idx) => match val {
            Value::Array(arr) => {
                let pos = if *idx < 0 {
                    arr.len().checked_sub(idx.unsigned_abs())
                } else {
                    Some(*idx as usize)
                };
                Ok(vec![pos
                    .and_then(|p| arr.get(p).cloned())
                    .unwrap_or(Value::Null)])
            }
            Value::Null => Ok(vec![Value::Null]),
            _ => Err(()),
        },
        JqOp::Iterate => match val {
            Value::Array(arr) => Ok(arr),
            Value::Object(m) => Ok(m.into_values().collect()),
            _ => Err(()),
        },
        JqOp::Keys => match val {
            Value::Object(m) => {
                let mut ks: Vec<String> = m.keys().cloned().collect();
                ks.sort();
                Ok(vec![Value::Array(
                    ks.into_iter().map(Value::String).collect(),
                )])
            }
            Value::Array(a) => Ok(vec![Value::Array(
                (0..a.len()).map(|i| Value::Number(i.into())).collect(),
            )]),
            _ => Err(()),
        },
        JqOp::Length => {
            let n = match val {
                Value::Null => 0,
                Value::String(s) => s.chars().count(),
                Value::Array(a) => a.len(),
                Value::Object(m) => m.len(),
                _ => return Err(()),
            };
            Ok(vec![Value::Number(n.into())])
        }
        JqOp::TypeName => {
            let t = match val {
                Value::Null => "null",
                Value::Bool(_) => "boolean",
                Value::Number(_) => "number",
                Value::String(_) => "string",
                Value::Array(_) => "array",
                Value::Object(_) => "object",
            };
            Ok(vec![Value::String(t.to_string())])
        }
        JqOp::Select { lhs, cmp } => {
            let mut cur = vec![val.clone()];
            for sub in lhs {
                let mut next = Vec::new();
                for item in cur {
                    next.extend(apply_jq_op(item, sub)?);
                }
                cur = next;
            }
            let matched = cur.into_iter().any(|evaluated| match cmp {
                None => !matches!(evaluated, Value::Null | Value::Bool(false)),
                Some((JqCmp::Eq, rhs)) => &evaluated == rhs,
                Some((JqCmp::Ne, rhs)) => &evaluated != rhs,
                Some((op_kind, rhs)) => match (evaluated.as_f64(), rhs.as_f64()) {
                    (Some(a), Some(b)) => match op_kind {
                        JqCmp::Gt => a > b,
                        JqCmp::Ge => a >= b,
                        JqCmp::Lt => a < b,
                        JqCmp::Le => a <= b,
                        _ => false,
                    },
                    _ => false,
                },
            });
            if matched {
                Ok(vec![val])
            } else {
                Ok(Vec::new())
            }
        }
    }
}

pub fn builtin_awk(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut sep: Option<String> = None;
    let mut program: Option<String> = None;
    let mut files: Vec<&str> = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-F" {
            if i + 1 >= args.len() {
                return StepResult::Unsupported;
            }
            i += 1;
            sep = Some(unescape_c_string(&args[i]));
        } else if let Some(rest) = a.strip_prefix("-F") {
            sep = Some(unescape_c_string(rest));
        } else if a.starts_with('-') {
            return StepResult::Unsupported;
        } else if program.is_none() {
            program = Some(a.clone());
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }

    let Some(prog) = program else {
        return StepResult::Unsupported;
    };
    let Some(spec) = parse_simple_awk(&prog) else {
        return StepResult::Unsupported;
    };

    let text = match read_inputs_as_string(&files, stdin, ctx, "awk") {
        Ok(t) => t,
        Err(res) => return res,
    };

    let mut out = String::new();
    for (idx, line) in text.lines().enumerate() {
        let nr = idx + 1;
        if let Some(filter) = &spec.filter {
            match filter {
                AwkFilter::Regex(re, inv) => {
                    if !(re.is_match(line) ^ *inv) {
                        continue;
                    }
                }
                AwkFilter::LineEq(target) => {
                    if nr != *target {
                        continue;
                    }
                }
                AwkFilter::LineRange(s, e) => {
                    if nr < *s || nr > *e {
                        continue;
                    }
                }
            }
        }
        let fields: Vec<&str> = match &sep {
            Some(s) if !s.is_empty() => line.split(s.as_str()).collect(),
            _ => line.split_whitespace().collect(),
        };
        let mut pieces = Vec::new();
        for item in &spec.print_items {
            match item {
                AwkExpr::WholeLine => pieces.push(line.to_string()),
                AwkExpr::Field(n) => {
                    pieces.push(
                        fields
                            .get(n.saturating_sub(1))
                            .copied()
                            .unwrap_or("")
                            .to_string(),
                    );
                }
                AwkExpr::LastField => {
                    pieces.push(fields.last().copied().unwrap_or("").to_string());
                }
                AwkExpr::Nr => pieces.push(nr.to_string()),
                AwkExpr::Nf => pieces.push(fields.len().to_string()),
                AwkExpr::Literal(s) => pieces.push(s.clone()),
            }
        }
        out.push_str(&pieces.join(&spec.ofs));
        out.push('\n');
    }
    StepResult::ok(out.into_bytes())
}

enum AwkFilter {
    Regex(Regex, bool),
    LineEq(usize),
    LineRange(usize, usize),
}

enum AwkExpr {
    WholeLine,
    Field(usize),
    LastField,
    Nr,
    Nf,
    Literal(String),
}

struct SimpleAwkSpec {
    filter: Option<AwkFilter>,
    print_items: Vec<AwkExpr>,
    ofs: String,
}

fn parse_simple_awk(prog: &str) -> Option<SimpleAwkSpec> {
    let t = prog.trim();
    if t.contains("BEGIN") || t.contains("END") || t.contains("system(") || t.contains(';') {
        return None;
    }
    let (cond_part, body_part) = if let Some(brace_pos) = t.find('{') {
        if !t.ends_with('}') {
            return None;
        }
        (t[..brace_pos].trim(), t[brace_pos + 1..t.len() - 1].trim())
    } else {
        (t, "print $0")
    };

    let filter = if cond_part.is_empty() {
        None
    } else if let Some(rest) = cond_part
        .strip_prefix("!/")
        .and_then(|s| s.strip_suffix('/'))
    {
        Some(AwkFilter::Regex(Regex::new(rest).ok()?, true))
    } else if let Some(rest) = cond_part
        .strip_prefix('/')
        .and_then(|s| s.strip_suffix('/'))
    {
        Some(AwkFilter::Regex(Regex::new(rest).ok()?, false))
    } else if let Some(rest) = cond_part.strip_prefix("NR==") {
        Some(AwkFilter::LineEq(rest.trim().parse().ok()?))
    } else if let Some((a, b)) = cond_part.split_once("&&") {
        let s = a.trim().strip_prefix("NR>=")?.trim().parse().ok()?;
        let e = b.trim().strip_prefix("NR<=")?.trim().parse().ok()?;
        Some(AwkFilter::LineRange(s, e))
    } else {
        return None;
    };

    let print_arg = if body_part.is_empty() || body_part == "print" {
        "$0"
    } else {
        body_part.strip_prefix("print ")?.trim()
    };

    let mut items = Vec::new();
    let has_commas = print_arg.contains(',');
    for part in split_awk_print_args(print_arg)? {
        let p = part.trim();
        if p == "$0" {
            items.push(AwkExpr::WholeLine);
        } else if p == "$NF" {
            items.push(AwkExpr::LastField);
        } else if p == "NR" {
            items.push(AwkExpr::Nr);
        } else if p == "NF" {
            items.push(AwkExpr::Nf);
        } else if let Some(num) = p.strip_prefix('$') {
            let n = num.parse::<usize>().ok()?;
            if n == 0 {
                items.push(AwkExpr::WholeLine);
            } else {
                items.push(AwkExpr::Field(n));
            }
        } else if p.starts_with('"') && p.ends_with('"') && p.len() >= 2 {
            items.push(AwkExpr::Literal(unescape_c_string(&p[1..p.len() - 1])));
        } else {
            return None;
        }
    }

    Some(SimpleAwkSpec {
        filter,
        print_items: items,
        ofs: if has_commas {
            " ".to_string()
        } else {
            String::new()
        },
    })
}

fn split_awk_print_args(s: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    let mut esc = false;
    for ch in s.chars() {
        if in_q {
            cur.push(ch);
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_q = false;
            }
            continue;
        }
        if ch == '"' {
            if !cur.trim().is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            in_q = true;
            cur.push(ch);
            continue;
        }
        if ch == ',' {
            if !cur.trim().is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if ch.is_whitespace() && !s.contains(',') {
            if !cur.trim().is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        cur.push(ch);
    }
    if in_q {
        return None;
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

pub fn builtin_diff(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    let mut unified_ctx: usize = 3;
    let mut files = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if a == "-u" || a == "--unified" {
        } else if let Some(rest) = a.strip_prefix("-U") {
            let val = if rest.is_empty() {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                &args[i]
            } else {
                rest
            };
            let Ok(n) = val.parse::<usize>() else {
                return StepResult::Unsupported;
            };
            unified_ctx = n;
        } else if a.starts_with('-') {
            return StepResult::Unsupported;
        } else {
            files.push(a.as_str());
        }
        i += 1;
    }
    if files.len() != 2 {
        return StepResult::Unsupported;
    }

    let Ok(p1) = resolve_scoped_path(
        files[0],
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Read,
    ) else {
        return StepResult::Unsupported;
    };
    let Ok(p2) = resolve_scoped_path(
        files[1],
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Read,
    ) else {
        return StepResult::Unsupported;
    };
    if p1.is_dir() || p2.is_dir() {
        return StepResult::Unsupported;
    }
    if ctx.dry_run {
        return StepResult::ok(Vec::new());
    }
    if !p1.is_file() || !p2.is_file() {
        return StepResult::Unsupported;
    }

    let b1 = match WorkspaceCache::global().read_file_bytes(&p1) {
        Ok(b) => b,
        Err(e) => return StepResult::err(2, format!("diff: {}\n", e)),
    };
    let b2 = match WorkspaceCache::global().read_file_bytes(&p2) {
        Ok(b) => b,
        Err(e) => return StepResult::err(2, format!("diff: {}\n", e)),
    };
    if b1 == b2 {
        return StepResult::ok(Vec::new());
    }

    let t1 = String::from_utf8_lossy(&b1);
    let t2 = String::from_utf8_lossy(&b2);
    let diff = TextDiff::from_lines(t1.as_ref(), t2.as_ref());
    let rendered = diff
        .unified_diff()
        .context_radius(unified_ctx)
        .header(files[0], files[1])
        .to_string();
    StepResult::with_code(1, rendered.into_bytes())
}

pub fn builtin_xargs(args: &[String], stdin: &[u8], ctx: &mut BuiltinCtx) -> StepResult {
    let mut nul_delim = false;
    let mut max_args: usize = 2048;
    let mut no_run_if_empty = false;
    let mut sub_cmd: Vec<String> = Vec::new();

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !sub_cmd.is_empty() {
            sub_cmd.push(a.clone());
            i += 1;
            continue;
        }
        match a.as_str() {
            "-0" | "--null" => nul_delim = true,
            "-r" | "--no-run-if-empty" => no_run_if_empty = true,
            "-n" | "--max-args" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                let Ok(n) = args[i].parse::<usize>() else {
                    return StepResult::Unsupported;
                };
                max_args = n.max(1);
            }
            _ if a.starts_with('-') => return StepResult::Unsupported,
            _ => sub_cmd.push(a.clone()),
        }
        i += 1;
    }

    if sub_cmd.is_empty() {
        sub_cmd.push("echo".to_string());
    }
    // 原因：xargs 的输入路径来自运行时 stdin，若子命令包含写操作（如 xargs rm / xargs sed -i），
    // 第 2 批参数越界时第 1 批已落盘；统一将写类 xargs 回退外部 Shell 保持原子语义。
    if !crate::is_registered_builtin(&sub_cmd[0])
        || crate::argv_mutates_fs(&sub_cmd[0], &sub_cmd[1..])
    {
        return StepResult::Unsupported;
    }
    if ctx.dry_run {
        let mut probe_args = sub_cmd[1..].to_vec();
        if !matches!(sub_cmd[0].as_str(), "env" | "pwd" | "true" | "false" | ":") {
            probe_args.push("__execd_dry_run_probe__".to_string());
        }
        let mut child_ctx = ctx.child_without_stdin();
        return match dispatch_single_builtin(&sub_cmd[0], &probe_args, &[], &mut child_ctx) {
            StepResult::Unsupported => StepResult::Unsupported,
            StepResult::Cancelled => StepResult::Cancelled,
            StepResult::Done { .. } => StepResult::ok(Vec::new()),
        };
    }

    let input = String::from_utf8_lossy(stdin);
    let items: Vec<String> = if nul_delim {
        input
            .split('\0')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect()
    } else {
        input.split_whitespace().map(|s| s.to_string()).collect()
    };

    if items.is_empty() {
        if no_run_if_empty {
            return StepResult::ok(Vec::new());
        }
        let mut child_ctx = ctx.child_without_stdin();
        return dispatch_single_builtin(&sub_cmd[0], &sub_cmd[1..], &[], &mut child_ctx);
    }

    let mut out = Vec::new();
    let mut err = Vec::new();
    let mut exit_code = 0;

    for chunk in items.chunks(max_args) {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        let mut full_args = Vec::with_capacity(sub_cmd.len() - 1 + chunk.len());
        full_args.extend_from_slice(&sub_cmd[1..]);
        full_args.extend_from_slice(chunk);
        let mut child_ctx = ctx.child_without_stdin();
        match dispatch_single_builtin(&sub_cmd[0], &full_args, &[], &mut child_ctx) {
            StepResult::Done {
                code,
                stdout,
                stderr,
            } => {
                if code != 0 {
                    exit_code = code;
                }
                out.extend_from_slice(&stdout);
                err.extend_from_slice(&stderr);
            }
            other => return other,
        }
    }

    StepResult::full(exit_code, out, err)
}

pub fn builtin_tee(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut append = false;
    let mut files = Vec::new();
    for a in args {
        if a == "-a" || a == "--append" {
            append = true;
        } else if a.starts_with('-') {
            return StepResult::Unsupported;
        } else {
            files.push(a.as_str());
        }
    }
    let mut resolved_targets: Vec<(&str, PathBuf)> = Vec::with_capacity(files.len());
    for f in files {
        let Ok(p) = resolve_scoped_path(
            f,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            PathAccess::Write,
        ) else {
            return StepResult::Unsupported;
        };
        resolved_targets.push((f, p));
    }
    if ctx.dry_run {
        return StepResult::ok(Vec::new());
    }
    let mut mutated: Vec<PathBuf> = Vec::with_capacity(resolved_targets.len());
    for (f, p) in resolved_targets {
        let res = if append {
            use std::io::Write;
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&p)
                .and_then(|mut file| file.write_all(stdin))
        } else {
            fs::write(&p, stdin)
        };
        if let Err(e) = res {
            return StepResult::err(1, format!("tee: {}: {}\n", f, e));
        }
        mutated.push(p);
    }
    if !mutated.is_empty() {
        WorkspaceCache::global().invalidate_paths(&mutated);
    }
    StepResult::ok(stdin.to_vec())
}

pub fn builtin_iconv(args: &[String], stdin: &[u8], ctx: &BuiltinCtx) -> StepResult {
    let mut from_enc: Option<String> = None;
    let mut to_enc: Option<String> = None;
    let mut out_file: Option<String> = None;
    let mut files = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        match args[i].as_str() {
            "-f" | "--from-code" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                from_enc = Some(args[i].clone());
            }
            "-t" | "--to-code" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                to_enc = Some(args[i].clone());
            }
            "-o" | "--output" => {
                if i + 1 >= args.len() {
                    return StepResult::Unsupported;
                }
                i += 1;
                out_file = Some(args[i].clone());
            }
            "-c" => {}
            a if a.starts_with("--output=") => {
                out_file = Some(a["--output=".len()..].to_string());
            }
            a if a.starts_with('-') => return StepResult::Unsupported,
            a => files.push(a),
        }
        i += 1;
    }

    let mut resolved_inputs = Vec::with_capacity(files.len());
    for f in files {
        let Ok(p) =
            resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
        else {
            return StepResult::Unsupported;
        };
        resolved_inputs.push(p);
    }
    let resolved_out = if let Some(ref target_out) = out_file {
        let Ok(out_path) = resolve_scoped_path(
            target_out,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            PathAccess::Write,
        ) else {
            return StepResult::Unsupported;
        };
        Some((target_out.clone(), out_path))
    } else {
        None
    };
    if ctx.dry_run {
        return StepResult::ok(Vec::new());
    }

    let mut raw = Vec::new();
    if resolved_inputs.is_empty() {
        raw.extend_from_slice(stdin);
    } else {
        for p in resolved_inputs {
            match WorkspaceCache::global().read_file_bytes(&p) {
                Ok(b) => raw.extend_from_slice(&b),
                Err(e) => return StepResult::err(1, format!("iconv: {}\n", e)),
            }
        }
    }

    let decoded = match decode_bytes_with_encoding(&raw, from_enc.as_deref()) {
        Ok(s) => s,
        Err(e) => return StepResult::err(1, format!("iconv: {}\n", e)),
    };

    let target_label = to_enc
        .as_deref()
        .unwrap_or("UTF-8")
        .split("//")
        .next()
        .unwrap_or("UTF-8");
    let Some(enc) = Encoding::for_label(target_label.as_bytes()) else {
        return StepResult::err(
            1,
            format!("iconv: unsupported target encoding '{}'\n", target_label),
        );
    };
    let (encoded, _, _) = enc.encode(&decoded);
    let encoded_bytes = encoded.into_owned();
    if let Some((target_out, out_path)) = resolved_out {
        if let Err(e) = fs::write(&out_path, &encoded_bytes) {
            return StepResult::err(1, format!("iconv: {}: {}\n", target_out, e));
        }
        WorkspaceCache::global().invalidate_paths(&[out_path]);
        return StepResult::ok(Vec::new());
    }
    StepResult::ok(encoded_bytes)
}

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

pub fn builtin_path_helpers(cmd: &str, args: &[String], ctx: &BuiltinCtx) -> StepResult {
    match cmd {
        "basename" => {
            if args.is_empty() || args.len() > 2 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            let mut name = Path::new(&args[0])
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| args[0].clone());
            if let Some(suf) = args.get(1) {
                if let Some(stripped) = name.strip_suffix(suf.as_str()) {
                    if !stripped.is_empty() {
                        name = stripped.to_string();
                    }
                }
            }
            name.push('\n');
            StepResult::ok(name.into_bytes())
        }
        "dirname" => {
            if args.len() != 1 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            let parent = Path::new(&args[0])
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| ".".to_string());
            StepResult::ok(format!("{}\n", parent).into_bytes())
        }
        "realpath" => {
            if args.len() != 1 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            match resolve_scoped_path(
                &args[0],
                &ctx.cwd,
                ctx.workspace_root.as_deref(),
                PathAccess::Read,
            ) {
                Ok(p) => StepResult::ok(
                    format!("{}\n", p.to_string_lossy().replace('\\', "/")).into_bytes(),
                ),
                Err(_) => StepResult::Unsupported,
            }
        }
        "which" => {
            if args.is_empty() || args.iter().any(|a| a.starts_with('-')) {
                return StepResult::Unsupported;
            }
            let mut out = String::new();
            let mut code = 0;
            for name in args {
                if let Some(found) = find_in_path(name, &ctx.env) {
                    out.push_str(&found.replace('\\', "/"));
                    out.push('\n');
                } else {
                    code = 1;
                }
            }
            StepResult::with_code(code, out.into_bytes())
        }
        "env" => {
            if !args.is_empty() {
                return StepResult::Unsupported;
            }
            let mut pairs: Vec<(&String, &String)> = ctx.env.iter().collect();
            pairs.sort_by_key(|(k, _)| *k);
            let mut out = String::new();
            for (k, v) in pairs {
                out.push_str(&format!("{}={}\n", k, v));
            }
            StepResult::ok(out.into_bytes())
        }
        _ => StepResult::Unsupported,
    }
}

fn read_inputs_as_string(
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
        let p = resolve_scoped_path(f, &ctx.cwd, ctx.workspace_root.as_deref(), PathAccess::Read)
            .map_err(|_| StepResult::Unsupported)?;
        resolved_paths.push(Some((*f, p)));
    }
    if ctx.dry_run {
        return Ok(String::new());
    }
    let mut raw = Vec::new();
    for entry in resolved_paths {
        match entry {
            None => raw.extend_from_slice(stdin),
            Some((_f, p)) => {
                let b = WorkspaceCache::global()
                    .read_file_bytes(&p)
                    .map_err(|e| StepResult::err(1, format!("{}: {}\n", cmd_name, e)))?;
                raw.extend_from_slice(&b);
            }
        }
    }
    Ok(String::from_utf8_lossy(&raw).into_owned())
}

fn split_lines_keep_ending(text: &str) -> Vec<&str> {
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

fn bytecount_newlines(buf: &[u8]) -> usize {
    memchr::memchr_iter(b'\n', buf).count()
}

fn unescape_c_string(s: &str) -> String {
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
