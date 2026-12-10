use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use execd_os::CancelToken;
use execd_protocol::WorkspaceSymbolHit;
use execd_vfs::{normalize_key_path, TreeFileRecord, WorkspaceCache, MAX_SINGLE_CACHED_FILE_BYTES};
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};

use crate::outline::{detect_language, extract_outline_from_path_with_cache};

const DEFAULT_SYMBOL_SEARCH_LIMIT: usize = 100;
const MAX_SCANNED_OUTLINE_FILES: usize = 8_192;

pub struct SymbolSearchParams {
    pub path: String,
    pub query: Option<String>,
    pub kind: Option<String>,
    pub glob: Option<String>,
    pub max_symbols: Option<usize>,
}

pub struct SymbolSearchOutcome {
    pub scanned_files: usize,
    pub truncated: bool,
    pub symbols: Vec<WorkspaceSymbolHit>,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

pub fn execute_symbol_search(
    cache: &WorkspaceCache,
    params: SymbolSearchParams,
    cancel: &CancelToken,
) -> SymbolSearchOutcome {
    let requested_path = PathBuf::from(&params.path);
    let meta = match fs::metadata(&requested_path) {
        Ok(m) => m,
        Err(e) => {
            let code = match e.kind() {
                ErrorKind::NotFound => "not_found",
                ErrorKind::PermissionDenied => "permission_denied",
                _ => "io_error",
            };
            return SymbolSearchOutcome {
                scanned_files: 0,
                truncated: false,
                symbols: Vec::new(),
                error_code: Some(code.to_string()),
                error: Some(e.to_string()),
            };
        }
    };

    let glob_filter = match compile_optional_glob(params.glob.as_deref()) {
        Ok(f) => f,
        Err(msg) => {
            return SymbolSearchOutcome {
                scanned_files: 0,
                truncated: false,
                symbols: Vec::new(),
                error_code: Some("invalid_pattern".to_string()),
                error: Some(format!("Invalid glob filter: {}", msg)),
            };
        }
    };

    let is_single_file = meta.is_file();
    let clean_root = normalize_key_path(&requested_path);

    let records: Vec<TreeFileRecord> = if is_single_file {
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        vec![TreeFileRecord {
            path: requested_path.clone(),
            mtime_ns,
            size: meta.len(),
        }]
    } else {
        match cache.walk_file_records(&requested_path, true, true) {
            Ok(arc) => {
                let mut vec = arc.to_vec();
                // Scan recently modified source files first so bounded workspace queries surface active code first.
                vec.sort_by(|a, b| {
                    b.mtime_ns
                        .cmp(&a.mtime_ns)
                        .then_with(|| a.path.cmp(&b.path))
                });
                vec
            }
            Err(msg) => {
                return SymbolSearchOutcome {
                    scanned_files: 0,
                    truncated: false,
                    symbols: Vec::new(),
                    error_code: Some("io_error".to_string()),
                    error: Some(msg),
                };
            }
        }
    };

    let query_trimmed = params
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let query_lower = query_trimmed.map(str::to_ascii_lowercase);
    let kind_lower = params
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let max_symbols = params
        .max_symbols
        .unwrap_or(DEFAULT_SYMBOL_SEARCH_LIMIT)
        .clamp(1, 2_000);

    let mut ranked: Vec<(u8, u128, WorkspaceSymbolHit)> = Vec::new();
    let mut scanned_files = 0usize;
    let mut hit_file_cap = false;

    for (idx, rec) in records.iter().enumerate() {
        if (idx & 63) == 0 && cancel.is_cancelled() {
            return SymbolSearchOutcome {
                scanned_files,
                truncated: false,
                symbols: Vec::new(),
                error_code: Some("cancelled".to_string()),
                error: Some("Symbol search cancelled".to_string()),
            };
        }

        if !is_single_file {
            if rec.size == 0 || rec.size > MAX_SINGLE_CACHED_FILE_BYTES {
                continue;
            }
            if !is_symbol_indexable_file(&rec.path) {
                continue;
            }
            if let Some((ref inc, ref exc)) = glob_filter {
                let rel = rec
                    .path
                    .strip_prefix(&clean_root)
                    .or_else(|_| rec.path.strip_prefix(&requested_path))
                    .unwrap_or(&rec.path)
                    .to_string_lossy()
                    .replace('\\', "/");
                if let Some(e) = exc {
                    if e.is_match(&rel) {
                        continue;
                    }
                }
                if let Some(i) = inc {
                    if !i.is_match(&rel) {
                        continue;
                    }
                }
            }
            if scanned_files >= MAX_SCANNED_OUTLINE_FILES {
                hit_file_cap = true;
                break;
            }
        }

        let Ok(extracted) = extract_outline_from_path_with_cache(cache, &rec.path, 2_000) else {
            continue;
        };
        scanned_files += 1;

        let display_path = if is_single_file {
            requested_path.to_string_lossy().into_owned()
        } else if let Ok(rel) = rec.path.strip_prefix(&clean_root) {
            requested_path.join(rel).to_string_lossy().into_owned()
        } else {
            rec.path.to_string_lossy().into_owned()
        };

        for sym in extracted.symbols {
            if let Some(ref wanted_kind) = kind_lower {
                if !symbol_kind_matches(&sym.kind, wanted_kind) {
                    continue;
                }
            }
            let score = match (query_trimmed, query_lower.as_deref()) {
                (Some(q_exact), Some(q_low)) => match score_symbol_match(&sym.name, q_exact, q_low)
                {
                    Some(s) => s,
                    None => continue,
                },
                _ => 0,
            };
            ranked.push((
                score,
                rec.mtime_ns,
                WorkspaceSymbolHit {
                    file_path: display_path.clone(),
                    kind: sym.kind,
                    name: sym.name,
                    signature: sym.signature,
                    start_line: sym.start_line,
                    end_line: sym.end_line,
                },
            ));
        }
    }

    if query_trimmed.is_some() {
        ranked.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| a.2.file_path.cmp(&b.2.file_path))
                .then_with(|| a.2.start_line.cmp(&b.2.start_line))
        });
    }

    let truncated = hit_file_cap || ranked.len() > max_symbols;
    let symbols = ranked
        .into_iter()
        .take(max_symbols)
        .map(|(_, _, hit)| hit)
        .collect();

    SymbolSearchOutcome {
        scanned_files,
        truncated,
        symbols,
        error_code: None,
        error: None,
    }
}

fn is_symbol_indexable_file(path: &Path) -> bool {
    let lang = detect_language(path);
    // Exclude generic `.txt` and `.json` files during directory-wide code symbol search to avoid
    // indexing thousands of package.json / fixture JSON properties unless explicitly queried as single file.
    !matches!(lang, "text" | "json")
}

fn symbol_kind_matches(actual: &str, wanted_lower: &str) -> bool {
    let actual_low = actual.to_ascii_lowercase();
    if actual_low == wanted_lower {
        return true;
    }
    match wanted_lower {
        "fn" | "func" | "function" => {
            matches!(
                actual_low.as_str(),
                "function" | "async_function" | "const_fn"
            )
        }
        "heading" | "header" => actual_low.starts_with('h') && actual_low.len() == 2,
        _ => actual_low.contains(wanted_lower),
    }
}

/// Scores symbol name relevance against query (`0` = best):
/// 0: exact match on full name or unqualified member (`Class.method` -> `method`)
/// 1: case-insensitive exact match
/// 2: prefix match on full name or unqualified member
/// 3: camelCase / snake_case boundary match
/// 4: general case-insensitive substring match
fn score_symbol_match(sym_name: &str, query_exact: &str, query_lower: &str) -> Option<u8> {
    let unqualified = sym_name
        .rsplit_once("::")
        .map(|(_, r)| r)
        .or_else(|| sym_name.rsplit_once('.').map(|(_, r)| r))
        .unwrap_or(sym_name);

    if sym_name == query_exact || unqualified == query_exact {
        return Some(0);
    }
    let sym_low = sym_name.to_ascii_lowercase();
    let unq_low = unqualified.to_ascii_lowercase();
    if sym_low == query_lower || unq_low == query_lower {
        return Some(1);
    }
    if unq_low.starts_with(query_lower) || sym_low.starts_with(query_lower) {
        return Some(2);
    }
    if unq_low.contains(&format!("_{}", query_lower)) || sym_name.contains(query_exact) {
        return Some(3);
    }
    if sym_low.contains(query_lower) {
        return Some(4);
    }
    None
}

type OptionalCompiledGlobs = Option<(Option<GlobSet>, Option<GlobSet>)>;

fn compile_optional_glob(raw: Option<&str>) -> Result<OptionalCompiledGlobs, String> {
    let Some(glob_str) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let mut inc = GlobSetBuilder::new();
    let mut exc = GlobSetBuilder::new();
    let mut has_inc = false;
    let mut has_exc = false;

    for token in glob_str.split(|c: char| c == ',' || c.is_ascii_whitespace()) {
        let t = token.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(neg) = t.strip_prefix('!') {
            let norm = normalize_pat(neg);
            exc.add(
                GlobBuilder::new(&norm)
                    .literal_separator(true)
                    .build()
                    .map_err(|e| e.to_string())?,
            );
            has_exc = true;
        } else {
            let norm = normalize_pat(t);
            inc.add(
                GlobBuilder::new(&norm)
                    .literal_separator(true)
                    .build()
                    .map_err(|e| e.to_string())?,
            );
            has_inc = true;
        }
    }

    Ok(Some((
        if has_inc {
            Some(inc.build().map_err(|e| e.to_string())?)
        } else {
            None
        },
        if has_exc {
            Some(exc.build().map_err(|e| e.to_string())?)
        } else {
            None
        },
    )))
}

fn normalize_pat(raw: &str) -> String {
    let s = raw.trim().replace('\\', "/");
    let s = s.trim_start_matches("./");
    if let Some(anchored) = s.strip_prefix('/') {
        anchored.to_string()
    } else if s.contains('/') {
        s.to_string()
    } else {
        format!("**/{}", s)
    }
}
