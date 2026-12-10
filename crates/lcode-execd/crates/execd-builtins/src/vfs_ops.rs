use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use execd_os::CancelToken;
use execd_protocol::{VfsGrepEntry, VfsGrepOutputMode, VfsGrepSubmatch};
use execd_vfs::{
    decode_bytes_with_encoding, is_probably_binary, normalize_key_path, TreeFileRecord,
    WorkspaceCache,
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
            // NotADirectory (POSIX ENOTDIR = 20, Windows ERROR_DIRECTORY = 267 or ERROR_PATH_NOT_FOUND = 3)
            #[cfg(unix)]
            if err.raw_os_error() == Some(libc_enotdir()) {
                return "not_found";
            }
            #[cfg(windows)]
            if matches!(err.raw_os_error(), Some(3 | 267)) {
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
    let records = match cache.walk_file_records(&requested_root, true, true) {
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
        match cache.walk_file_records(&requested_path, true, true) {
            Ok(arc) => arc.to_vec(),
            Err(msg) => return grep_err("io_error", &msg),
        }
    };

    let max_candidates = params
        .max_candidates
        .unwrap_or(DEFAULT_MAX_CANDIDATES)
        .max(1);
    let mut matched_files_with_mtime: Vec<(u128, String)> = Vec::new();
    let mut entries: Vec<VfsGrepEntry> = Vec::new();
    let mut num_matches = 0usize;
    let mut candidate_limited = false;

    for (idx, rec) in records.iter().enumerate() {
        if (idx & 127) == 0 && cancel.is_cancelled() {
            return grep_err("cancelled", "Grep search cancelled");
        }
        if !is_single_file && rec.size > max_file_size {
            continue;
        }
        let rel = relative_posix(&clean_filter_root, &filter_root, &rec.path);
        if !type_filter.is_match(&rel) || !glob_filter.is_match(&rel) {
            continue;
        }

        let Ok(bytes) = cache.read_file_bytes(&rec.path) else {
            continue;
        };
        if is_probably_binary(&bytes) {
            continue;
        }
        let Ok(text) = decode_bytes_with_encoding(&bytes, None) else {
            continue;
        };

        let display_path = if is_single_file {
            requested_path.to_string_lossy().into_owned()
        } else {
            reconstruct_caller_path(&requested_path, &clean_filter_root, &rec.path)
                .to_string_lossy()
                .into_owned()
        };

        let file_hit = if params.multiline {
            scan_file_multiline(
                &text,
                &regex,
                &display_path,
                &params,
                max_candidates,
                &mut entries,
                &mut candidate_limited,
            )
        } else {
            scan_file_lines(
                &text,
                &regex,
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

fn scan_file_lines(
    text: &str,
    regex: &Regex,
    display_path: &str,
    params: &VfsGrepParams,
    max_candidates: usize,
    entries: &mut Vec<VfsGrepEntry>,
    candidate_limited: &mut bool,
) -> usize {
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
            } else if let Some(first) = regex.find(line) {
                submatches.push(VfsGrepSubmatch {
                    text: String::new(),
                    start: first.start(),
                    end: first.end(),
                });
            }
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(line_no),
                text: Some(line.to_string()),
                matched: Some(true),
                count: None,
                submatches,
            });
        } else {
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(line_no),
                text: Some(line.to_string()),
                matched: Some(false),
                count: None,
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
            let joined = lines[g.start_line..=g.end_line].join("\n");
            let mut submatches = Vec::with_capacity(g.matches.len());
            for &(ms, me) in &g.matches {
                submatches.push(VfsGrepSubmatch {
                    text: if params.only_matching {
                        text[ms..me].to_string()
                    } else {
                        String::new()
                    },
                    start: ms.saturating_sub(span_base),
                    end: me.saturating_sub(span_base),
                });
            }
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(g.start_line + 1),
                text: Some(joined),
                matched: Some(true),
                count: None,
                submatches,
            });
            line_idx = g.end_line + 1;
            group_idx += 1;
            continue;
        }
        if !covered_matched[line_idx] && context_flags[line_idx] {
            entries.push(VfsGrepEntry {
                path: display_path.to_string(),
                line_number: Some(line_idx + 1),
                text: Some(lines[line_idx].to_string()),
                matched: Some(false),
                count: None,
                submatches: Vec::new(),
            });
        }
        line_idx += 1;
    }

    hit_groups
}
