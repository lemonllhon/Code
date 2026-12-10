use std::fs;
use std::path::PathBuf;
use encoding_rs::Encoding;
use execd_vfs::{decode_bytes_with_encoding, resolve_scoped_path, PathAccess, WorkspaceCache};
use regex::Regex;
use serde_json::Value;
use similar::TextDiff;
use crate::{dispatch_single_builtin, BuiltinCtx, StepResult};
use super::{read_inputs_as_string, unescape_c_string};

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

