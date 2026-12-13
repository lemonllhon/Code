use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_ORPHAN_DRAIN_MS: u64 = 150;
pub const CAPABILITY_TRIM_CACHE: &str = "trim_cache";
pub const CAPABILITY_TRY_PARK: &str = "try_park";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnvBase {
    #[default]
    Inherit,
    Empty,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EnvOverlay {
    #[serde(default)]
    pub base: EnvBase,
    #[serde(default)]
    pub set: HashMap<String, String>,
    #[serde(default)]
    pub unset: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum CommandSpec {
    Shell {
        command: String,
        #[serde(default)]
        shell_program: Option<String>,
        #[serde(default)]
        shell_dialect: Option<String>,
        #[serde(default)]
        capture_cwd: bool,
        #[serde(default)]
        external_prelude: Option<String>,
        #[serde(default)]
        login_shell: bool,
    },
    Argv {
        file: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OutputLimitSpec {
    #[serde(default)]
    pub max_inline_bytes: Option<usize>,
    #[serde(default)]
    pub max_persisted_bytes: Option<u64>,
    #[serde(default)]
    pub persisted_stdout_path: Option<String>,
    #[serde(default)]
    pub persisted_stderr_path: Option<String>,
    #[serde(default)]
    pub kill_on_persisted_limit: bool,
    #[serde(default)]
    pub merge_stderr_into_stdout: bool,
    #[serde(default)]
    pub compact_progress_cr: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VfsGrepOutputMode {
    #[default]
    FilesWithMatches,
    Content,
    Count,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchJobSpec {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub after: Vec<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ClientRequest {
    Ping {
        id: String,
    },
    ExecRun {
        id: String,
        command: CommandSpec,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        workspace_root: Option<String>,
        #[serde(default)]
        extra_read_roots: Vec<String>,
        #[serde(default)]
        env: Option<EnvOverlay>,
        #[serde(default)]
        stdin_b64: Option<String>,
        #[serde(default)]
        timeout_ms: Option<u64>,
        #[serde(default)]
        output_limit: Option<OutputLimitSpec>,
        #[serde(default)]
        force_external: bool,
        #[serde(default)]
        builtin_only: bool,
        #[serde(default)]
        kill_descendants_on_exit: Option<bool>,
    },
    ExecBatch {
        id: String,
        jobs: Vec<BatchJobSpec>,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        workspace_root: Option<String>,
        #[serde(default)]
        extra_read_roots: Vec<String>,
        #[serde(default)]
        env: Option<EnvOverlay>,
        #[serde(default)]
        default_timeout_ms: Option<u64>,
        #[serde(default)]
        max_total_inline_bytes: Option<usize>,
        #[serde(default)]
        fail_fast: bool,
        #[serde(default)]
        shell_program: Option<String>,
        #[serde(default)]
        shell_dialect: Option<String>,
    },
    Outline {
        id: String,
        path: String,
        #[serde(default)]
        workspace_root: Option<String>,
        #[serde(default)]
        max_symbols: Option<usize>,
    },
    SearchSymbols {
        id: String,
        path: String,
        #[serde(default)]
        query: Option<String>,
        #[serde(default)]
        kind: Option<String>,
        #[serde(default)]
        glob: Option<String>,
        #[serde(default)]
        workspace_root: Option<String>,
        #[serde(default)]
        max_symbols: Option<usize>,
    },
    VfsGlob {
        id: String,
        path: String,
        #[serde(default)]
        patterns: Vec<String>,
        #[serde(default)]
        max_candidates: Option<usize>,
    },
    VfsGrep {
        id: String,
        path: String,
        pattern: String,
        #[serde(default)]
        globs: Vec<String>,
        #[serde(default)]
        type_globs: Vec<String>,
        #[serde(default)]
        output_mode: VfsGrepOutputMode,
        #[serde(default)]
        ignore_case: bool,
        #[serde(default)]
        multiline: bool,
        #[serde(default)]
        only_matching: bool,
        #[serde(default)]
        before_context: usize,
        #[serde(default)]
        after_context: usize,
        #[serde(default)]
        max_file_size_bytes: Option<u64>,
        #[serde(default)]
        max_candidates: Option<usize>,
    },
    Stats {
        id: String,
    },
    Invalidate {
        id: String,
        paths: Vec<String>,
    },
    Cancel {
        target_id: String,
    },
    PromoteBackground {
        target_id: String,
    },
    TrimCache {
        id: String,
        #[serde(default)]
        target_file_bytes: usize,
        #[serde(default)]
        drop_trees: bool,
        #[serde(default)]
        drop_outlines: bool,
        #[serde(default)]
        stop_watchers: bool,
    },
    TryPark {
        id: String,
        #[serde(default)]
        allow_lingering_pipes: bool,
    },
    Shutdown {
        id: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecStatus {
    Completed,
    Failed,
    TimedOut,
    Cancelled,
    SpawnError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecEngineKind {
    Builtin,
    External,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamOutcome {
    pub text: String,
    pub bytes: u64,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecOutcome {
    pub status: ExecStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signal: Option<String>,
    pub stdout: StreamOutcome,
    pub stderr: StreamOutcome,
    pub duration_ms: u64,
    pub timed_out: bool,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_cwd: Option<String>,
    pub engine: ExecEngineKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchJobResult {
    pub id: String,
    pub command: String,
    pub skipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<ExecOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutlineSymbol {
    pub kind: String,
    pub name: String,
    pub signature: String,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceSymbolHit {
    pub file_path: String,
    pub kind: String,
    pub name: String,
    pub signature: String,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VfsGrepSubmatch {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VfsGrepEntry {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_number: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_truncated: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub submatches: Vec<VfsGrepSubmatch>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DaemonStatsSnapshot {
    pub host_memory_bytes: u64,
    pub vfs_enabled: bool,
    pub vfs_max_bytes: usize,
    pub vfs_total_bytes: usize,
    pub vfs_cached_files: usize,
    pub vfs_cached_trees: usize,
    pub vfs_max_trees: usize,
    pub vfs_cached_outlines: usize,
    pub vfs_max_outlines: usize,
    pub vfs_generation: u64,
    pub file_hits: u64,
    pub file_misses: u64,
    pub tree_hits: u64,
    pub tree_misses: u64,
    pub outline_hits: u64,
    pub outline_misses: u64,
    pub invalidations: u64,
    pub builtin_runs: u64,
    pub hybrid_prefix_runs: u64,
    pub external_runs: u64,
    pub batch_runs: u64,
    pub outline_runs: u64,
    pub symbol_search_runs: u64,
    pub vfs_glob_runs: u64,
    pub vfs_grep_runs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum ServerFrame {
    Pong {
        id: String,
        protocol_version: u32,
        version: String,
        pid: u32,
        platform: String,
        cache_generation: u64,
        cache_bytes: usize,
        #[serde(default)]
        max_cache_bytes: usize,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        capabilities: Vec<String>,
        #[serde(default)]
        active_works: u32,
        #[serde(default)]
        lingering_pipe_readers: u32,
    },
    Started {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pid: Option<u32>,
    },
    Progress {
        id: String,
        elapsed_ms: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        pid: Option<u32>,
        stdout_bytes: u64,
        stderr_bytes: u64,
        stdout_tail: String,
        stderr_tail: String,
    },
    Completed {
        id: String,
        outcome: ExecOutcome,
    },
    FallbackExternal {
        id: String,
    },
    BatchCompleted {
        id: String,
        duration_ms: u64,
        results: Vec<BatchJobResult>,
    },
    OutlineCompleted {
        id: String,
        duration_ms: u64,
        language: String,
        total_lines: usize,
        symbols: Vec<OutlineSymbol>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SearchSymbolsCompleted {
        id: String,
        duration_ms: u64,
        scanned_files: usize,
        truncated: bool,
        symbols: Vec<WorkspaceSymbolHit>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    VfsGlobCompleted {
        id: String,
        duration_ms: u64,
        files: Vec<String>,
        total_candidates: usize,
        candidate_limited: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    VfsGrepCompleted {
        id: String,
        duration_ms: u64,
        files: Vec<String>,
        entries: Vec<VfsGrepEntry>,
        num_matches: usize,
        #[serde(default)]
        partial_io: bool,
        candidate_limited: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    StatsCompleted {
        id: String,
        stats: DaemonStatsSnapshot,
    },
    InvalidateAck {
        id: String,
        generation: u64,
    },
    TrimCacheCompleted {
        id: String,
        freed_file_bytes: usize,
        remaining_file_bytes: usize,
        #[serde(default)]
        remaining_files: usize,
        remaining_trees: usize,
        remaining_outlines: usize,
        active_watchers: usize,
        generation: u64,
    },
    ParkResult {
        id: String,
        accepted: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        active_works: u32,
        lingering_pipe_readers: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        stats: Option<DaemonStatsSnapshot>,
    },
    ShutdownAck {
        id: String,
    },
    ProtocolError {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        message: String,
    },
}
