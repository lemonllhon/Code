use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainOp {
    Seq,
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WordPart {
    Literal(String),
    Var(String),
    LastStatus,
    Pid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordExpr {
    pub parts: Vec<WordPart>,
    pub quoted: bool,
}

impl WordExpr {
    pub fn has_dynamic_var(&self) -> bool {
        self.parts
            .iter()
            .any(|p| !matches!(p, WordPart::Literal(_)))
    }

    pub fn static_literal(&self) -> Option<&str> {
        if self.has_dynamic_var() {
            return None;
        }
        match self.parts.as_slice() {
            [] => Some(""),
            [WordPart::Literal(s)] => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn expand(&self, env: &HashMap<String, String>, last_status: i32) -> String {
        let mut out = String::new();
        for part in &self.parts {
            match part {
                WordPart::Literal(s) => out.push_str(s),
                WordPart::Var(name) => out.push_str(&lookup_env(env, name)),
                WordPart::LastStatus => out.push_str(&last_status.to_string()),
                WordPart::Pid => out.push_str(&std::process::id().to_string()),
            }
        }
        out
    }
}

#[derive(Debug, Clone)]
pub enum RedirSpec {
    StdoutOverwrite(WordExpr),
    StdoutAppend(WordExpr),
    StderrOverwrite(WordExpr),
    StderrAppend(WordExpr),
    StderrToStdout,
    StdinFrom(WordExpr),
}

#[derive(Debug, Clone)]
pub struct SimpleCmd {
    pub env_assigns: Vec<(String, WordExpr)>,
    pub argv: Vec<WordExpr>,
    pub redirs: Vec<RedirSpec>,
}

#[derive(Debug, Clone)]
pub struct Pipeline {
    pub commands: Vec<SimpleCmd>,
}

#[derive(Debug, Clone)]
pub struct ChainItem {
    pub op_before: Option<ChainOp>,
    pub pipeline: Pipeline,
}

const SHELL_KEYWORDS: &[&str] = &[
    "if", "then", "else", "elif", "fi", "for", "in", "while", "until", "do", "done", "case",
    "esac", "select", "function", "time", "coproc", "{", "}", "!", "[[", "]]",
];

/// Parses a POSIX shell command string into a `Vec<ChainItem>` with late-bound variable AST nodes.
/// Returns `Err(())` if any construct requires full external shell semantics (subshells,
/// command substitution, heredocs, backgrounding, unquoted globs, dynamic command names, etc.),
/// guaranteeing zero semantic degradation via `CompatibilityGate`.
pub fn parse_posix_script(input: &str) -> Result<Vec<ChainItem>, ()> {
    let tokens = tokenize_posix(input)?;
    if tokens.is_empty() {
        return Ok(Vec::new());
    }

    let mut items: Vec<ChainItem> = Vec::new();
    let mut current_op: Option<ChainOp> = None;
    let mut current_pipeline: Vec<SimpleCmd> = Vec::new();
    let mut idx = 0usize;

    while idx < tokens.len() {
        if matches!(tokens[idx], Token::Op(OpTok::Semi)) {
            if !current_pipeline.is_empty() {
                items.push(ChainItem {
                    op_before: current_op.take(),
                    pipeline: Pipeline {
                        commands: std::mem::take(&mut current_pipeline),
                    },
                });
            }
            idx += 1;
            continue;
        }

        let cmd = parse_simple_cmd(&tokens, &mut idx)?;
        if cmd.argv.is_empty() && cmd.env_assigns.is_empty() && cmd.redirs.is_empty() {
            return Err(());
        }
        if let Some(first) = cmd.argv.first() {
            // Dynamic command name (`$CMD foo`) or shell keyword -> external shell
            let Some(prog_name) = first.static_literal() else {
                return Err(());
            };
            if !first.quoted && SHELL_KEYWORDS.contains(&prog_name) {
                return Err(());
            }
        }
        current_pipeline.push(cmd);

        if idx >= tokens.len() {
            break;
        }
        match &tokens[idx] {
            Token::Op(OpTok::Pipe) => {
                idx += 1;
                if idx >= tokens.len() {
                    return Err(());
                }
            }
            Token::Op(OpTok::AndIf) => {
                items.push(ChainItem {
                    op_before: current_op.take(),
                    pipeline: Pipeline {
                        commands: std::mem::take(&mut current_pipeline),
                    },
                });
                current_op = Some(ChainOp::And);
                idx += 1;
                if idx >= tokens.len() {
                    return Err(());
                }
            }
            Token::Op(OpTok::OrIf) => {
                items.push(ChainItem {
                    op_before: current_op.take(),
                    pipeline: Pipeline {
                        commands: std::mem::take(&mut current_pipeline),
                    },
                });
                current_op = Some(ChainOp::Or);
                idx += 1;
                if idx >= tokens.len() {
                    return Err(());
                }
            }
            Token::Op(OpTok::Semi) => {
                items.push(ChainItem {
                    op_before: current_op.take(),
                    pipeline: Pipeline {
                        commands: std::mem::take(&mut current_pipeline),
                    },
                });
                current_op = Some(ChainOp::Seq);
                idx += 1;
            }
            _ => return Err(()),
        }
    }

    if !current_pipeline.is_empty() {
        items.push(ChainItem {
            op_before: current_op.take(),
            pipeline: Pipeline {
                commands: current_pipeline,
            },
        });
    }

    Ok(items)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum OpTok {
    Pipe,
    AndIf,
    OrIf,
    Semi,
    RedirOut,
    RedirAppend,
    RedirErrOut,
    RedirErrAppend,
    RedirErrToOut,
    RedirIn,
}

#[derive(Debug, Clone)]
enum Token {
    Word {
        expr: WordExpr,
        has_unquoted_glob: bool,
        has_unquoted_assign_eq: bool,
    },
    Op(OpTok),
}

fn parse_simple_cmd(tokens: &[Token], idx: &mut usize) -> Result<SimpleCmd, ()> {
    let mut env_assigns = Vec::new();
    let mut argv: Vec<WordExpr> = Vec::new();
    let mut redirs = Vec::new();

    while *idx < tokens.len() {
        match &tokens[*idx] {
            Token::Op(OpTok::Pipe | OpTok::AndIf | OpTok::OrIf | OpTok::Semi) => break,
            Token::Op(op) => {
                *idx += 1;
                match op {
                    OpTok::RedirErrToOut => {
                        redirs.push(RedirSpec::StderrToStdout);
                    }
                    OpTok::RedirOut
                    | OpTok::RedirAppend
                    | OpTok::RedirErrOut
                    | OpTok::RedirErrAppend
                    | OpTok::RedirIn => {
                        let Some(Token::Word {
                            expr,
                            has_unquoted_glob,
                            ..
                        }) = tokens.get(*idx)
                        else {
                            return Err(());
                        };
                        if *has_unquoted_glob {
                            return Err(());
                        }
                        *idx += 1;
                        let r = match op {
                            OpTok::RedirOut => RedirSpec::StdoutOverwrite(expr.clone()),
                            OpTok::RedirAppend => RedirSpec::StdoutAppend(expr.clone()),
                            OpTok::RedirErrOut => RedirSpec::StderrOverwrite(expr.clone()),
                            OpTok::RedirErrAppend => RedirSpec::StderrAppend(expr.clone()),
                            OpTok::RedirIn => RedirSpec::StdinFrom(expr.clone()),
                            _ => unreachable!(),
                        };
                        redirs.push(r);
                    }
                    _ => return Err(()),
                }
            }
            Token::Word {
                expr,
                has_unquoted_glob,
                has_unquoted_assign_eq,
            } => {
                if *has_unquoted_glob {
                    return Err(());
                }
                if argv.is_empty() && *has_unquoted_assign_eq {
                    if let Some((k, val_expr)) = split_valid_env_assign_expr(expr) {
                        env_assigns.push((k, val_expr));
                        *idx += 1;
                        continue;
                    }
                }
                argv.push(expr.clone());
                *idx += 1;
            }
        }
    }

    Ok(SimpleCmd {
        env_assigns,
        argv,
        redirs,
    })
}

fn split_valid_env_assign_expr(expr: &WordExpr) -> Option<(String, WordExpr)> {
    let WordPart::Literal(first_lit) = expr.parts.first()? else {
        return None;
    };
    let eq = first_lit.find('=')?;
    if eq == 0 {
        return None;
    }
    let key = &first_lit[..eq];
    let mut chars = key.chars();
    let first_ch = chars.next()?;
    if !(first_ch.is_ascii_alphabetic() || first_ch == '_') {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let mut rhs_parts = Vec::with_capacity(expr.parts.len());
    let after_eq = &first_lit[eq + 1..];
    if !after_eq.is_empty() || expr.parts.len() == 1 {
        rhs_parts.push(WordPart::Literal(after_eq.to_string()));
    }
    rhs_parts.extend_from_slice(&expr.parts[1..]);
    Some((
        key.to_string(),
        WordExpr {
            parts: rhs_parts,
            quoted: expr.quoted,
        },
    ))
}

fn push_literal_char(parts: &mut Vec<WordPart>, ch: char) {
    if let Some(WordPart::Literal(last)) = parts.last_mut() {
        last.push(ch);
    } else {
        parts.push(WordPart::Literal(ch.to_string()));
    }
}

fn single_unquoted_fd(parts: &[WordPart]) -> Option<u8> {
    match parts {
        [WordPart::Literal(s)] if s == "1" => Some(1),
        [WordPart::Literal(s)] if s == "2" => Some(2),
        _ => None,
    }
}

fn tokenize_posix(input: &str) -> Result<Vec<Token>, ()> {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut tokens = Vec::new();

    let mut cur_parts: Vec<WordPart> = Vec::new();
    let mut in_word = false;
    let mut word_quoted = false;
    let mut word_unquoted_glob = false;
    let mut word_unquoted_assign_eq = false;

    let flush_word = |tokens: &mut Vec<Token>,
                      cur_parts: &mut Vec<WordPart>,
                      in_word: &mut bool,
                      word_quoted: &mut bool,
                      word_unquoted_glob: &mut bool,
                      word_unquoted_assign_eq: &mut bool| {
        if *in_word {
            if cur_parts.is_empty() {
                cur_parts.push(WordPart::Literal(String::new()));
            }
            tokens.push(Token::Word {
                expr: WordExpr {
                    parts: std::mem::take(cur_parts),
                    quoted: *word_quoted,
                },
                has_unquoted_glob: *word_unquoted_glob,
                has_unquoted_assign_eq: *word_unquoted_assign_eq,
            });
            *in_word = false;
            *word_quoted = false;
            *word_unquoted_glob = false;
            *word_unquoted_assign_eq = false;
        }
    };

    while i < len {
        let ch = chars[i];

        if ch == ' ' || ch == '\t' || ch == '\r' {
            flush_word(
                &mut tokens,
                &mut cur_parts,
                &mut in_word,
                &mut word_quoted,
                &mut word_unquoted_glob,
                &mut word_unquoted_assign_eq,
            );
            i += 1;
            continue;
        }

        if ch == '\n' || ch == ';' {
            flush_word(
                &mut tokens,
                &mut cur_parts,
                &mut in_word,
                &mut word_quoted,
                &mut word_unquoted_glob,
                &mut word_unquoted_assign_eq,
            );
            if i + 1 < len && ch == ';' && chars[i + 1] == ';' {
                return Err(());
            }
            tokens.push(Token::Op(OpTok::Semi));
            i += 1;
            continue;
        }

        if ch == '#' && !in_word {
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if matches!(ch, '(' | ')' | '`') {
            return Err(());
        }

        if ch == '|' {
            flush_word(
                &mut tokens,
                &mut cur_parts,
                &mut in_word,
                &mut word_quoted,
                &mut word_unquoted_glob,
                &mut word_unquoted_assign_eq,
            );
            if i + 1 < len && chars[i + 1] == '|' {
                tokens.push(Token::Op(OpTok::OrIf));
                i += 2;
            } else if i + 1 < len && chars[i + 1] == '&' {
                return Err(());
            } else {
                tokens.push(Token::Op(OpTok::Pipe));
                i += 1;
            }
            continue;
        }

        if ch == '&' {
            flush_word(
                &mut tokens,
                &mut cur_parts,
                &mut in_word,
                &mut word_quoted,
                &mut word_unquoted_glob,
                &mut word_unquoted_assign_eq,
            );
            if i + 1 < len && chars[i + 1] == '&' {
                tokens.push(Token::Op(OpTok::AndIf));
                i += 2;
                continue;
            }
            return Err(());
        }

        if (ch == '>' || ch == '<')
            && (!in_word || (!word_quoted && single_unquoted_fd(&cur_parts).is_some()))
        {
            let fd_num = if in_word {
                let n = single_unquoted_fd(&cur_parts);
                cur_parts.clear();
                in_word = false;
                word_quoted = false;
                word_unquoted_glob = false;
                word_unquoted_assign_eq = false;
                n
            } else {
                None
            };

            if ch == '<' {
                if fd_num.is_some() || (i + 1 < len && (chars[i + 1] == '<' || chars[i + 1] == '('))
                {
                    return Err(());
                }
                tokens.push(Token::Op(OpTok::RedirIn));
                i += 1;
                continue;
            }

            if i + 1 < len && chars[i + 1] == '&' {
                if fd_num == Some(2) && i + 2 < len && chars[i + 2] == '1' {
                    tokens.push(Token::Op(OpTok::RedirErrToOut));
                    i += 3;
                    continue;
                }
                return Err(());
            }
            let is_append = i + 1 < len && chars[i + 1] == '>';
            let step = if is_append { 2 } else { 1 };
            let tok = match (fd_num.unwrap_or(1), is_append) {
                (1, false) => OpTok::RedirOut,
                (1, true) => OpTok::RedirAppend,
                (2, false) => OpTok::RedirErrOut,
                (2, true) => OpTok::RedirErrAppend,
                _ => return Err(()),
            };
            tokens.push(Token::Op(tok));
            i += step;
            continue;
        }

        if ch == '>' || ch == '<' {
            flush_word(
                &mut tokens,
                &mut cur_parts,
                &mut in_word,
                &mut word_quoted,
                &mut word_unquoted_glob,
                &mut word_unquoted_assign_eq,
            );
            continue;
        }

        if ch == '\'' {
            in_word = true;
            word_quoted = true;
            i += 1;
            while i < len && chars[i] != '\'' {
                push_literal_char(&mut cur_parts, chars[i]);
                i += 1;
            }
            if i >= len {
                return Err(());
            }
            i += 1;
            continue;
        }

        if ch == '"' {
            in_word = true;
            word_quoted = true;
            i += 1;
            while i < len && chars[i] != '"' {
                let c = chars[i];
                if c == '`' {
                    return Err(());
                }
                if c == '\\' {
                    if i + 1 >= len {
                        return Err(());
                    }
                    let next = chars[i + 1];
                    if matches!(next, '$' | '`' | '"' | '\\' | '\n') {
                        if next != '\n' {
                            push_literal_char(&mut cur_parts, next);
                        }
                        i += 2;
                    } else {
                        push_literal_char(&mut cur_parts, '\\');
                        push_literal_char(&mut cur_parts, next);
                        i += 2;
                    }
                    continue;
                }
                if c == '$' {
                    cur_parts.push(parse_dollar_part(&chars, &mut i)?);
                    continue;
                }
                push_literal_char(&mut cur_parts, c);
                i += 1;
            }
            if i >= len {
                return Err(());
            }
            i += 1;
            continue;
        }

        if ch == '\\' {
            if i + 1 >= len {
                return Err(());
            }
            let next = chars[i + 1];
            if next == '\n' {
                i += 2;
                continue;
            }
            in_word = true;
            word_quoted = true;
            push_literal_char(&mut cur_parts, next);
            i += 2;
            continue;
        }

        if ch == '$' {
            in_word = true;
            cur_parts.push(parse_dollar_part(&chars, &mut i)?);
            continue;
        }

        in_word = true;
        if ch == '=' && !word_quoted && cur_parts.len() == 1 {
            word_unquoted_assign_eq = true;
        }
        if matches!(ch, '*' | '?' | '[') || (ch == '{' && chars[i..].contains(&',')) {
            word_unquoted_glob = true;
        }
        push_literal_char(&mut cur_parts, ch);
        i += 1;
    }

    flush_word(
        &mut tokens,
        &mut cur_parts,
        &mut in_word,
        &mut word_quoted,
        &mut word_unquoted_glob,
        &mut word_unquoted_assign_eq,
    );

    Ok(tokens)
}

fn parse_dollar_part(chars: &[char], i: &mut usize) -> Result<WordPart, ()> {
    let len = chars.len();
    debug_assert_eq!(chars[*i], '$');
    if *i + 1 >= len {
        *i += 1;
        return Ok(WordPart::Literal("$".to_string()));
    }
    let next = chars[*i + 1];
    if next == '(' || next == '\'' {
        return Err(());
    }
    if next == '?' {
        *i += 2;
        return Ok(WordPart::LastStatus);
    }
    if next == '$' {
        *i += 2;
        return Ok(WordPart::Pid);
    }
    if next == '{' {
        let mut j = *i + 2;
        while j < len && chars[j] != '}' {
            let c = chars[j];
            if !(c.is_ascii_alphanumeric() || c == '_') {
                return Err(());
            }
            j += 1;
        }
        if j >= len || j == *i + 2 {
            return Err(());
        }
        let name: String = chars[*i + 2..j].iter().collect();
        *i = j + 1;
        return Ok(WordPart::Var(name));
    }
    if next.is_ascii_alphabetic() || next == '_' {
        let mut j = *i + 1;
        while j < len && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
            j += 1;
        }
        let name: String = chars[*i + 1..j].iter().collect();
        *i = j;
        return Ok(WordPart::Var(name));
    }
    *i += 1;
    Ok(WordPart::Literal("$".to_string()))
}

fn lookup_env(env: &HashMap<String, String>, name: &str) -> String {
    if let Some(v) = env.get(name) {
        return v.clone();
    }
    #[cfg(windows)]
    {
        for (k, v) in env {
            if k.eq_ignore_ascii_case(name) {
                return v.clone();
            }
        }
    }
    String::new()
}

#[derive(Debug, Clone)]
pub struct RawChainSegment<'a> {
    pub op_before: Option<ChainOp>,
    pub start_offset: usize,
    pub raw: &'a str,
    pub is_opaque_compound: bool,
}

/// Splits a POSIX shell script at top-level `&&`, `||`, and `;`/`\n` boundaries so leading Tier-0
/// builtin segments can execute in-process even when a later segment invokes an external command
/// or compound shell construct (`if`/`for`/`while`/subshell/command-substitution/heredoc).
pub fn split_top_level_chain_segments(input: &str) -> Option<Vec<RawChainSegment<'_>>> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut segments: Vec<RawChainSegment<'_>> = Vec::new();
    let mut seg_start = 0usize;
    let mut next_op: Option<ChainOp> = None;

    let mut i = 0usize;
    let mut paren_depth = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_backtick = false;
    let mut at_word_boundary = true;
    let mut checked_seg_head = false;

    while i < len {
        let b = bytes[i];

        if in_single {
            if b == b'\'' {
                in_single = false;
            }
            i += 1;
            continue;
        }

        if in_backtick {
            if b == b'\\' && i + 1 < len {
                i += 2;
                continue;
            }
            if b == b'`' {
                in_backtick = false;
            }
            i += 1;
            continue;
        }

        if in_double {
            if b == b'\\' && i + 1 < len {
                i += 2;
                continue;
            }
            if b == b'`' {
                in_backtick = true;
                i += 1;
                continue;
            }
            if b == b'$' && i + 1 < len && bytes[i + 1] == b'(' {
                paren_depth += 1;
                i += 2;
                continue;
            }
            if b == b'"' && paren_depth == 0 {
                in_double = false;
            } else if b == b'(' && paren_depth > 0 {
                paren_depth += 1;
            } else if b == b')' && paren_depth > 0 {
                paren_depth -= 1;
            }
            i += 1;
            continue;
        }

        // Unquoted state
        if b == b'\\' && i + 1 < len {
            checked_seg_head = true;
            at_word_boundary = false;
            i += 2;
            continue;
        }

        if paren_depth == 0 && !checked_seg_head {
            if matches!(b, b' ' | b'\t' | b'\r') {
                i += 1;
                continue;
            }
            if b == b'\n' || b == b';' {
                // Leading empty separator before any command in this segment
                i += 1;
                seg_start = i;
                continue;
            }
            checked_seg_head = true;
            if starts_with_compound_shell_construct(&input[i..]) {
                segments.push(RawChainSegment {
                    op_before: next_op,
                    start_offset: seg_start,
                    raw: &input[seg_start..],
                    is_opaque_compound: true,
                });
                return Some(segments);
            }
        }

        if b == b'#' && at_word_boundary {
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if b == b'\'' {
            in_single = true;
            at_word_boundary = false;
            i += 1;
            continue;
        }
        if b == b'"' {
            in_double = true;
            at_word_boundary = false;
            i += 1;
            continue;
        }
        if b == b'`' {
            in_backtick = true;
            at_word_boundary = false;
            i += 1;
            continue;
        }
        if b == b'$' && i + 1 < len && bytes[i + 1] == b'(' {
            paren_depth += 1;
            at_word_boundary = false;
            i += 2;
            continue;
        }
        if b == b'(' {
            paren_depth += 1;
            at_word_boundary = true;
            i += 1;
            continue;
        }
        if b == b')' {
            if paren_depth == 0 {
                return None;
            }
            paren_depth -= 1;
            at_word_boundary = false;
            i += 1;
            continue;
        }

        if paren_depth > 0 {
            at_word_boundary = matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|' | b'&');
            i += 1;
            continue;
        }

        // Heredoc `<<` at top level consumes subsequent lines -> treat current segment + rest as opaque
        if b == b'<' && i + 1 < len && bytes[i + 1] == b'<' {
            segments.push(RawChainSegment {
                op_before: next_op,
                start_offset: seg_start,
                raw: &input[seg_start..],
                is_opaque_compound: true,
            });
            return Some(segments);
        }

        // Top-level chain operators
        if b == b'&' {
            if i + 1 < len && bytes[i + 1] == b'&' {
                let raw = input[seg_start..i].trim();
                if raw.is_empty() {
                    return None;
                }
                segments.push(RawChainSegment {
                    op_before: next_op,
                    start_offset: seg_start,
                    raw,
                    is_opaque_compound: false,
                });
                next_op = Some(ChainOp::And);
                i += 2;
                seg_start = i;
                checked_seg_head = false;
                at_word_boundary = true;
                continue;
            }
            // Check for `>&` fd redirect (e.g. `2>&1`)
            if i > 0 && (bytes[i - 1] == b'>' || bytes[i - 1] == b'<') {
                at_word_boundary = false;
                i += 1;
                continue;
            }
            // Background operator `cmd &` -> treat current segment + rest as opaque external shell
            segments.push(RawChainSegment {
                op_before: next_op,
                start_offset: seg_start,
                raw: &input[seg_start..],
                is_opaque_compound: true,
            });
            return Some(segments);
        }

        if b == b'|' {
            if i + 1 < len && bytes[i + 1] == b'|' {
                let raw = input[seg_start..i].trim();
                if raw.is_empty() {
                    return None;
                }
                segments.push(RawChainSegment {
                    op_before: next_op,
                    start_offset: seg_start,
                    raw,
                    is_opaque_compound: false,
                });
                next_op = Some(ChainOp::Or);
                i += 2;
                seg_start = i;
                checked_seg_head = false;
                at_word_boundary = true;
                continue;
            }
            // Regular pipe `|` stays within the current pipeline segment
            at_word_boundary = true;
            i += 1;
            continue;
        }

        if b == b';' || b == b'\n' {
            if b == b';' && i + 1 < len && bytes[i + 1] == b';' {
                return None;
            }
            let raw = input[seg_start..i].trim();
            if !raw.is_empty() {
                segments.push(RawChainSegment {
                    op_before: next_op,
                    start_offset: seg_start,
                    raw,
                    is_opaque_compound: false,
                });
                next_op = Some(ChainOp::Seq);
            }
            i += 1;
            seg_start = i;
            checked_seg_head = false;
            at_word_boundary = true;
            continue;
        }

        at_word_boundary = matches!(b, b' ' | b'\t' | b'\r');
        i += 1;
    }

    if in_single || in_double || in_backtick || paren_depth != 0 {
        return None;
    }

    let tail = input[seg_start..].trim();
    if !tail.is_empty() {
        segments.push(RawChainSegment {
            op_before: next_op,
            start_offset: seg_start,
            raw: tail,
            is_opaque_compound: false,
        });
    } else if matches!(next_op, Some(ChainOp::And | ChainOp::Or)) {
        // Trailing `&&` or `||` with no right-hand operand is invalid / incomplete
        return None;
    }

    Some(segments)
}

fn starts_with_compound_shell_construct(rest: &str) -> bool {
    let trimmed = rest.trim_start();
    if trimmed.starts_with('(') || trimmed.starts_with('{') || trimmed.starts_with("[[") {
        return true;
    }
    let word_end = trimmed
        .find(|c: char| c.is_ascii_whitespace() || matches!(c, ';' | '|' | '&' | '(' | ')'))
        .unwrap_or(trimmed.len());
    let first_word = &trimmed[..word_end];
    matches!(
        first_word,
        "if" | "for" | "while" | "until" | "case" | "select" | "function" | "time" | "coproc" | "!"
    )
}
