use execd_protocol::OutlineSymbol;

#[derive(Debug, Clone)]
enum CScope {
    Namespace,
    TypeDef { name: String, sym_idx: usize },
    Callable { sym_idx: usize },
    Other,
}

#[derive(Debug, Clone)]
enum PendingHeader {
    Namespace,
    TypeDef { name: String, sym_idx: usize },
    Callable { sym_idx: usize },
}

pub fn extract_cfamily_outline(
    lines: &[&str],
    is_cpp_or_c: bool,
    cap: usize,
) -> Vec<OutlineSymbol> {
    let mut out: Vec<OutlineSymbol> = Vec::new();
    let mut scopes: Vec<CScope> = Vec::new();
    let mut in_block_comment = false;

    let clean_lines: Vec<String> = lines
        .iter()
        .map(|raw| strip_c_comments_and_strings(raw, &mut in_block_comment))
        .collect();

    let mut pending: Option<PendingHeader> = None;
    let mut skip_until_line: usize = 0;

    for idx in 0..lines.len() {
        let line_no = idx + 1;
        let clean = &clean_lines[idx];
        let trimmed = clean.trim();

        let inside_body = scopes
            .iter()
            .any(|s| matches!(s, CScope::Callable { .. } | CScope::Other));

        if !inside_body
            && idx >= skip_until_line
            && pending.is_none()
            && !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with("using ")
            && !trimmed.starts_with("typedef ")
            && !trimmed.starts_with("friend ")
            && !trimmed.starts_with("static_assert")
        {
            if let Some((ns_name, header_end_idx, _has_open_brace)) =
                try_match_namespace(&clean_lines, idx)
            {
                if out.len() < cap {
                    out.push(OutlineSymbol {
                        kind: "namespace".to_string(),
                        name: ns_name,
                        signature: collapse_signature(lines, idx, header_end_idx),
                        start_line: line_no,
                        end_line: line_no,
                    });
                }
                skip_until_line = header_end_idx;
                pending = Some(PendingHeader::Namespace);
            } else if let Some((kind, type_name, header_end_idx)) =
                try_match_type_decl(&clean_lines, idx)
            {
                if out.len() < cap {
                    let sym_idx = out.len();
                    out.push(OutlineSymbol {
                        kind: kind.to_string(),
                        name: type_name.clone(),
                        signature: collapse_signature(lines, idx, header_end_idx),
                        start_line: line_no,
                        end_line: line_no,
                    });
                    pending = Some(PendingHeader::TypeDef {
                        name: type_name,
                        sym_idx,
                    });
                } else {
                    pending = Some(PendingHeader::Namespace);
                }
                skip_until_line = header_end_idx;
            } else if out.len() < cap {
                let enclosing_type = scopes.iter().rev().find_map(|s| match s {
                    CScope::TypeDef { name, .. } => Some(name.as_str()),
                    _ => None,
                });
                if let Some(m) = try_match_callable(&clean_lines, idx, enclosing_type, is_cpp_or_c)
                {
                    let sym_idx = out.len();
                    out.push(OutlineSymbol {
                        kind: m.kind,
                        name: m.name,
                        signature: collapse_signature(lines, idx, m.header_end_idx),
                        start_line: line_no,
                        end_line: (m.header_end_idx + 1).max(line_no),
                    });
                    skip_until_line = m.header_end_idx;
                    if m.has_body {
                        pending = Some(PendingHeader::Callable { sym_idx });
                    } else {
                        skip_until_line = m.header_end_idx + 1;
                    }
                }
            }
        }

        // Process braces on this line in exact lexical order
        for b in clean.bytes() {
            if b == b'{' {
                let next_scope = if idx >= skip_until_line {
                    match pending.take() {
                        Some(PendingHeader::Namespace) => CScope::Namespace,
                        Some(PendingHeader::TypeDef { name, sym_idx }) => {
                            CScope::TypeDef { name, sym_idx }
                        }
                        Some(PendingHeader::Callable { sym_idx }) => CScope::Callable { sym_idx },
                        None => CScope::Other,
                    }
                } else {
                    CScope::Other
                };
                scopes.push(next_scope);
            } else if b == b'}' {
                if let Some(popped) = scopes.pop() {
                    match popped {
                        CScope::TypeDef { sym_idx, .. } | CScope::Callable { sym_idx } => {
                            if let Some(sym) = out.get_mut(sym_idx) {
                                sym.end_line = line_no;
                            }
                        }
                        CScope::Namespace | CScope::Other => {}
                    }
                }
            } else if b == b';' && idx >= skip_until_line {
                // Statement ended before opening `{` -> cancel any stale pending header
                pending = None;
            }
        }
    }

    let total = lines.len();
    for scope in scopes {
        if let CScope::TypeDef { sym_idx, .. } | CScope::Callable { sym_idx } = scope {
            if let Some(sym) = out.get_mut(sym_idx) {
                sym.end_line = total.max(sym.start_line);
            }
        }
    }

    out
}

fn try_match_namespace(clean_lines: &[String], idx: usize) -> Option<(String, usize, bool)> {
    let trimmed = clean_lines[idx].trim();
    let rest = trimmed
        .strip_prefix("inline namespace")
        .or_else(|| trimmed.strip_prefix("namespace"))?;
    if !rest.is_empty() && !rest.starts_with(char::is_whitespace) && !rest.starts_with('{') {
        return None;
    }
    let rest = rest.trim_start();
    if rest.contains('=') || rest.ends_with(';') {
        // `namespace alias = foo::bar;`
        return None;
    }
    let name_part = rest.split('{').next().unwrap_or("").trim();
    let name = if name_part.is_empty() {
        "(anonymous)".to_string()
    } else {
        take_qualified_cpp_name(name_part)
    };
    if name.is_empty() {
        return None;
    }
    if rest.contains('{') {
        return Some((name, idx, true));
    }
    if let Some(next) = clean_lines.get(idx + 1) {
        if next.trim_start().starts_with('{') {
            return Some((name, idx + 1, true));
        }
    }
    None
}

fn try_match_type_decl(
    clean_lines: &[String],
    idx: usize,
) -> Option<(&'static str, String, usize)> {
    let mut s = clean_lines[idx].trim();
    if let Some(after_t) = s.strip_prefix("template") {
        let after_t = after_t.trim_start();
        if after_t.starts_with('<') {
            let gt = find_matching_angle(after_t)?;
            s = after_t[gt + 1..].trim_start();
        }
    }
    for prefix in [
        "public ",
        "private ",
        "protected ",
        "internal ",
        "abstract ",
        "final ",
        "sealed ",
        "static ",
    ] {
        while let Some(r) = s.strip_prefix(prefix) {
            s = r.trim_start();
        }
    }

    let (kind, after_kw) = if let Some(r) = s.strip_prefix("enum class ") {
        ("enum", r)
    } else if let Some(r) = s.strip_prefix("enum struct ") {
        ("enum", r)
    } else if let Some(r) = s.strip_prefix("class ") {
        ("class", r)
    } else if let Some(r) = s.strip_prefix("struct ") {
        ("struct", r)
    } else if let Some(r) = s.strip_prefix("interface ") {
        ("interface", r)
    } else if let Some(r) = s.strip_prefix("enum ") {
        ("enum", r)
    } else if let Some(r) = s.strip_prefix("union ") {
        ("struct", r)
    } else {
        let r = s.strip_prefix("record ")?;
        ("record", r)
    };

    // Join up to 4 lines to locate `{` vs `;` (forward decl `class Foo;` must be skipped!)
    let mut joined = String::new();
    let mut brace_line = None;
    let max_end = (idx + 4).min(clean_lines.len());
    for (offset, line) in clean_lines[idx..max_end].iter().enumerate() {
        let piece = if offset == 0 { after_kw } else { line.as_str() };
        for ch in piece.chars() {
            if ch == ';' {
                return None;
            }
            if ch == '{' {
                brace_line = Some(idx + offset);
                break;
            }
            joined.push(ch);
        }
        if brace_line.is_some() {
            break;
        }
        joined.push(' ');
    }
    let header_end_idx = brace_line?;

    // Extract actual type name before `:` / `final` / `extends` / `implements` / `<`, skipping export macros like `PLATFORM_EXPORT` or `COMPONENT_EXPORT(X)`
    let head = strip_paren_groups(&joined);
    let before_inherit = head
        .split(':')
        .next()
        .unwrap_or(&head)
        .split('<')
        .next()
        .unwrap_or(&head);
    let mut candidates: Vec<&str> = Vec::new();
    for tok in before_inherit.split_whitespace() {
        if matches!(
            tok,
            "final" | "sealed" | "extends" | "implements" | "where" | "alignas"
        ) {
            break;
        }
        if is_valid_cpp_ident(tok) {
            candidates.push(tok);
        }
    }
    let name = candidates.last()?.to_string();
    Some((kind, name, header_end_idx))
}

struct CallableMatch {
    kind: String,
    name: String,
    header_end_idx: usize,
    has_body: bool,
}

fn try_match_callable(
    clean_lines: &[String],
    idx: usize,
    enclosing_type: Option<&str>,
    is_cpp_or_c: bool,
) -> Option<CallableMatch> {
    let first = clean_lines[idx].trim();
    if first.is_empty()
        || first.starts_with("template")
        || first.starts_with("return ")
        || first.starts_with("else ")
        || first.starts_with("case ")
        || first.starts_with("default:")
    {
        // Note: if `template <...>` is on its own line, the next line has the actual function signature.
        if !first.starts_with("template") || !first.contains('(') {
            return None;
        }
    }
    if !first.contains('(') {
        return None;
    }

    // Join up to 12 lines to close parameter list `(...)` and inspect trailing `{` or `;`
    let max_end = (idx + 12).min(clean_lines.len());
    let mut window = String::new();
    let mut line_end_offsets: Vec<(usize, usize)> = Vec::new();
    for (off, l) in clean_lines[idx..max_end].iter().enumerate() {
        if off > 0 {
            window.push(' ');
        }
        window.push_str(l.trim());
        line_end_offsets.push((window.len(), idx + off));
    }

    // Strip leading `template <...>` if on the same line
    let mut scan_start = 0usize;
    let w_trim = window.trim_start();
    if let Some(after_t) = w_trim.strip_prefix("template") {
        let ws = after_t.len() - after_t.trim_start().len();
        if after_t.trim_start().starts_with('<') {
            if let Some(gt) = find_matching_angle(after_t.trim_start()) {
                scan_start = (window.len() - w_trim.len()) + "template".len() + ws + gt + 1;
            }
        }
    }

    let sub = &window[scan_start..];
    let open_paren_rel = find_param_open_paren(sub)?;
    let prefix = sub[..open_paren_rel].trim();
    if prefix.is_empty() || prefix.contains(';') || prefix.contains('{') || prefix.contains('=') {
        return None;
    }

    let close_paren_rel = find_matching_paren(&sub[open_paren_rel..])? + open_paren_rel;
    let after_paren = sub[close_paren_rel + 1..].trim_start();

    // Check what terminates the callable header
    let (term_pos_in_after, has_body) =
        classify_post_param_tail(after_paren, enclosing_type.is_some())?;
    let total_byte_pos = scan_start
        + close_paren_rel
        + 1
        + (sub[close_paren_rel + 1..].len() - after_paren.len())
        + term_pos_in_after;
    let header_end_idx = line_end_offsets
        .iter()
        .find(|&&(end_off, _)| total_byte_pos <= end_off)
        .map(|&(_, l_idx)| l_idx)
        .unwrap_or(idx);

    let raw_name = extract_callable_name(prefix)?;
    if is_disallowed_callable_name(&raw_name, prefix, enclosing_type) {
        return None;
    }

    let is_qualified = raw_name.contains("::");
    let (kind, final_name) = if let Some(cls) = enclosing_type {
        let sep = if is_cpp_or_c { "::" } else { "." };
        let qualified = if is_qualified {
            raw_name
        } else {
            format!("{}{}{}", cls, sep, raw_name)
        };
        ("method".to_string(), qualified)
    } else if is_qualified {
        ("method".to_string(), raw_name)
    } else {
        ("function".to_string(), raw_name)
    };

    Some(CallableMatch {
        kind,
        name: final_name,
        header_end_idx,
        has_body,
    })
}

fn find_param_open_paren(sub: &str) -> Option<usize> {
    let bytes = sub.as_bytes();
    let mut angle_depth = 0i32;
    let mut i = 0usize;
    while i < bytes.len() {
        // Don't get confused by `operator()` or `operator<` / `operator<<`
        if sub[i..].starts_with("operator") {
            let after_op = &sub[i + "operator".len()..];
            if after_op.starts_with(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
                let op_trim = after_op.trim_start();
                if op_trim.starts_with("()") {
                    let skip = (after_op.len() - op_trim.len()) + 2;
                    i += "operator".len() + skip;
                    continue;
                }
                // Find `(` directly for `operator<`, `operator<<`, `operator==`, etc.
                if let Some(p) = after_op.find('(') {
                    return Some(i + "operator".len() + p);
                }
            }
        }
        match bytes[i] {
            b'<' => angle_depth += 1,
            b'>' => angle_depth = (angle_depth - 1).max(0),
            b'(' if angle_depth == 0 => {
                // Skip `__declspec(...)` / `__attribute__((...))` / `COMPONENT_EXPORT(...)` macros in return type!
                let before = sub[..i].trim_end();
                let last_word = before
                    .rsplit(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .next()
                    .unwrap_or("");
                if matches!(
                    last_word,
                    "__declspec" | "__attribute__" | "alignas" | "decltype"
                ) || (last_word.ends_with("_EXPORT")
                    && last_word.chars().all(|c| !c.is_ascii_lowercase()))
                {
                    if let Some(close) = find_matching_paren(&sub[i..]) {
                        i += close + 1;
                        continue;
                    }
                }
                return Some(i);
            }
            b';' | b'{' | b'}' if angle_depth == 0 => return None,
            _ => {}
        }
        i += 1;
    }
    None
}

fn classify_post_param_tail(after_paren: &str, inside_type_def: bool) -> Option<(usize, bool)> {
    let bytes = after_paren.as_bytes();
    let mut paren_depth = 0i32;
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'(' => paren_depth += 1,
            b')' => {
                paren_depth -= 1;
                if paren_depth < 0 {
                    return None;
                }
            }
            b'{' if paren_depth == 0 => {
                // Could be method body `{` OR brace-init inside C++ constructor `: member_{0} {`!
                let before_brace = after_paren[..i].trim();
                if before_brace.contains(':') {
                    // Constructor initializer list: look for the body `{` after any `member_{...}`!
                    if let Some(body_pos) = find_ctor_body_brace(after_paren) {
                        return Some((body_pos, true));
                    }
                }
                return Some((i, true));
            }
            b';' if paren_depth == 0 => {
                if inside_type_def {
                    return Some((i, false));
                }
                return None;
            }
            _ => {}
        }
    }
    None
}

fn find_ctor_body_brace(after_paren: &str) -> Option<usize> {
    let bytes = after_paren.as_bytes();
    let colon_idx = after_paren.find(':')?;
    // Ensure it's single `:` initializer list, not `::`
    if bytes.get(colon_idx + 1) == Some(&b':') {
        return after_paren.find('{');
    }
    let mut i = colon_idx + 1;
    let mut paren_d = 0i32;
    let mut expect_member_init = true;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if paren_d > 0 {
            if b == b'(' {
                paren_d += 1;
            } else if b == b')' {
                paren_d -= 1;
            }
            i += 1;
            continue;
        }
        if expect_member_init {
            // Read `member_name` followed by `(...)` or `{...}`
            if b == b'{' {
                return Some(i);
            }
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric()
                    || matches!(bytes[i], b'_' | b':' | b'<' | b'>'))
            {
                i += 1;
            }
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= bytes.len() {
                return None;
            }
            if bytes[i] == b'(' {
                let close = find_matching_paren(&after_paren[i..])?;
                i += close + 1;
                expect_member_init = false;
            } else if bytes[i] == b'{' {
                let close = find_matching_curly(&after_paren[i..])?;
                i += close + 1;
                expect_member_init = false;
            } else {
                return None;
            }
        } else if b == b',' {
            expect_member_init = true;
            i += 1;
        } else if b == b'{' {
            return Some(i);
        } else if b == b';' {
            return None;
        } else {
            i += 1;
        }
    }
    None
}

fn extract_callable_name(prefix: &str) -> Option<String> {
    let p = prefix.trim_end();
    if let Some(op_idx) = p.rfind("operator") {
        let before_op = &p[..op_idx];
        if before_op.is_empty()
            || before_op.ends_with("::")
            || before_op.ends_with(char::is_whitespace)
        {
            let qual_start = before_op
                .rfind(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '_' | ':' | '~'))
                .map(|pos| pos + 1)
                .unwrap_or(0);
            return Some(p[qual_start..].split_whitespace().collect::<String>());
        }
    }

    // Walk backwards across optional template `<...>` on function name and `Class::Method` / `~Class`
    let mut end = p.len();
    if p.ends_with('>') {
        if let Some(lt) = rfind_matching_angle(p) {
            end = lt;
        }
    }
    let head = p[..end].trim_end();
    let start = head
        .rfind(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '_' | ':' | '~' | '$'))
        .map(|pos| pos + 1)
        .unwrap_or(0);
    let cand = head[start..].trim_start_matches(':');
    if cand.is_empty() {
        return None;
    }
    Some(cand.to_string())
}

fn is_disallowed_callable_name(name: &str, prefix: &str, enclosing_type: Option<&str>) -> bool {
    let bare = name.rsplit("::").next().unwrap_or(name);
    if matches!(
        bare,
        "if" | "for"
            | "while"
            | "switch"
            | "catch"
            | "synchronized"
            | "return"
            | "sizeof"
            | "alignof"
            | "decltype"
            | "static_assert"
    ) {
        return true;
    }
    // At file/namespace scope (not inside a class/struct), a true C/C++ function definition ALWAYS has
    // either a return type before the name (so `prefix` has tokens before `name`) OR is an out-of-line
    // qualified constructor/destructor (`ClassName::ClassName` / `ClassName::~ClassName`)!
    // Standalone `MACRO_NAME(args) {` without a return type is a macro (e.g. `TEST_F(FooTest, Bar) {` — wait: keeping or filtering macros?).
    let before_name = prefix[..prefix.len().saturating_sub(name.len())].trim();
    if enclosing_type.is_none() && before_name.is_empty() && !name.contains("::") {
        // Allow GTest `TEST` / `TEST_F` / `TEST_P`? No, without return type it's a macro invocation; skip unless constructor inside class!
        return true;
    }
    false
}

fn collapse_signature(lines: &[&str], start_idx: usize, end_idx: usize) -> String {
    let mut joined = String::new();
    for raw in &lines[start_idx..=end_idx.min(lines.len() - 1)] {
        let t = raw.trim();
        if t.is_empty() || t.starts_with("//") {
            continue;
        }
        if !joined.is_empty() {
            joined.push(' ');
        }
        joined.push_str(t);
    }
    let clean = joined
        .split('{')
        .next()
        .unwrap_or(&joined)
        .trim()
        .trim_end_matches(';')
        .trim();
    if clean.chars().count() <= 140 {
        clean.to_string()
    } else {
        let mut s: String = clean.chars().take(137).collect();
        s.push_str("...");
        s
    }
}

fn strip_paren_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut d = 0i32;
    for ch in s.chars() {
        if ch == '(' {
            d += 1;
        } else if ch == ')' {
            d = (d - 1).max(0);
        } else if d == 0 {
            out.push(ch);
        }
    }
    out
}

fn take_qualified_cpp_name(s: &str) -> String {
    s.chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(*c, '_' | ':'))
        .collect()
}

fn is_valid_cpp_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn find_matching_angle(s: &str) -> Option<usize> {
    let mut d = 0i32;
    for (i, ch) in s.char_indices() {
        if ch == '<' {
            d += 1;
        } else if ch == '>' {
            d -= 1;
            if d == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn rfind_matching_angle(s: &str) -> Option<usize> {
    let mut d = 0i32;
    for (i, ch) in s.char_indices().rev() {
        if ch == '>' {
            d += 1;
        } else if ch == '<' {
            d -= 1;
            if d == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn find_matching_paren(s: &str) -> Option<usize> {
    let mut d = 0i32;
    for (i, ch) in s.char_indices() {
        if ch == '(' {
            d += 1;
        } else if ch == ')' {
            d -= 1;
            if d == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn find_matching_curly(s: &str) -> Option<usize> {
    let mut d = 0i32;
    for (i, ch) in s.char_indices() {
        if ch == '{' {
            d += 1;
        } else if ch == '}' {
            d -= 1;
            if d == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn strip_c_comments_and_strings(raw: &str, in_block_comment: &mut bool) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if *in_block_comment {
            if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                *in_block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            break;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            *in_block_comment = true;
            i += 2;
            continue;
        }
        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            let quote = b;
            out.push(' ');
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        out.push(b as char);
        i += 1;
    }
    out
}
