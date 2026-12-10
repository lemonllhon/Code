use std::path::Path;
use std::sync::Arc;

use execd_protocol::OutlineSymbol;
use execd_vfs::{
    decode_bytes_with_encoding, is_probably_binary, CachedOutlineSnapshot, WorkspaceCache,
};

use crate::outline_cfamily::extract_cfamily_outline;
use crate::outline_treesitter::{try_extract_treesitter_outline, TsDialect};

const MAX_CACHED_OUTLINE_SYMBOLS: usize = 2_000;

pub struct OutlineExtractResult {
    pub language: String,
    pub total_lines: usize,
    pub symbols: Vec<OutlineSymbol>,
}

pub fn extract_outline_from_path(
    path: &Path,
    max_symbols: usize,
) -> Result<OutlineExtractResult, String> {
    extract_outline_from_path_with_cache(WorkspaceCache::global(), path, max_symbols)
}

pub fn extract_outline_from_path_with_cache(
    cache: &WorkspaceCache,
    path: &Path,
    max_symbols: usize,
) -> Result<OutlineExtractResult, String> {
    let cap = if max_symbols == 0 { 500 } else { max_symbols };
    let (key, mtime_ns, size) = cache.file_stamp(path)?;

    if cap <= MAX_CACHED_OUTLINE_SYMBOLS {
        if let Some(hit) = cache.get_outline(&key, mtime_ns, size) {
            return Ok(OutlineExtractResult {
                language: hit.language,
                total_lines: hit.total_lines,
                symbols: hit.symbols.iter().take(cap).cloned().collect(),
            });
        }
    }

    let bytes = cache.read_file_bytes(path)?;
    if is_probably_binary(&bytes) {
        return Err(format!(
            "{}: binary file cannot be outlined",
            path.display()
        ));
    }
    let text = decode_bytes_with_encoding(&bytes, None)?;
    let lang = detect_language(path);
    let ts_dialect = detect_ts_dialect(path);
    let parse_cap = cap.max(MAX_CACHED_OUTLINE_SYMBOLS);
    let full = extract_outline_with_dialect(&text, lang, ts_dialect, parse_cap);

    if parse_cap == MAX_CACHED_OUTLINE_SYMBOLS {
        cache.put_outline(
            key,
            mtime_ns,
            size,
            CachedOutlineSnapshot {
                language: full.language.clone(),
                total_lines: full.total_lines,
                symbols: Arc::from(full.symbols.clone()),
            },
        );
    }

    Ok(OutlineExtractResult {
        language: full.language,
        total_lines: full.total_lines,
        symbols: full.symbols.into_iter().take(cap).collect(),
    })
}

fn detect_ts_dialect(path: &Path) -> Option<TsDialect> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "tsx" | "jsx" => Some(TsDialect::Tsx),
        "ts" | "mts" | "cts" | "js" | "mjs" | "cjs" => Some(TsDialect::TypeScript),
        _ => None,
    }
}

pub fn detect_language(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "rs" => "rust",
        "py" | "pyi" => "python",
        "go" => "go",
        "java" | "kt" | "kts" => "java",
        "c" | "h" | "cc" | "cpp" | "cxx" | "hh" | "hpp" | "hxx" | "inl" | "ipp" | "mm" | "m"
        | "cs" => "c-family",
        "md" | "mdx" => "markdown",
        "json" => "json",
        _ => "text",
    }
}

pub fn extract_outline_from_str(
    text: &str,
    language: &str,
    max_symbols: usize,
) -> OutlineExtractResult {
    extract_outline_with_dialect(text, language, None, max_symbols)
}

fn extract_outline_with_dialect(
    text: &str,
    language: &str,
    ts_dialect: Option<TsDialect>,
    max_symbols: usize,
) -> OutlineExtractResult {
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();
    let cap = if max_symbols == 0 { 500 } else { max_symbols };

    if let Some(ast_symbols) = try_extract_treesitter_outline(text, language, ts_dialect, cap) {
        return OutlineExtractResult {
            language: language.to_string(),
            total_lines,
            symbols: ast_symbols,
        };
    }

    let symbols = match language {
        "markdown" => outline_markdown(&lines, cap),
        "python" => outline_python(&lines, cap),
        "json" => outline_json(&lines, cap),
        "typescript" | "javascript" => outline_brace_lang(&lines, cap, BraceLang::TsJs),
        "rust" => outline_brace_lang(&lines, cap, BraceLang::Rust),
        "go" => outline_brace_lang(&lines, cap, BraceLang::Go),
        "c-family" => extract_cfamily_outline(&lines, true, cap),
        "java" => extract_cfamily_outline(&lines, false, cap),
        _ => outline_markdown(&lines, cap),
    };

    OutlineExtractResult {
        language: language.to_string(),
        total_lines,
        symbols,
    }
}

fn outline_markdown(lines: &[&str], cap: usize) -> Vec<OutlineSymbol> {
    let mut out = Vec::new();
    let mut in_fence = false;
    for (idx, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if trimmed.starts_with('#') {
            let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
            if (1..=6).contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
                let title = trimmed[hashes + 1..].trim();
                if !title.is_empty() {
                    let line_no = idx + 1;
                    out.push(OutlineSymbol {
                        kind: format!("h{}", hashes),
                        name: title.to_string(),
                        signature: trimmed.trim().to_string(),
                        start_line: line_no,
                        end_line: line_no,
                    });
                    if out.len() >= cap {
                        break;
                    }
                }
            }
        }
    }
    for i in 0..out.len() {
        let next_start = out.get(i + 1).map(|s| s.start_line.saturating_sub(1));
        out[i].end_line = next_start.unwrap_or(lines.len()).max(out[i].start_line);
    }
    out
}

fn outline_json(lines: &[&str], cap: usize) -> Vec<OutlineSymbol> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    for (idx, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if depth == 1 && trimmed.starts_with('"') {
            if let Some(end_q) = trimmed[1..].find('"') {
                let key = &trimmed[1..1 + end_q];
                let rest = trimmed[1 + end_q + 1..].trim_start();
                if rest.starts_with(':') {
                    let line_no = idx + 1;
                    out.push(OutlineSymbol {
                        kind: "property".to_string(),
                        name: key.to_string(),
                        signature: truncate_sig(trimmed),
                        start_line: line_no,
                        end_line: line_no,
                    });
                }
            }
        }
        depth += count_json_brace_delta(raw);
        if out.len() >= cap {
            break;
        }
    }
    out
}

fn count_json_brace_delta(line: &str) -> i32 {
    let mut delta = 0i32;
    let mut in_str = false;
    let mut esc = false;
    for ch in line.chars() {
        if in_str {
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '{' | '[' => delta += 1,
            '}' | ']' => delta -= 1,
            _ => {}
        }
    }
    delta
}

fn outline_python(lines: &[&str], cap: usize) -> Vec<OutlineSymbol> {
    let mut raw_syms: Vec<(usize, OutlineSymbol)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - trimmed.len();
        if indent > 8 {
            continue;
        }
        let (kind, rest) = if let Some(r) = trimmed.strip_prefix("class ") {
            ("class", r)
        } else if let Some(r) = trimmed.strip_prefix("async def ") {
            (
                if indent == 0 {
                    "async_function"
                } else {
                    "method"
                },
                r,
            )
        } else if let Some(r) = trimmed.strip_prefix("def ") {
            (if indent == 0 { "function" } else { "method" }, r)
        } else {
            continue;
        };
        let name = take_ident(rest);
        if name.is_empty() {
            continue;
        }
        let line_no = idx + 1;
        raw_syms.push((
            indent,
            OutlineSymbol {
                kind: kind.to_string(),
                name,
                signature: truncate_sig(trimmed.trim_end_matches(':')),
                start_line: line_no,
                end_line: line_no,
            },
        ));
        if raw_syms.len() >= cap {
            break;
        }
    }

    let total = lines.len();
    let mut out = Vec::with_capacity(raw_syms.len());
    for (ind, mut sym) in raw_syms {
        let mut end = total;
        for (idx, line) in lines.iter().enumerate().skip(sym.start_line) {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') {
                continue;
            }
            let cur_indent = line.len() - line.trim_start().len();
            if cur_indent <= ind {
                end = idx;
                break;
            }
        }
        while end > sym.start_line && lines[end - 1].trim().is_empty() {
            end -= 1;
        }
        sym.end_line = end.max(sym.start_line);
        out.push(sym);
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BraceLang {
    TsJs,
    Rust,
    Go,
}

fn outline_brace_lang(lines: &[&str], cap: usize, lang: BraceLang) -> Vec<OutlineSymbol> {
    let mut out: Vec<OutlineSymbol> = Vec::new();
    let mut open_stack: Vec<(usize, i32)> = Vec::new();
    let mut brace_depth = 0i32;
    let mut in_block_comment = false;

    for (idx, raw) in lines.iter().enumerate() {
        let line_no = idx + 1;
        let clean = strip_comments_and_strings(raw, &mut in_block_comment);
        let trimmed = clean.trim();

        if !trimmed.is_empty() && brace_depth <= 2 {
            if let Some((kind, name)) = match_declaration(trimmed, brace_depth, lang) {
                let sig = truncate_sig(raw.trim().trim_end_matches('{').trim());
                let sym_idx = out.len();
                out.push(OutlineSymbol {
                    kind,
                    name,
                    signature: sig,
                    start_line: line_no,
                    end_line: line_no,
                });
                let delta = brace_delta(&clean);
                if clean.contains('{') && brace_depth + delta > brace_depth {
                    open_stack.push((sym_idx, brace_depth));
                }
            }
        }

        let prev_depth = brace_depth;
        brace_depth = (brace_depth + brace_delta(&clean)).max(0);

        if brace_depth < prev_depth {
            while let Some(&(_, target_depth)) = open_stack.last() {
                if brace_depth <= target_depth {
                    let (sym_idx, _) = open_stack.pop().unwrap();
                    out[sym_idx].end_line = line_no;
                } else {
                    break;
                }
            }
        }

        if out.len() >= cap && open_stack.is_empty() {
            break;
        }
    }

    for (sym_idx, _) in open_stack {
        out[sym_idx].end_line = lines.len().max(out[sym_idx].start_line);
    }
    out
}

fn match_declaration(trimmed: &str, depth: i32, lang: BraceLang) -> Option<(String, String)> {
    match lang {
        BraceLang::TsJs => match_ts_js_decl(trimmed, depth),
        BraceLang::Rust => match_rust_decl(trimmed, depth),
        BraceLang::Go => match_go_decl(trimmed, depth),
    }
}

fn match_ts_js_decl(s: &str, depth: i32) -> Option<(String, String)> {
    let mut rest = s;
    for prefix in [
        "export default ",
        "export ",
        "declare ",
        "abstract ",
        "public ",
        "private ",
        "protected ",
        "readonly ",
        "static ",
        "override ",
        "async ",
    ] {
        while let Some(r) = rest.strip_prefix(prefix) {
            rest = r.trim_start();
        }
    }
    for (kw, kind) in [
        ("function* ", "function"),
        ("function ", "function"),
        ("class ", "class"),
        ("interface ", "interface"),
        ("type ", "type"),
        ("enum ", "enum"),
        ("const enum ", "enum"),
        ("namespace ", "namespace"),
    ] {
        if let Some(r) = rest.strip_prefix(kw) {
            let name = take_ident(r);
            if !name.is_empty() {
                return Some((kind.to_string(), name));
            }
        }
    }
    if depth == 0 {
        for kw in ["const ", "let ", "var "] {
            if let Some(r) = rest.strip_prefix(kw) {
                let name = take_ident(r);
                if !name.is_empty() {
                    let kind = if r.contains("=>") {
                        "function"
                    } else {
                        "const"
                    };
                    return Some((kind.to_string(), name));
                }
            }
        }
    } else if depth == 1 {
        let r = rest
            .strip_prefix("get ")
            .or_else(|| rest.strip_prefix("set "))
            .unwrap_or(rest);
        let name = take_ident(r);
        if !name.is_empty()
            && !matches!(
                name.as_str(),
                "if" | "for" | "while" | "switch" | "catch" | "return" | "new" | "throw"
            )
        {
            let after = r[name.len()..].trim_start();
            if (after.starts_with('(') || after.starts_with('<')) && r.contains('{') {
                return Some(("method".to_string(), name));
            }
        }
    }
    None
}

fn match_rust_decl(s: &str, depth: i32) -> Option<(String, String)> {
    if depth > 1 {
        return None;
    }
    let mut rest = s;
    if let Some(r) = rest.strip_prefix("pub") {
        rest = r.trim_start();
        if rest.starts_with('(') {
            if let Some(close) = rest.find(')') {
                rest = rest[close + 1..].trim_start();
            }
        }
    }
    for prefix in ["default ", "async ", "const ", "unsafe "] {
        if let Some(r) = rest.strip_prefix(prefix) {
            rest = r.trim_start();
        }
    }
    if rest.starts_with("extern ") {
        if let Some(fn_pos) = rest.find("fn ") {
            rest = &rest[fn_pos..];
        }
    }
    for (kw, kind) in [
        ("fn ", if depth == 0 { "fn" } else { "method" }),
        ("struct ", "struct"),
        ("enum ", "enum"),
        ("trait ", "trait"),
        ("type ", "type"),
        ("mod ", "mod"),
        ("const ", "const"),
        ("static ", "static"),
        ("macro_rules! ", "macro"),
    ] {
        if let Some(r) = rest.strip_prefix(kw) {
            let name = take_ident(r);
            if !name.is_empty() {
                return Some((kind.to_string(), name));
            }
        }
    }
    if let Some(r) = rest.strip_prefix("impl") {
        let mut r = r.trim_start();
        if r.starts_with('<') {
            if let Some(gt) = find_matching_angle(r) {
                r = r[gt + 1..].trim_start();
            }
        }
        let target = r
            .split('{')
            .next()
            .unwrap_or(r)
            .split("where")
            .next()
            .unwrap_or(r)
            .trim();
        if !target.is_empty() {
            return Some(("impl".to_string(), target.to_string()));
        }
    }
    None
}

fn match_go_decl(s: &str, depth: i32) -> Option<(String, String)> {
    if depth > 0 {
        return None;
    }
    if let Some(r) = s.strip_prefix("func ") {
        let r = r.trim_start();
        if r.starts_with('(') {
            if let Some(close) = r.find(')') {
                let name = take_ident(r[close + 1..].trim_start());
                if !name.is_empty() {
                    return Some(("method".to_string(), name));
                }
            }
        } else {
            let name = take_ident(r);
            if !name.is_empty() {
                return Some(("func".to_string(), name));
            }
        }
    }
    if let Some(r) = s.strip_prefix("type ") {
        let r = r.trim_start();
        let name = take_ident(r);
        if !name.is_empty() {
            let rest = r[name.len()..].trim_start();
            let kind = if rest.starts_with("struct") {
                "struct"
            } else if rest.starts_with("interface") {
                "interface"
            } else {
                "type"
            };
            return Some((kind.to_string(), name));
        }
    }
    None
}

fn find_matching_angle(s: &str) -> Option<usize> {
    let mut d = 0i32;
    for (idx, ch) in s.char_indices() {
        if ch == '<' {
            d += 1;
        } else if ch == '>' {
            d -= 1;
            if d == 0 {
                return Some(idx);
            }
        }
    }
    None
}

fn take_ident(s: &str) -> String {
    s.chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
        .collect()
}

fn truncate_sig(s: &str) -> String {
    if s.chars().count() <= 140 {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(137).collect();
        out.push_str("...");
        out
    }
}

fn brace_delta(clean: &str) -> i32 {
    let mut d = 0i32;
    for b in clean.bytes() {
        if b == b'{' {
            d += 1;
        } else if b == b'}' {
            d -= 1;
        }
    }
    d
}

fn strip_comments_and_strings(raw: &str, in_block_comment: &mut bool) -> String {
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
        if b == b'"' || b == b'\'' || b == b'`' {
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

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn treesitter_extracts_multiline_typescript_and_tsx_symbols() {
        let src = r#"
export interface BatchOptions<T> {
  limit: number;
}

export async function runBatch<
  TItem extends Record<string, unknown>,
  TOut,
>(
  items: readonly TItem[],
  opts?: BatchOptions<TItem>,
): Promise<TOut[]> {
  return [];
}

export class TokenManager {
  async verify(token: string): Promise<boolean> {
    return token.length > 0;
  }

  refresh = async (id: string) => {
    return id;
  };
}
"#;
        let res = extract_outline_from_str(src, "typescript", 50);
        let names: Vec<(&str, &str)> = res
            .symbols
            .iter()
            .map(|s| (s.kind.as_str(), s.name.as_str()))
            .collect();
        assert!(names.contains(&("interface", "BatchOptions")));
        assert!(names.contains(&("function", "runBatch")));
        assert!(names.contains(&("class", "TokenManager")));
        assert!(names.contains(&("method", "TokenManager.verify")));
        assert!(names.contains(&("method", "TokenManager.refresh")));

        let run_batch = res.symbols.iter().find(|s| s.name == "runBatch").unwrap();
        assert!(run_batch.signature.contains("Promise<TOut[]>"));
        assert_eq!(run_batch.start_line, 6);
        assert_eq!(run_batch.end_line, 14);
    }

    #[test]
    fn treesitter_extracts_rust_python_and_go_qualified_methods() {
        let rs_src = r#"
pub struct Engine<T> {
    inner: T,
}

impl<T: Send + Sync> Engine<T>
where
    T: Clone,
{
    pub fn execute(&self, input: &str) -> Result<usize, String> {
        Ok(input.len())
    }
}
"#;
        let rs = extract_outline_from_str(rs_src, "rust", 50);
        assert!(rs
            .symbols
            .iter()
            .any(|s| s.kind == "struct" && s.name == "Engine"));
        assert!(rs
            .symbols
            .iter()
            .any(|s| s.kind == "impl" && s.name == "Engine<T>"));
        assert!(rs
            .symbols
            .iter()
            .any(|s| s.kind == "method" && s.name == "Engine::execute"));

        let py_src = r#"
class Worker:
    @staticmethod
    async def process(
        payload: dict,
        timeout: float = 1.0,
    ) -> bool:
        return True
"#;
        let py = extract_outline_from_str(py_src, "python", 50);
        assert!(py
            .symbols
            .iter()
            .any(|s| s.kind == "class" && s.name == "Worker"));
        let py_method = py
            .symbols
            .iter()
            .find(|s| s.name == "Worker.process")
            .expect("expected qualified python method");
        assert_eq!(py_method.kind, "method");
        assert!(py_method.signature.contains("@staticmethod"));
        assert!(py_method.signature.contains("-> bool"));

        let go_src = r#"
package server

type Dispatcher struct {
    port int
}

func (d *Dispatcher) Handle(path string) error {
    return nil
}
"#;
        let go = extract_outline_from_str(go_src, "go", 50);
        assert!(go
            .symbols
            .iter()
            .any(|s| s.kind == "struct" && s.name == "Dispatcher"));
        assert!(go
            .symbols
            .iter()
            .any(|s| s.kind == "method" && s.name == "Dispatcher.Handle"));
    }

    #[test]
    fn vfs_outline_cache_hits_and_invalidates_on_write_through() {
        let dir = std::env::temp_dir().join(format!("execd_outline_cache_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("mod_a.ts");

        let cache = WorkspaceCache::new(4 * 1024 * 1024, true);
        // Same byte length before and after overwrite to prove write-through invalidation
        // evicts the cached AST outline even within identical mtime/size windows.
        fs::write(&file, b"export function alphaOne(): number { return 1; }\n").unwrap();
        let first = extract_outline_from_path_with_cache(&cache, &file, 50).unwrap();
        assert_eq!(first.symbols.len(), 1);
        assert_eq!(first.symbols[0].name, "alphaOne");

        let cached = extract_outline_from_path_with_cache(&cache, &file, 50).unwrap();
        assert_eq!(cached.symbols[0].name, "alphaOne");

        fs::write(&file, b"export function betaTwo_(): number { return 2; }\n").unwrap();
        cache.invalidate_paths(std::slice::from_ref(&file));

        let updated = extract_outline_from_path_with_cache(&cache, &file, 50).unwrap();
        assert_eq!(updated.symbols.len(), 1);
        assert_eq!(updated.symbols[0].name, "betaTwo_");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cfamily_extracts_chromium_style_multiline_namespaces_export_macros_ctors_and_methods() {
        let cpp_src = r#"
#include "third_party/blink/renderer/platform/fonts/font_cache.h"

namespace blink {

BASE_FEATURE(kFontDataService, "FontDataService", base::FEATURE_DISABLED_BY_DEFAULT);

namespace {
bool ShouldBypassSystemFallback(
    const FontDescription& description,
    bool strict_mode) {
  if (strict_mode) {
    return true;
  }
  return false;
}
}  // namespace

class PLATFORM_EXPORT FontCache final {
 public:
  void Invalidate();
  int GetGeneration() const { return generation_; }
};

FontCache::FontCache(
    int initial_gen)
    : generation_(initial_gen),
      ready_(true) {
  DCHECK(ready_);
}

FontCache::~FontCache() {
  Invalidate();
}

scoped_refptr<SimpleFontData> FontCache::GetFontData(
    const FontDescription& font_description,
    const AtomicString& family,
    bool checking_alternate) {
  if (ShouldBypassSystemFallback(font_description, true)) {
    return nullptr;
  }
  return nullptr;
}

}  // namespace blink
"#;
        let res = extract_outline_from_str(cpp_src, "c-family", 50);
        let names: Vec<(&str, &str)> = res
            .symbols
            .iter()
            .map(|s| (s.kind.as_str(), s.name.as_str()))
            .collect();
        assert!(names.contains(&("namespace", "blink")));
        assert!(names.contains(&("namespace", "(anonymous)")));
        assert!(names.contains(&("function", "ShouldBypassSystemFallback")));
        assert!(names.contains(&("class", "FontCache")));
        assert!(names.contains(&("method", "FontCache::Invalidate")));
        assert!(names.contains(&("method", "FontCache::GetGeneration")));
        assert!(names.contains(&("method", "FontCache::FontCache")));
        assert!(names.contains(&("method", "FontCache::~FontCache")));
        assert!(names.contains(&("method", "FontCache::GetFontData")));
        // Macro invocations ending in `;` or calls inside bodies (`BASE_FEATURE`, `DCHECK`, `if`) must NOT leak
        assert!(!res.symbols.iter().any(|s| s.name.contains("BASE_FEATURE")));
        assert!(!res.symbols.iter().any(|s| s.name.contains("DCHECK")));
    }
}
