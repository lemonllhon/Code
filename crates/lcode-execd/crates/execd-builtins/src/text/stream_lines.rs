use std::cmp::Ordering;
use execd_vfs::{decode_bytes_with_encoding, resolve_scoped_path, PathAccess, WorkspaceCache};
use crate::outline::extract_outline_from_path;
use crate::search::display_rel_path;
use crate::{BuiltinCtx, StepResult};
use super::{bytecount_newlines, read_inputs_as_string, split_lines_keep_ending, unescape_c_string};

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

