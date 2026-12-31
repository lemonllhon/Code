use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use execd_os::CancelToken;
use execd_protocol::{VfsGrepEntry, VfsGrepOutputMode, VfsGrepSubmatch};
use execd_vfs::{
    decode_bytes_cow, is_probably_binary, normalize_key_path, TreeFileRecord, WorkspaceCache,
};
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use regex::{Regex, RegexBuilder};

const DEFAULT_MAX_FILE_SIZE_BYTES: u64 = 8 * 1024 * 1024;
const DEFAULT_MAX_CANDIDATES: usize = 20_000;
const REGEX_SIZE_LIMIT_BYTES: usize = 2 * 1024 * 1024;
const REGEX_DFA_SIZE_LIMIT_BYTES: usize = 8 * 1024 * 1024;

pub struct VfsGlobOutcome {
    pub files: Vec<String>,
    pub total_candidates: usize,
    pub candidate_limited: bool,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

pub struct VfsGrepParams {
    pub path: String,
    pub pattern: String,
    pub globs: Vec<String>,
    pub type_globs: Vec<String>,
    pub output_mode: VfsGrepOutputMode,
    pub ignore_case: bool,
    pub multiline: bool,
    pub only_matching: bool,
    pub before_context: usize,
    pub after_context: usize,
    pub max_file_size_bytes: Option<u64>,
    pub max_candidates: Option<usize>,
}

pub struct VfsGrepOutcome {
    pub files: Vec<String>,
    pub entries: Vec<VfsGrepEntry>,
    pub num_matches: usize,
    pub partial_io: bool,
    pub candidate_limited: bool,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

struct CompiledGlobFilter {
    include: Option<GlobSet>,
    exclude: Option<GlobSet>,
}

impl CompiledGlobFilter {
    fn compile(patterns: &[String]) -> Result<Self, String> {
        let mut inc_builder = GlobSetBuilder::new();
        let mut exc_builder = GlobSetBuilder::new();
        let mut has_inc = false;
        let mut has_exc = false;

        for raw in patterns {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(neg) = trimmed.strip_prefix('!') {
                let norm = normalize_vfs_glob_pattern(neg);
                if norm.is_empty() {
                    continue;
                }
                let glob = GlobBuilder::new(&norm)
                    .literal_separator(true)
                    .build()
                    .map_err(|e| e.to_string())?;
                exc_builder.add(glob);
                has_exc = true;
            } else {
                let norm = normalize_vfs_glob_pattern(trimmed);
                if norm.is_empty() {
                    continue;
                }
                let glob = GlobBuilder::new(&norm)
                    .literal_separator(true)
                    .build()
                    .map_err(|e| e.to_string())?;
                inc_builder.add(glob);
                has_inc = true;
            }
        }

        let include = if has_inc {
            Some(inc_builder.build().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let exclude = if has_exc {
            Some(exc_builder.build().map_err(|e| e.to_string())?)
        } else {
            None
        };

        Ok(Self { include, exclude })
    }

    fn is_match(&self, rel_posix: &str) -> bool {
        if let Some(ref exc) = self.exclude {
            if exc.is_match(rel_posix) {
                return false;
            }
        }
        if let Some(ref inc) = self.include {
            if !inc.is_match(rel_posix) {
                return false;
            }
        }
        true
    }
}

fn normalize_vfs_glob_pattern(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    while let Some(stripped) = s.strip_prefix("./") {
        s = stripped.to_string();
    }
    if s.is_empty() {
        return s;
    }
    if let Some(anchored) = s.strip_prefix('/') {
        return anchored.to_string();
    }
    if s.contains('/') {
        s
    } else {
        format!("**/{}", s)
    }
}

fn classify_io_error(err: &std::io::Error) -> &'static str {
    match err.kind() {
        ErrorKind::NotFound => "not_found",
        ErrorKind::PermissionDenied => "permission_denied",
        _ => {
            // NotADirectory / InvalidName (POSIX ENOTDIR = 20, Windows ERROR_PATH_NOT_FOUND = 3, ERROR_INVALID_NAME = 123, ERROR_DIRECTORY = 267)
            #[cfg(unix)]
            if err.raw_os_error() == Some(libc_enotdir()) {
                return "not_found";
            }
            #[cfg(windows)]
            if matches!(err.raw_os_error(), Some(3 | 123 | 267)) {
                return "not_found";
            }
            if err.to_string().contains("Not a directory")
                || err.to_string().contains("not a directory")
            {
                return "not_found";
            }
            "io_error"
        }
    }
}

#[cfg(unix)]
const fn libc_enotdir() -> i32 {
    20
}

fn reconstruct_caller_path(requested_root: &Path, clean_root: &Path, actual: &Path) -> PathBuf {
    if let Ok(rel) = actual.strip_prefix(clean_root) {
        requested_root.join(rel)
    } else if let Ok(rel) = actual.strip_prefix(requested_root) {
        requested_root.join(rel)
    } else {
        actual.to_path_buf()
    }
}

fn relative_posix(clean_root: &Path, requested_root: &Path, actual: &Path) -> String {
    actual
        .strip_prefix(clean_root)
        .or_else(|_| actual.strip_prefix(requested_root))
        .unwrap_or(actual)
        .to_string_lossy()
        .replace('\\', "/")
}

/// When `requested_root` does not have a warm cached tree yet and EVERY positive glob pattern
/// specifies an explicit path starting with static directory segments (e.g. `docs/**`,
/// `packages/ui/src/**/*.tsx`, or `{chrome/app/*.cc, chrome/browser/*.cc}`), returns the longest
/// shared static relative subpath (`docs`, `packages/ui/src`, `chrome`) so cold searches only
/// walk that subtree instead of the entire repository.
fn extract_common_static_subdir_prefix(patterns: &[String]) -> Option<PathBuf> {
    let mut positive_prefixes: Vec<Vec<String>> = Vec::new();
    for raw in patterns {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('!') {
            continue;
        }
        let mut norm = trimmed.replace('\\', "/");
        while let Some(s) = norm.strip_prefix("./") {
            norm = s.to_string();
        }
        if let Some(s) = norm.strip_prefix('/') {
            norm = s.to_string();
        }
        // Unanchored basename pattern without '/' matches at any depth (`**/foo`), so cannot narrow root!
        if !norm.contains('/') {
            return None;
        }
        let parts: Vec<&str> = norm.split('/').collect();
        // Drop the final filename/glob segment; collect leading pure-literal directory segments.
        let mut dir_segs: Vec<String> = Vec::new();
        for seg in &parts[..parts.len().saturating_sub(1)] {
            if seg.is_empty()
                || *seg == "."
                || *seg == ".."
                || seg.contains(['*', '?', '[', ']', '{', '}'])
            {
                break;
            }
            dir_segs.push((*seg).to_string());
        }
        if dir_segs.is_empty() {
            return None;
        }
        positive_prefixes.push(dir_segs);
    }

    let first = positive_prefixes.first()?;
    let mut common_len = first.len();
    for other in &positive_prefixes[1..] {
        let shared = first
            .iter()
            .zip(other.iter())
            .take_while(|(a, b)| a == b)
            .count();
        common_len = common_len.min(shared);
        if common_len == 0 {
            return None;
        }
    }

    let mut sub = PathBuf::new();
    for seg in &first[..common_len] {
        sub.push(seg);
    }
    Some(sub)
}

fn resolve_walk_root_for_globs(
    cache: &WorkspaceCache,
    requested_root: &Path,
    globs: &[String],
) -> Option<PathBuf> {
    if cache.has_fresh_cached_tree(requested_root, true, true) {
        return Some(requested_root.to_path_buf());
    }
    if let Some(sub_prefix) = extract_common_static_subdir_prefix(globs) {
        let candidate = requested_root.join(sub_prefix);
        if matches!(candidate.try_exists(), Ok(false)) {
            return None;
        }
        if candidate.is_dir() {
            return Some(candidate);
        }
        // If narrowed prefix resolved to a file (unlikely since last segment was excluded), walk parent
        return Some(requested_root.to_path_buf());
    }
    Some(requested_root.to_path_buf())
}

pub fn execute_vfs_glob(
    cache: &WorkspaceCache,
    raw_path: &str,
    patterns: &[String],
    max_candidates: Option<usize>,
    cancel: &CancelToken,
) -> VfsGlobOutcome {
    let requested_root = PathBuf::from(raw_path);
    if patterns.is_empty() || patterns.iter().all(|p| p.trim().is_empty()) {
        return VfsGlobOutcome {
            files: Vec::new(),
            total_candidates: 0,
            candidate_limited: false,
            error_code: Some("invalid_pattern".to_string()),
            error: Some("Glob pattern must not be empty".to_string()),
        };
    }

    let meta = match fs::metadata(&requested_root) {
        Ok(m) => m,
        Err(e) => {
            return VfsGlobOutcome {
                files: Vec::new(),
                total_candidates: 0,
                candidate_limited: false,
                error_code: Some(classify_io_error(&e).to_string()),
                error: Some(e.to_string()),
            };
        }
    };
    if !meta.is_dir() {
        return VfsGlobOutcome {
            files: Vec::new(),
            total_candidates: 0,
            candidate_limited: false,
            error_code: Some("not_file".to_string()),
            error: Some(format!("Glob requires a directory: {}", raw_path)),
        };
    }

    let filter = match CompiledGlobFilter::compile(patterns) {
        Ok(f) => f,
        Err(msg) => {
            return VfsGlobOutcome {
                files: Vec::new(),
                total_candidates: 0,
                candidate_limited: false,
                error_code: Some("invalid_pattern".to_string()),
                error: Some(format!("Invalid glob pattern: {}", msg)),
            };
        }
    };

    let clean_root = normalize_key_path(&requested_root);
    let Some(walk_root) = resolve_walk_root_for_globs(cache, &requested_root, patterns) else {
        return VfsGlobOutcome {
            files: Vec::new(),
            total_candidates: 0,
            candidate_limited: false,
            error_code: None,
            error: None,
        };
    };
    let records = match cache.walk_file_records(&walk_root, true, true) {
        Ok(r) => r,
        Err(msg) => {
            return VfsGlobOutcome {
                files: Vec::new(),
                total_candidates: 0,
                candidate_limited: false,
                error_code: Some("io_error".to_string()),
                error: Some(msg),
            };
        }
    };

    let cap = max_candidates.unwrap_or(DEFAULT_MAX_CANDIDATES).max(1);
    let mut matched: Vec<(u128, String)> = Vec::new();
    let mut candidate_limited = false;

    for (idx, rec) in records.iter().enumerate() {
        if (idx & 255) == 0 && cancel.is_cancelled() {
            return VfsGlobOutcome {
                files: Vec::new(),
                total_candidates: 0,
                candidate_limited: false,
                error_code: Some("cancelled".to_string()),
                error: Some("Glob search cancelled".to_string()),
            };
        }
        let rel = relative_posix(&clean_root, &requested_root, &rec.path);
        if filter.is_match(&rel) {
            if matched.len() >= cap {
                candidate_limited = true;
                break;
            }
            let display_path = reconstruct_caller_path(&requested_root, &clean_root, &rec.path);
            matched.push((rec.mtime_ns, display_path.to_string_lossy().into_owned()));
        }
    }

    matched.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let total_candidates = matched.len();
    let files = matched.into_iter().map(|(_, p)| p).collect();

    VfsGlobOutcome {
        files,
        total_candidates,
        candidate_limited,
        error_code: None,
        error: None,
    }
}

pub fn execute_vfs_grep(
    cache: &WorkspaceCache,
    params: VfsGrepParams,
    cancel: &CancelToken,
) -> VfsGrepOutcome {
    let requested_path = PathBuf::from(&params.path);
    let trimmed_pattern = params.pattern.trim();
    if trimmed_pattern.is_empty() {
        return grep_err("invalid_pattern", "Grep pattern must not be empty");
    }

    let meta = match fs::metadata(&requested_path) {
        Ok(m) => m,
        Err(e) => return grep_err(classify_io_error(&e), &e.to_string()),
    };
    if !meta.is_file() && !meta.is_dir() {
        return grep_err(
            "not_file",
            &format!(
                "Grep search path must be a file or directory: {}",
                params.path
            ),
        );
    }

    let max_file_size = params
        .max_file_size_bytes
        .unwrap_or(DEFAULT_MAX_FILE_SIZE_BYTES);
    if meta.is_file() && meta.len() > max_file_size {
        return grep_err(
            "io_error",
            "Grep file exceeds the 8 MiB search limit. Use bounded Read ranges for this file.",
        );
    }

    let regex = match RegexBuilder::new(trimmed_pattern)
        .case_insensitive(params.ignore_case)
        .multi_line(params.multiline)
        .dot_matches_new_line(params.multiline)
        .size_limit(REGEX_SIZE_LIMIT_BYTES)
        .dfa_size_limit(REGEX_DFA_SIZE_LIMIT_BYTES)
        .build()
    {
        Ok(re) => re,
        Err(e) => {
            return grep_err(
                "invalid_pattern",
                &format!(
                    "Invalid grep regular expression: {} ({})",
                    trimmed_pattern, e
                ),
            );
        }
    };

    let glob_filter = match CompiledGlobFilter::compile(&params.globs) {
        Ok(f) => f,
        Err(msg) => return grep_err("invalid_pattern", &format!("Invalid glob filter: {}", msg)),
    };
    let type_filter = match CompiledGlobFilter::compile(&params.type_globs) {
        Ok(f) => f,
        Err(msg) => {
            return grep_err(
                "invalid_pattern",
                &format!("Invalid file type filter: {}", msg),
            )
        }
    };

    let is_single_file = meta.is_file();
    let filter_root = if is_single_file {
        requested_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| requested_path.clone())
    } else {
        requested_path.clone()
    };
    let clean_filter_root = normalize_key_path(&filter_root);

    let mut partial_io = false;
    let records: Vec<TreeFileRecord> = if is_single_file {
        // Explicit file targets bypass `.ignore` / `.gitignore` rules just like `rg <pat> <file>`.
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
        let Some(walk_root) = resolve_walk_root_for_globs(cache, &requested_path, &params.globs)
        else {
            return VfsGrepOutcome {
                files: Vec::new(),
                entries: Vec::new(),
                num_matches: 0,
                partial_io: false,
                candidate_limited: false,
                error_code: None,
                error: None,
            };
        };
        match cache.grep_file_records(&walk_root) {
            Ok((records, incomplete)) => {
                partial_io = incomplete;
                records.to_vec()
            }
            Err(msg) => return grep_err("io_error", &msg),
        }
    };

    let max_candidates = params
        .max_candidates
        .unwrap_or(DEFAULT_MAX_CANDIDATES)
        .max(1);

    let allow_whole_file_precheck = !params.multiline
        && !trimmed_pattern.contains(r"\A")
        && !trimmed_pattern.contains(r"\z")
        && !trimmed_pattern.contains(r"\Z")
        && !trimmed_pattern.contains("-m");
    let precheck_lf = if allow_whole_file_precheck {
        RegexBuilder::new(trimmed_pattern)
            .case_insensitive(params.ignore_case)
            .multi_line(true)
            .dot_matches_new_line(false)
            .size_limit(REGEX_SIZE_LIMIT_BYTES)
            .dfa_size_limit(REGEX_DFA_SIZE_LIMIT_BYTES)
            .build()
            .ok()
    } else {
        None
    };
    let precheck_crlf = if allow_whole_file_precheck {
        RegexBuilder::new(trimmed_pattern)
            .case_insensitive(params.ignore_case)
            .multi_line(true)
            .crlf(true)
            .dot_matches_new_line(false)
            .size_limit(REGEX_SIZE_LIMIT_BYTES)
            .dfa_size_limit(REGEX_DFA_SIZE_LIMIT_BYTES)
            .build()
            .ok()
    } else {
        None
    };
    let precheck = LinePrecheck {
        lf: precheck_lf.as_ref(),
        crlf: precheck_crlf.as_ref(),
    };

    let mut matched_files_with_mtime: Vec<(u128, String)> = Vec::new();
    let mut entries: Vec<VfsGrepEntry> = Vec::new();
    let mut num_matches = 0usize;
    let mut candidate_limited = false;

    if is_single_file {
        let rec = &records[0];
        let bytes = match cache.read_file_bytes_io(&rec.path) {
            Ok(bytes) => bytes,
            Err(error) => {
                return grep_err(classify_io_error(&error), &error.to_string());
            }
        };
        if !is_probably_binary(&bytes) {
            if let Ok(text) = decode_bytes_cow(&bytes, None) {
                let display_path = requested_path.to_string_lossy().into_owned();
                let file_hit = if params.multiline {
                    scan_file_multiline(
                        text.as_ref(),
                        &regex,
                        &display_path,
                        &params,
                        max_candidates,
                        &mut entries,
                        &mut candidate_limited,
                    )
                } else {
                    scan_file_lines(
                        text.as_ref(),
                        &regex,
                        precheck,
                        &display_path,
                        &params,
                        max_candidates,
                        &mut entries,
                        &mut candidate_limited,
                    )
                };
                if file_hit > 0 {
                    num_matches += file_hit;
                    matched_files_with_mtime.push((rec.mtime_ns, display_path.clone()));
                    if params.output_mode == VfsGrepOutputMode::Count {
                        entries.push(VfsGrepEntry {
                            path: display_path,
                            line_number: None,
                            text: None,
                            matched: None,
                            count: Some(file_hit),
                            line_truncated: None,
                            submatches: Vec::new(),
                        });
                    }
                }
            }
        }
    } else {
        // 先在内存过滤 size/type/glob 候选下标，再在多文件场景下用受限线程池并行读缓存与正则匹配。
        let filtered_indices: Vec<usize> = records
            .iter()
            .enumerate()
            .filter_map(|(idx, rec)| {
                if rec.size > max_file_size {
                    return None;
                }
                let rel = relative_posix(&clean_filter_root, &filter_root, &rec.path);
                if !type_filter.is_match(&rel) || !glob_filter.is_match(&rel) {
                    return None;
                }
                Some(idx)
            })
            .collect();

        if filtered_indices.len() < 32 {
            for (pos, &rec_idx) in filtered_indices.iter().enumerate() {
                if (pos & 63) == 0 && cancel.is_cancelled() {
                    return grep_err("cancelled", "Grep search cancelled");
                }
                let rec = &records[rec_idx];
                let bytes = match cache.read_file_bytes_io(&rec.path) {
                    Ok(bytes) => bytes,
                    Err(_) => {
                        partial_io = true;
                        continue;
                    }
                };
                if is_probably_binary(&bytes) {
                    continue;
                }
                let Ok(text) = decode_bytes_cow(&bytes, None) else {
                    continue;
                };
                let display_path =
                    reconstruct_caller_path(&requested_path, &clean_filter_root, &rec.path)
                        .to_string_lossy()
                        .into_owned();
                let file_hit = if params.multiline {
                    scan_file_multiline(
                        text.as_ref(),
                        &regex,
                        &display_path,
                        &params,
                        max_candidates,
                        &mut entries,
                        &mut candidate_limited,
                    )
                } else {
                    scan_file_lines(
                        text.as_ref(),
                        &regex,
                        precheck,
                        &display_path,
                        &params,
                        max_candidates,
                        &mut entries,
                        &mut candidate_limited,
                    )
                };
                if file_hit > 0 {
                    num_matches += file_hit;
                    if matched_files_with_mtime.len() < max_candidates {
                        matched_files_with_mtime.push((rec.mtime_ns, display_path.clone()));
                    } else {
                        candidate_limited = true;
                    }
                    if params.output_mode == VfsGrepOutputMode::Count {
                        if entries.len() < max_candidates {
                            entries.push(VfsGrepEntry {
                                path: display_path,
                                line_number: None,
                                text: None,
                                matched: None,
                                count: Some(file_hit),
                                line_truncated: None,
                                submatches: Vec::new(),
                            });
                        } else {
                            candidate_limited = true;
                        }
                    }
                }
                if candidate_limited {
                    break;
                }
            }
        } else {
            struct ParallelFileHit {
                rec_idx: usize,
                mtime_ns: u128,
                display_path: String,
                file_hit: usize,
                file_entries: Vec<VfsGrepEntry>,
                file_limited: bool,
            }

            let worker_count = std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 8))
                .unwrap_or(4)
                .min((filtered_indices.len() / 16).max(1));
            let cursor = AtomicUsize::new(0);
            let cancelled_flag = AtomicBool::new(false);
            let partial_io_flag = AtomicBool::new(false);

            let mut worker_hits: Vec<Vec<ParallelFileHit>> = std::thread::scope(|s| {
                let mut handles = Vec::with_capacity(worker_count);
                for _ in 0..worker_count {
                    handles.push(s.spawn(|| {
                        let mut local_hits = Vec::new();
                        let total = filtered_indices.len();
                        loop {
                            if cancel.is_cancelled() {
                                cancelled_flag.store(true, Ordering::Relaxed);
                                break;
                            }
                            let start = cursor.fetch_add(16, Ordering::Relaxed);
                            if start >= total {
                                break;
                            }
                            let end = (start + 16).min(total);
                            for &rec_idx in &filtered_indices[start..end] {
                                if cancel.is_cancelled() {
                                    cancelled_flag.store(true, Ordering::Relaxed);
                                    return local_hits;
                                }
                                let rec = &records[rec_idx];
                                let bytes = match cache.read_file_bytes_io(&rec.path) {
                                    Ok(bytes) => bytes,
                                    Err(_) => {
                                        partial_io_flag.store(true, Ordering::Relaxed);
                                        continue;
                                    }
                                };
                                if is_probably_binary(&bytes) {
                                    continue;
                                }
                                let Ok(text) = decode_bytes_cow(&bytes, None) else {
                                    continue;
                                };
                                let display_path = reconstruct_caller_path(
                                    &requested_path,
                                    &clean_filter_root,
                                    &rec.path,
                                )
                                .to_string_lossy()
                                .into_owned();
                                let mut file_entries = Vec::new();
                                let mut file_limited = false;
                                let file_hit = if params.multiline {
                                    scan_file_multiline(
                                        text.as_ref(),
                                        &regex,
                                        &display_path,
                                        &params,
                                        max_candidates,
                                        &mut file_entries,
                                        &mut file_limited,
                                    )
                                } else {
                                    scan_file_lines(
                                        text.as_ref(),
                                        &regex,
                                        precheck,
                                        &display_path,
                                        &params,
                                        max_candidates,
                                        &mut file_entries,
                                        &mut file_limited,
                                    )
                                };
                                if file_hit > 0 {
                                    local_hits.push(ParallelFileHit {
                                        rec_idx,
                                        mtime_ns: rec.mtime_ns,
                                        display_path,
                                        file_hit,
                                        file_entries,
                                        file_limited,
                                    });
                                }
                            }
                        }
                        local_hits
                    }));
                }
                handles
                    .into_iter()
                    .map(|h| h.join().unwrap_or_default())
                    .collect()
            });

            if cancelled_flag.load(Ordering::Relaxed) || cancel.is_cancelled() {
                return grep_err("cancelled", "Grep search cancelled");
            }
            if partial_io_flag.load(Ordering::Relaxed) {
                partial_io = true;
            }

            let mut all_hits: Vec<ParallelFileHit> = Vec::new();
            for chunk in worker_hits.drain(..) {
                all_hits.extend(chunk);
            }
            // 按原始遍历顺序确定性归并，确保 max_candidates 截断边界与串行语义完全一致。
            all_hits.sort_by_key(|h| h.rec_idx);

            for hit in all_hits {
                if candidate_limited {
                    break;
                }
                num_matches += hit.file_hit;
                if matched_files_with_mtime.len() < max_candidates {
                    matched_files_with_mtime.push((hit.mtime_ns, hit.display_path.clone()));
                } else {
                    candidate_limited = true;
                }
                match params.output_mode {
                    VfsGrepOutputMode::Content => {
                        let remaining = max_candidates.saturating_sub(entries.len());
                        if hit.file_entries.len() > remaining {
                            entries.extend(hit.file_entries.into_iter().take(remaining));
                            candidate_limited = true;
                        } else {
                            entries.extend(hit.file_entries);
                            if hit.file_limited {
                                candidate_limited = true;
                            }
                        }
                    }
                    VfsGrepOutputMode::Count => {
                        if entries.len() < max_candidates {
                            entries.push(VfsGrepEntry {
                                path: hit.display_path,
                                line_number: None,
                                text: None,
                                matched: None,
                                count: Some(hit.file_hit),
                                line_truncated: None,
                                submatches: Vec::new(),
                            });
                        } else {
                            candidate_limited = true;
                        }
                    }
                    VfsGrepOutputMode::FilesWithMatches => {}
                }
            }
        }
    }

    if partial_io && num_matches == 0 {
        // 区分根目录自身不可读与遍历子项失败，保留操作系统的错误分类。
        if let Err(error) = fs::read_dir(&requested_path) {
            return grep_err(classify_io_error(&error), &error.to_string());
        }
        return grep_err("io_error", "Search could not read all selected paths");
    }
    matched_files_with_mtime.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let files: Vec<String> = matched_files_with_mtime
        .into_iter()
        .map(|(_, p)| p)
        .collect();

    VfsGrepOutcome {
        files,
        entries: if params.output_mode == VfsGrepOutputMode::FilesWithMatches {
            Vec::new()
        } else {
            entries
        },
        num_matches,
        partial_io,
        candidate_limited,
        error_code: None,
        error: None,
    }
}

fn grep_err(code: &str, msg: &str) -> VfsGrepOutcome {
    VfsGrepOutcome {
        files: Vec::new(),
        entries: Vec::new(),
        num_matches: 0,
        partial_io: false,
        candidate_limited: false,
        error_code: Some(code.to_string()),
        error: Some(msg.to_string()),
    }
}

fn split_clean_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    for line in &mut lines {
        if let Some(stripped) = line.strip_suffix('\r') {
            *line = stripped;
        }
    }
    lines
}

#[derive(Clone, Copy)]
struct LinePrecheck<'a> {
    lf: Option<&'a Regex>,
    crlf: Option<&'a Regex>,
}

impl LinePrecheck<'_> {
    #[inline]
    fn may_match(self, text: &str) -> bool {
        let bytes = text.as_bytes();
        if memchr::memchr(b'\r', bytes).is_none() {
            return self.lf.is_none_or(|re| re.is_match(text));
        }
        if !has_lone_cr(bytes) {
            return self.crlf.is_none_or(|re| re.is_match(text));
        }
        true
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

#[allow(clippy::too_many_arguments)]
fn scan_file_lines(
    text: &str,
    regex: &Regex,
    precheck: LinePrecheck<'_>,
    display_path: &str,
    params: &VfsGrepParams,
    max_candidates: usize,
    entries: &mut Vec<VfsGrepEntry>,
    candidate_limited: &mut bool,
) -> usize {
    if text.is_empty() || !precheck.may_match(text) {
        return 0;
    }
    let lines = split_clean_lines(text);
    if lines.is_empty() {
        return 0;
    }

    if params.output_mode != VfsGrepOutputMode::Content {
        let mut hit_lines = 0usize;
        for line in &lines {
            if regex.is_match(line) {
                hit_lines += 1;
            }
        }
        return hit_lines;
    }

    let want_ctx = params.before_context > 0 || params.after_context > 0;
    let mut matched_flags = vec![false; lines.len()];
    let mut hit_lines = 0usize;
    for (idx, line) in lines.iter().enumerate() {
        if regex.is_match(line) {
            matched_flags[idx] = true;
            hit_lines += 1;
        }
    }
    if hit_lines == 0 {
        return 0;
    }

    let mut include_flags = matched_flags.clone();
    if want_ctx {
        for (idx, &is_hit) in matched_flags.iter().enumerate() {
            if !is_hit {
                continue;
            }
            let start = idx.saturating_sub(params.before_context);
            let end = (idx + params.after_context).min(lines.len() - 1);
            for slot in &mut include_flags[start..=end] {
                *slot = true;
            }
        }
    }

    for (idx, &included) in include_flags.iter().enumerate() {
        if !included {
            continue;
        }
        if entries.len() >= max_candidates {
            *candidate_limited = true;
            break;
        }
        let line = lines[idx];
        let line_no = idx + 1;
        if matched_flags[idx] {
            let mut submatches = Vec::new();
            if params.only_matching {
                for m in regex.find_iter(line) {
                    submatches.push(VfsGrepSubmatch {
                        text: m.as_str().to_string(),
                        start: m.start(),
                        end: m.end(),
                    });
                }
                entries.push(VfsGrepEntry {
                    path: display_path.to_string(),
                    line_number: Some(line_no),
                    text: None,
                    matched: Some(true),
                    count: None,
                    line_truncated: None,
                    submatches,
                });
            } else {
                let first_match = regex.find(line).map(|m| (m.start(), m.end()));
                let bounded = bound_single_grep_line(line, first_match.map(|(s, _)| s));
                if let Some((m_start, m_end)) = first_match {
                    let (start, end) = bounded.rebase_span(m_start, m_end);
                    submatches.push(VfsGrepSubmatch {
                        text: String::new(),
                        start,
                        end,
                    });
                }
                entries.push(VfsGrepEntry {
                    path: display_path.to_string(),
                    line_number: Some(line_no),
                    text: Some(bounded.text),
                    matched: Some(true),
                    count: None,
                    line_truncated: if bounded.truncated { Some(true) } else { None },
                    submatches,
                });
            }
        } else {
            let bounded = bound_single_grep_line(line, None);
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(line_no),
                text: Some(bounded.text),
                matched: Some(false),
                count: None,
                line_truncated: if bounded.truncated { Some(true) } else { None },
                submatches: Vec::new(),
            });
        }
    }

    hit_lines
}

fn scan_file_multiline(
    raw_text: &str,
    regex: &Regex,
    display_path: &str,
    params: &VfsGrepParams,
    max_candidates: usize,
    entries: &mut Vec<VfsGrepEntry>,
    candidate_limited: &mut bool,
) -> usize {
    let cow = if raw_text.contains("\r\n") {
        std::borrow::Cow::Owned(raw_text.replace("\r\n", "\n"))
    } else {
        std::borrow::Cow::Borrowed(raw_text)
    };
    let text = cow.as_ref();
    if text.is_empty() {
        return 0;
    }

    let matches: Vec<(usize, usize)> = regex
        .find_iter(text)
        .map(|m| (m.start(), m.end()))
        .collect();
    if matches.is_empty() {
        return 0;
    }

    let lines = split_clean_lines(text);
    if lines.is_empty() {
        return 0;
    }

    // Build 0-based byte start offset of each line in `text`
    let mut line_starts = Vec::with_capacity(lines.len());
    let mut offset = 0usize;
    for line in &lines {
        line_starts.push(offset);
        offset += line.len() + 1;
    }

    let byte_to_line = |byte_pos: usize| -> usize {
        line_starts
            .partition_point(|&start| start <= byte_pos)
            .saturating_sub(1)
            .min(lines.len() - 1)
    };

    // Group matches that share overlapping line spans (matching ripgrep multiline record grouping)
    struct LineSpanGroup {
        start_line: usize,
        end_line: usize,
        matches: Vec<(usize, usize)>,
    }
    let mut groups: Vec<LineSpanGroup> = Vec::new();
    for (m_start, m_end) in matches {
        let s_line = byte_to_line(m_start);
        let effective_end = if m_end > m_start && text.as_bytes().get(m_end - 1) == Some(&b'\n') {
            m_end - 1
        } else {
            m_end.max(m_start)
        };
        let e_line = byte_to_line(effective_end);
        if let Some(last) = groups.last_mut() {
            if s_line <= last.end_line {
                last.end_line = last.end_line.max(e_line);
                last.matches.push((m_start, m_end));
                continue;
            }
        }
        groups.push(LineSpanGroup {
            start_line: s_line,
            end_line: e_line,
            matches: vec![(m_start, m_end)],
        });
    }

    let hit_groups = groups.len();
    if params.output_mode != VfsGrepOutputMode::Content {
        return hit_groups;
    }

    let mut covered_matched = vec![false; lines.len()];
    for g in &groups {
        for slot in &mut covered_matched[g.start_line..=g.end_line] {
            *slot = true;
        }
    }
    let mut context_flags = vec![false; lines.len()];
    if params.before_context > 0 || params.after_context > 0 {
        for g in &groups {
            let b_start = g.start_line.saturating_sub(params.before_context);
            for slot in &mut context_flags[b_start..g.start_line] {
                *slot = true;
            }
            let a_end = (g.end_line + params.after_context).min(lines.len() - 1);
            if g.end_line < a_end {
                for slot in &mut context_flags[g.end_line + 1..=a_end] {
                    *slot = true;
                }
            }
        }
    }

    let mut group_idx = 0usize;
    let mut line_idx = 0usize;
    while line_idx < lines.len() {
        if entries.len() >= max_candidates {
            *candidate_limited = true;
            break;
        }
        if group_idx < groups.len() && groups[group_idx].start_line == line_idx {
            let g = &groups[group_idx];
            let span_base = line_starts[g.start_line];
            if params.only_matching {
                let mut submatches = Vec::with_capacity(g.matches.len());
                for &(ms, me) in &g.matches {
                    submatches.push(VfsGrepSubmatch {
                        text: text[ms..me].to_string(),
                        start: ms.saturating_sub(span_base),
                        end: me.saturating_sub(span_base),
                    });
                }
                entries.push(VfsGrepEntry {
                    path: display_path.to_string(),
                    line_number: Some(g.start_line + 1),
                    text: None,
                    matched: Some(true),
                    count: None,
                    line_truncated: None,
                    submatches,
                });
            } else {
                let first_rel_in_first_line = g.matches.first().and_then(|&(ms, _)| {
                    let rel = ms.saturating_sub(span_base);
                    (rel <= lines[g.start_line].len()).then_some(rel)
                });
                let mut any_truncated = false;
                let mut first_line_bounded: Option<BoundedGrepLine> = None;
                let mut bounded_lines = Vec::with_capacity(g.end_line - g.start_line + 1);
                for (offset_idx, &raw_line) in lines[g.start_line..=g.end_line].iter().enumerate() {
                    let b = bound_single_grep_line(
                        raw_line,
                        if offset_idx == 0 {
                            first_rel_in_first_line
                        } else {
                            None
                        },
                    );
                    if b.truncated {
                        any_truncated = true;
                    }
                    let txt = b.text.clone();
                    if offset_idx == 0 {
                        first_line_bounded = Some(b);
                    }
                    bounded_lines.push(txt);
                }
                let joined = bounded_lines.join("\n");
                let mut submatches = Vec::with_capacity(g.matches.len());
                for (m_idx, &(ms, me)) in g.matches.iter().enumerate() {
                    let raw_s = ms.saturating_sub(span_base);
                    let raw_e = me.saturating_sub(span_base);
                    let (start, end) = if m_idx == 0 {
                        if let Some(ref flb) = first_line_bounded {
                            if flb.truncated && raw_e <= lines[g.start_line].len() {
                                flb.rebase_span(raw_s, raw_e)
                            } else {
                                (raw_s.min(joined.len()), raw_e.min(joined.len()))
                            }
                        } else {
                            (raw_s, raw_e)
                        }
                    } else {
                        (raw_s.min(joined.len()), raw_e.min(joined.len()))
                    };
                    submatches.push(VfsGrepSubmatch {
                        text: String::new(),
                        start,
                        end,
                    });
                }
                entries.push(VfsGrepEntry {
                    path: display_path.to_string(),
                    line_number: Some(g.start_line + 1),
                    text: Some(joined),
                    matched: Some(true),
                    count: None,
                    line_truncated: if any_truncated { Some(true) } else { None },
                    submatches,
                });
            }
            line_idx = g.end_line + 1;
            group_idx += 1;
            continue;
        }
        if !covered_matched[line_idx] && context_flags[line_idx] {
            let bounded = bound_single_grep_line(lines[line_idx], None);
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(line_idx + 1),
                text: Some(bounded.text),
                matched: Some(false),
                count: None,
                line_truncated: if bounded.truncated { Some(true) } else { None },
                submatches: Vec::new(),
            });
        }
        line_idx += 1;
    }

    hit_groups
}

const SEARCH_MAX_LINE_COLUMNS: usize = 500;
const SEARCH_LEAD_CONTEXT_BYTES: usize = 160;

struct BoundedGrepLine {
    text: String,
    truncated: bool,
    start_byte: usize,
    sliced_byte_len: usize,
    prefix_byte_len: usize,
}

impl BoundedGrepLine {
    fn rebase_span(&self, match_start: usize, match_end: usize) -> (usize, usize) {
        if !self.truncated {
            return (match_start, match_end);
        }
        let rel_start = match_start
            .saturating_sub(self.start_byte)
            .min(self.sliced_byte_len);
        let rel_end = match_end
            .saturating_sub(self.start_byte)
            .min(self.sliced_byte_len);
        (
            self.prefix_byte_len + rel_start,
            self.prefix_byte_len + rel_end.max(rel_start),
        )
    }
}

/// 在序列化跨 IPC / ProjectNative RPC 之前，围绕首个匹配字节偏移原地裁剪超长单行（对齐 TS boundRipgrepLineText 语义）。
fn bound_single_grep_line(line: &str, first_match_byte_start: Option<usize>) -> BoundedGrepLine {
    if line.len() <= SEARCH_MAX_LINE_COLUMNS {
        return BoundedGrepLine {
            text: line.to_string(),
            truncated: false,
            start_byte: 0,
            sliced_byte_len: line.len(),
            prefix_byte_len: 0,
        };
    }
    let utf16_len: usize = line.chars().map(char::len_utf16).sum();
    if utf16_len <= SEARCH_MAX_LINE_COLUMNS {
        return BoundedGrepLine {
            text: line.to_string(),
            truncated: false,
            start_byte: 0,
            sliced_byte_len: line.len(),
            prefix_byte_len: 0,
        };
    }

    let mut start_byte = match first_match_byte_start {
        Some(m) if m > SEARCH_LEAD_CONTEXT_BYTES => m.min(line.len()) - SEARCH_LEAD_CONTEXT_BYTES,
        _ => 0,
    };
    while start_byte > 0 && start_byte < line.len() && !line.is_char_boundary(start_byte) {
        start_byte += 1;
    }

    let tail = &line[start_byte..];
    let mut char_count = 0usize;
    let mut sliced_rel_end = tail.len();
    for (byte_idx, _) in tail.char_indices() {
        if char_count == SEARCH_MAX_LINE_COLUMNS {
            sliced_rel_end = byte_idx;
            break;
        }
        char_count += 1;
    }

    let sliced = &tail[..sliced_rel_end];
    let has_leading = start_byte > 0;
    let has_trailing = start_byte + sliced_rel_end < line.len();
    let lead_prefix = if has_leading { "…" } else { "" };
    let trail_suffix = if has_trailing {
        format!("… [line truncated, {utf16_len} chars]")
    } else {
        String::new()
    };

    BoundedGrepLine {
        text: format!("{lead_prefix}{sliced}{trail_suffix}"),
        truncated: true,
        start_byte,
        sliced_byte_len: sliced.len(),
        prefix_byte_len: lead_prefix.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_common_static_subdir_prefix_narrows_scoped_globs_safely() {
        assert_eq!(
            extract_common_static_subdir_prefix(&["docs/**".to_string()]),
            Some(PathBuf::from("docs"))
        );
        assert_eq!(
            extract_common_static_subdir_prefix(&[
                "chrome/app/*.cc".to_string(),
                "chrome/browser/**/*.cc".to_string(),
                "!**/*.test.cc".to_string(),
            ]),
            Some(PathBuf::from("chrome"))
        );
        // Unanchored basename pattern matches any depth -> must NOT narrow root
        assert_eq!(
            extract_common_static_subdir_prefix(&["features.cc".to_string()]),
            None
        );
        assert_eq!(
            extract_common_static_subdir_prefix(&["docs/**".to_string(), "*.md".to_string()]),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn grep_reports_partial_io_for_a_locked_file_and_recovers_after_unlock() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("execd_partial_io_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let locked = dir.join("locked.txt");
        fs::write(&locked, "needle").unwrap();
        fs::write(dir.join("visible.txt"), "needle").unwrap();
        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let search = |path: &Path, pattern: &str, mode| {
            execute_vfs_grep(
                &cache,
                VfsGrepParams {
                    path: path.to_string_lossy().into_owned(),
                    pattern: pattern.into(),
                    globs: vec![],
                    type_globs: vec![],
                    output_mode: mode,
                    ignore_case: false,
                    multiline: false,
                    only_matching: false,
                    before_context: 0,
                    after_context: 0,
                    max_file_size_bytes: None,
                    max_candidates: None,
                },
                &CancelToken::new(),
            )
        };
        let guard = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&locked)
            .unwrap();
        for mode in [
            VfsGrepOutputMode::Content,
            VfsGrepOutputMode::Count,
            VfsGrepOutputMode::FilesWithMatches,
        ] {
            let partial = search(&dir, "needle", mode);
            assert!(partial.partial_io);
            assert_eq!(partial.num_matches, 1);
            assert_eq!(partial.error_code, None);
        }
        for target in [&dir, &locked] {
            assert_eq!(
                search(target, "absent", VfsGrepOutputMode::Count)
                    .error_code
                    .as_deref(),
                Some("io_error"),
            );
        }
        drop(guard);
        let complete = search(&dir, "needle", VfsGrepOutputMode::Count);
        assert!(!complete.partial_io);
        assert_eq!(complete.num_matches, 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn vfs_glob_and_grep_narrow_cold_walk_to_static_subdir_without_scanning_sibling_trees() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_narrow_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("docs/guides")).unwrap();
        fs::create_dir_all(dir.join("heavy_sibling")).unwrap();
        fs::write(dir.join("docs/guides/font.md"), b"HanaMinB coverage\n").unwrap();
        fs::write(dir.join("heavy_sibling/other.md"), b"HanaMinB sibling\n").unwrap();

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let cancel = CancelToken::new();
        let root_str = dir.to_string_lossy().into_owned();

        let out = execute_vfs_grep(
            &cache,
            VfsGrepParams {
                path: root_str.clone(),
                pattern: "HanaMinB".to_string(),
                globs: vec!["docs/**".to_string()],
                type_globs: vec![],
                output_mode: VfsGrepOutputMode::FilesWithMatches,
                ignore_case: false,
                multiline: false,
                only_matching: false,
                before_context: 0,
                after_context: 0,
                max_file_size_bytes: None,
                max_candidates: Some(50),
            },
            &cancel,
        );
        assert!(out.error_code.is_none());
        assert_eq!(out.files.len(), 1);
        assert!(out.files[0].ends_with("font.md"));
        // Root tree itself was NOT walked; only `docs` subtree was cached!
        assert!(!cache.has_fresh_cached_tree(&dir, true, true));
        assert!(cache.has_fresh_cached_tree(&dir.join("docs"), true, true));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parallel_vfs_grep_preserves_lf_crlf_anchors_and_deterministic_truncation() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_par_grep_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // Create 48 files (> 32 parallel threshold), mixing LF and CRLF line endings
        for i in 0..48usize {
            let content = if i % 2 == 0 {
                format!("header\nexport const ITEM_{:02} = {};\nfooter\n", i, i)
            } else {
                format!(
                    "header\r\nexport const ITEM_{:02} = {};\r\nfooter\r\n",
                    i, i
                )
            };
            fs::write(dir.join(format!("f_{:02}.ts", i)), content.as_bytes()).unwrap();
        }

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let cancel = CancelToken::new();
        let root_str = dir.to_string_lossy().into_owned();

        // Anchored ^...$ pattern must match BOTH LF and CRLF files accurately across parallel workers
        let out = execute_vfs_grep(
            &cache,
            VfsGrepParams {
                path: root_str.clone(),
                pattern: r"^export const ITEM_\d+ = \d+;$".to_string(),
                globs: vec!["*.ts".to_string()],
                type_globs: vec![],
                output_mode: VfsGrepOutputMode::Content,
                ignore_case: false,
                multiline: false,
                only_matching: false,
                before_context: 0,
                after_context: 0,
                max_file_size_bytes: None,
                max_candidates: Some(100),
            },
            &cancel,
        );
        assert!(out.error_code.is_none());
        assert_eq!(out.files.len(), 48);
        assert_eq!(out.num_matches, 48);
        assert_eq!(out.entries.len(), 48);
        assert!(!out.candidate_limited);

        // Deterministic truncation at max_candidates = 10
        let limited = execute_vfs_grep(
            &cache,
            VfsGrepParams {
                path: root_str,
                pattern: r"^export const ITEM_\d+ = \d+;$".to_string(),
                globs: vec!["*.ts".to_string()],
                type_globs: vec![],
                output_mode: VfsGrepOutputMode::Content,
                ignore_case: false,
                multiline: false,
                only_matching: false,
                before_context: 0,
                after_context: 0,
                max_file_size_bytes: None,
                max_candidates: Some(10),
            },
            &cancel,
        );
        assert!(limited.error_code.is_none());
        assert_eq!(limited.entries.len(), 10);
        assert!(limited.candidate_limited);
        assert_eq!(
            limited.entries[0].text.as_deref(),
            Some("export const ITEM_00 = 0;")
        );
        assert_eq!(
            limited.entries[9].text.as_deref(),
            Some("export const ITEM_09 = 9;")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn vfs_grep_bounds_megabyte_single_lines_before_ipc_serialization() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_long_line_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let bundle_path = dir.join("bundle.min.js");
        let prefix = "var a=1;".repeat(90_000) + "/*中文前导🚀*/";
        let needle = "NEEDLE_SECRET_SYMBOL_42";
        let suffix = ";var b=2;".repeat(90_000);
        let full_line = format!("{prefix}{needle}{suffix}");
        let expected_utf16_len: usize = full_line.chars().map(char::len_utf16).sum();
        fs::write(&bundle_path, &full_line).unwrap();

        let cache = WorkspaceCache::new(64 * 1024 * 1024, true);
        let cancel = CancelToken::new();
        let out = execute_vfs_grep(
            &cache,
            VfsGrepParams {
                path: dir.to_string_lossy().into_owned(),
                pattern: needle.to_string(),
                globs: vec!["*.js".to_string()],
                type_globs: vec![],
                output_mode: VfsGrepOutputMode::Content,
                ignore_case: false,
                multiline: false,
                only_matching: false,
                before_context: 0,
                after_context: 0,
                max_file_size_bytes: None,
                max_candidates: Some(20),
            },
            &cancel,
        );

        assert!(out.error_code.is_none());
        assert_eq!(out.num_matches, 1);
        assert_eq!(out.entries.len(), 1);
        let entry = &out.entries[0];
        assert_eq!(entry.line_truncated, Some(true));
        let text = entry.text.as_deref().expect("expected bounded text");
        assert!(
            text.len() < 2048,
            "expected bounded IPC frame, got {} bytes",
            text.len()
        );
        assert!(text.contains(needle));
        assert!(text.contains("中文前导🚀"));
        assert!(text.ends_with(&format!("… [line truncated, {expected_utf16_len} chars]")));
        let sub = &entry.submatches[0];
        assert_eq!(&text[sub.start..sub.end], needle);

        let _ = fs::remove_dir_all(&dir);
    }
}
