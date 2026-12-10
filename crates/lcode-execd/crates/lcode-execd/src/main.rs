use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use execd_builtins::outline::extract_outline_from_path;
use execd_builtins::{try_execute_shell_builtin, BuiltinAttempt};
use execd_os::{
    build_merged_env, make_spawn_error_outcome, run_external_process, CancelToken, OsSpawnRequest,
    PromoteToken, DEFAULT_MAX_INLINE_BYTES,
};
use execd_protocol::{
    BatchJobResult, BatchJobSpec, ClientRequest, CommandSpec, EnvOverlay, ExecOutcome, ExecStatus,
    OutputLimitSpec, ServerFrame, DEFAULT_ORPHAN_DRAIN_MS, PROTOCOL_VERSION,
};
use execd_vfs::{resolve_scoped_path, resolve_unscoped_path, PathAccess, WorkspaceCache};
use parking_lot::Mutex;

const VERSION: &str = env!("CARGO_PKG_VERSION");
static BATCH_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
struct FrameWriter {
    inner: Arc<Mutex<BufWriter<io::Stdout>>>,
}

impl FrameWriter {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(BufWriter::new(io::stdout()))),
        }
    }

    fn send(&self, frame: &ServerFrame) {
        if let Ok(json) = serde_json::to_string(frame) {
            let mut guard = self.inner.lock();
            let _ = guard.write_all(json.as_bytes());
            let _ = guard.write_all(b"\n");
            let _ = guard.flush();
        }
    }
}

#[derive(Clone)]
struct ActiveEntry {
    cancel: CancelToken,
    promote: PromoteToken,
}

struct ActiveRegistry {
    entries: Mutex<HashMap<String, ActiveEntry>>,
}

impl ActiveRegistry {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            entries: Mutex::new(HashMap::new()),
        })
    }

    fn register(&self, id: &str) -> (CancelToken, PromoteToken) {
        let entry = ActiveEntry {
            cancel: CancelToken::new(),
            promote: PromoteToken::new(),
        };
        self.entries.lock().insert(id.to_string(), entry.clone());
        (entry.cancel, entry.promote)
    }

    fn remove(&self, id: &str) {
        self.entries.lock().remove(id);
    }

    fn cancel(&self, id: &str) {
        if let Some(entry) = self.entries.lock().get(id).cloned() {
            entry.cancel.cancel();
        }
    }

    fn promote(&self, id: &str) {
        if let Some(entry) = self.entries.lock().get(id).cloned() {
            entry.promote.promote();
        }
    }

    fn cancel_all(&self) {
        let all: Vec<ActiveEntry> = self.entries.lock().values().cloned().collect();
        for entry in all {
            entry.cancel.cancel();
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("lcode-execd {}", VERSION);
        return;
    }
    if args.iter().any(|a| a == "--doctor") {
        run_doctor();
        return;
    }

    let worker_threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(4, 8))
        .unwrap_or(4);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(worker_threads)
        .enable_all()
        .build()
        .expect("failed to initialize tokio runtime");

    rt.block_on(run_daemon_loop());
}

async fn run_daemon_loop() {
    let writer = FrameWriter::new();
    let registry = ActiveRegistry::new();

    let stdin = io::stdin();
    let reader = io::BufReader::new(stdin);

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: ClientRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                writer.send(&ServerFrame::ProtocolError {
                    id: None,
                    message: format!("Invalid request JSON: {}", e),
                });
                continue;
            }
        };

        match req {
            ClientRequest::Ping { id } => {
                let cache = WorkspaceCache::global();
                writer.send(&ServerFrame::Pong {
                    id,
                    protocol_version: PROTOCOL_VERSION,
                    version: VERSION.to_string(),
                    pid: std::process::id(),
                    platform: std::env::consts::OS.to_string(),
                    cache_generation: cache.generation(),
                    cache_bytes: cache.total_bytes(),
                });
            }
            ClientRequest::Invalidate { id, paths } => {
                let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                let generation = WorkspaceCache::global().invalidate_paths(&path_bufs);
                writer.send(&ServerFrame::InvalidateAck { id, generation });
            }
            ClientRequest::Cancel { target_id } => {
                registry.cancel(&target_id);
            }
            ClientRequest::PromoteBackground { target_id } => {
                registry.promote(&target_id);
            }
            ClientRequest::Shutdown { id } => {
                registry.cancel_all();
                writer.send(&ServerFrame::ShutdownAck { id });
                break;
            }
            ClientRequest::Outline {
                id,
                path,
                workspace_root,
                max_symbols,
            } => {
                let w = writer.clone();
                tokio::task::spawn_blocking(move || {
                    let started = Instant::now();
                    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                    let fence = workspace_root.as_deref().map(Path::new);
                    match resolve_scoped_path(&path, &cwd, fence, PathAccess::Read)
                        .map_err(|e| e.to_string())
                        .and_then(|resolved| {
                            extract_outline_from_path(&resolved, max_symbols.unwrap_or(500))
                        }) {
                        Ok(res) => {
                            w.send(&ServerFrame::OutlineCompleted {
                                id,
                                duration_ms: started.elapsed().as_millis() as u64,
                                language: res.language,
                                total_lines: res.total_lines,
                                symbols: res.symbols,
                                error: None,
                            });
                        }
                        Err(err) => {
                            w.send(&ServerFrame::OutlineCompleted {
                                id,
                                duration_ms: started.elapsed().as_millis() as u64,
                                language: "unknown".to_string(),
                                total_lines: 0,
                                symbols: Vec::new(),
                                error: Some(err),
                            });
                        }
                    }
                });
            }
            ClientRequest::ExecRun {
                id,
                command,
                cwd,
                workspace_root,
                env,
                stdin_b64,
                timeout_ms,
                output_limit,
                force_external,
                builtin_only,
                kill_descendants_on_exit,
            } => {
                let (cancel, promote) = registry.register(&id);
                let reg = Arc::clone(&registry);
                let w = writer.clone();
                tokio::task::spawn_blocking(move || {
                    let outcome_opt = execute_single_request(
                        &id,
                        command,
                        cwd,
                        workspace_root,
                        env,
                        stdin_b64,
                        timeout_ms,
                        output_limit.unwrap_or_default(),
                        force_external,
                        builtin_only,
                        kill_descendants_on_exit.unwrap_or(false),
                        cancel,
                        promote,
                        Some(&w),
                    );
                    reg.remove(&id);
                    match outcome_opt {
                        Some(outcome) => w.send(&ServerFrame::Completed { id, outcome }),
                        None => w.send(&ServerFrame::FallbackExternal { id }),
                    }
                });
            }
            ClientRequest::ExecBatch {
                id,
                jobs,
                cwd,
                workspace_root,
                env,
                default_timeout_ms,
                max_total_inline_bytes,
                fail_fast,
                shell_program,
                shell_dialect,
            } => {
                let (cancel, _promote) = registry.register(&id);
                let reg = Arc::clone(&registry);
                let w = writer.clone();
                tokio::spawn(async move {
                    let started = Instant::now();
                    let results = execute_dag_batch(
                        jobs,
                        cwd,
                        workspace_root,
                        env,
                        default_timeout_ms,
                        max_total_inline_bytes.unwrap_or(10_240),
                        fail_fast,
                        shell_program,
                        shell_dialect,
                        cancel,
                    )
                    .await;
                    reg.remove(&id);
                    w.send(&ServerFrame::BatchCompleted {
                        id,
                        duration_ms: started.elapsed().as_millis() as u64,
                        results,
                    });
                });
            }
        }
    }

    // Parent stdin closed -> immediately destroy all active process trees and exit!
    registry.cancel_all();
}

#[allow(clippy::too_many_arguments)]
fn execute_single_request(
    req_id: &str,
    command: CommandSpec,
    cwd_opt: Option<String>,
    workspace_root_opt: Option<String>,
    env_overlay: Option<EnvOverlay>,
    stdin_b64: Option<String>,
    timeout_ms: Option<u64>,
    output_limit: OutputLimitSpec,
    force_external: bool,
    builtin_only: bool,
    kill_descendants_on_exit: bool,
    cancel: CancelToken,
    promote: PromoteToken,
    stream_writer: Option<&FrameWriter>,
) -> Option<ExecOutcome> {
    let started = Instant::now();
    let fallback_cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let workspace_root = workspace_root_opt.as_ref().map(PathBuf::from);
    let resolved_cwd = match &cwd_opt {
        Some(raw) if !raw.trim().is_empty() => resolve_unscoped_path(raw, &fallback_cwd),
        _ => workspace_root.clone().unwrap_or(fallback_cwd),
    };
    if !resolved_cwd.is_dir() {
        return Some(make_spawn_error_outcome(
            format!(
                "Working directory does not exist: {}",
                resolved_cwd.display()
            ),
            started,
        ));
    }

    let stdin_bytes = match stdin_b64 {
        Some(b64) if !b64.is_empty() => {
            match base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()) {
                Ok(bytes) => Some(bytes),
                Err(e) => {
                    return Some(make_spawn_error_outcome(
                        format!("Invalid stdin_b64: {}", e),
                        started,
                    ))
                }
            }
        }
        _ => None,
    };

    if !force_external {
        if let CommandSpec::Shell {
            command: ref script,
            capture_cwd,
            ..
        } = command
        {
            let merged_env = build_merged_env(env_overlay.as_ref());
            match try_execute_shell_builtin(
                script,
                resolved_cwd.clone(),
                workspace_root.clone(),
                merged_env,
                stdin_bytes.as_deref(),
                &output_limit,
                capture_cwd,
                cancel.clone(),
            ) {
                BuiltinAttempt::Executed(outcome) => {
                    if let Some(w) = stream_writer {
                        w.send(&ServerFrame::Started {
                            id: req_id.to_string(),
                            pid: None,
                        });
                    }
                    return Some(outcome);
                }
                BuiltinAttempt::FallbackExternal => {}
            }
        }
    }

    if builtin_only {
        return None;
    }

    let on_started = stream_writer.map(|w| {
        let w_clone = w.clone();
        let id_str = req_id.to_string();
        Box::new(move |pid: u32| {
            w_clone.send(&ServerFrame::Started {
                id: id_str,
                pid: Some(pid),
            });
        }) as Box<dyn FnOnce(u32) + Send>
    });

    let on_progress = stream_writer.map(|w| {
        let w_clone = w.clone();
        let id_str = req_id.to_string();
        Box::new(move |snap: execd_os::ProgressSnapshot| {
            w_clone.send(&ServerFrame::Progress {
                id: id_str.clone(),
                elapsed_ms: snap.elapsed_ms,
                pid: snap.pid,
                stdout_bytes: snap.stdout_bytes,
                stderr_bytes: snap.stderr_bytes,
                stdout_tail: snap.stdout_tail,
                stderr_tail: snap.stderr_tail,
            });
        }) as execd_os::ProgressCallback
    });

    let os_req = OsSpawnRequest {
        command,
        cwd: resolved_cwd,
        env: env_overlay,
        stdin_data: stdin_bytes,
        timeout: timeout_ms.map(Duration::from_millis),
        output_limit,
        orphan_drain_ms: DEFAULT_ORPHAN_DRAIN_MS,
        kill_descendants_on_exit,
        cancel,
        promote,
        on_started,
        on_progress,
    };
    let outcome = run_external_process(os_req);
    // External subprocesses may create/delete files before asynchronous OS watcher events arrive.
    // Increment tree_epoch immediately while keeping mtime-verified file contents cached.
    WorkspaceCache::global().invalidate_trees_only();
    Some(outcome)
}

#[allow(clippy::too_many_arguments)]
async fn execute_dag_batch(
    jobs: Vec<BatchJobSpec>,
    base_cwd: Option<String>,
    workspace_root: Option<String>,
    base_env: Option<EnvOverlay>,
    default_timeout_ms: Option<u64>,
    max_total_inline_bytes: usize,
    fail_fast: bool,
    shell_program: Option<String>,
    shell_dialect: Option<String>,
    cancel: CancelToken,
) -> Vec<BatchJobResult> {
    if jobs.is_empty() {
        return Vec::new();
    }

    let total_jobs = jobs.len();
    let per_job_inline_cap =
        (max_total_inline_bytes / total_jobs).clamp(1_024, DEFAULT_MAX_INLINE_BYTES);

    let job_order: Vec<String> = jobs.iter().map(|j| j.id.clone()).collect();
    let job_map: HashMap<String, BatchJobSpec> =
        jobs.into_iter().map(|j| (j.id.clone(), j)).collect();

    let mut completed: HashMap<String, BatchJobResult> = HashMap::new();
    let mut failed_ids: HashSet<String> = HashSet::new();
    let mut temp_out_files: Vec<PathBuf> = Vec::new();
    let mut out_env_vars: HashMap<String, String> = HashMap::new();
    let mut pending: HashSet<String> = job_order.iter().cloned().collect();
    let mut abort_remaining = false;

    while !pending.is_empty() {
        if cancel.is_cancelled() || abort_remaining {
            for id in pending.drain() {
                if let Some(spec) = job_map.get(&id) {
                    completed.insert(
                        id.clone(),
                        BatchJobResult {
                            id,
                            command: spec.command.clone(),
                            skipped: true,
                            outcome: None,
                        },
                    );
                }
            }
            break;
        }

        // Skip any pending job whose predecessor failed or was skipped
        let mut newly_skipped = Vec::new();
        for id in &pending {
            let spec = &job_map[id];
            if spec
                .after
                .iter()
                .any(|dep| !job_map.contains_key(dep) || failed_ids.contains(dep))
            {
                newly_skipped.push(id.clone());
            }
        }
        if !newly_skipped.is_empty() {
            for id in newly_skipped {
                pending.remove(&id);
                failed_ids.insert(id.clone());
                let spec = &job_map[&id];
                completed.insert(
                    id.clone(),
                    BatchJobResult {
                        id,
                        command: spec.command.clone(),
                        skipped: true,
                        outcome: None,
                    },
                );
            }
            continue;
        }

        // Collect all ready jobs in this wave
        let ready: Vec<BatchJobSpec> = pending
            .iter()
            .filter(|id| {
                job_map[*id]
                    .after
                    .iter()
                    .all(|dep| completed.contains_key(dep) && !failed_ids.contains(dep))
            })
            .map(|id| job_map[id].clone())
            .collect();

        if ready.is_empty() {
            // Cycle detected -> mark remaining skipped
            for id in pending.drain() {
                let spec = &job_map[&id];
                completed.insert(
                    id.clone(),
                    BatchJobResult {
                        id,
                        command: spec.command.clone(),
                        skipped: true,
                        outcome: None,
                    },
                );
            }
            break;
        }

        let mut handles = Vec::with_capacity(ready.len());
        for spec in ready {
            pending.remove(&spec.id);
            let job_cwd = spec.cwd.clone().or_else(|| base_cwd.clone());
            let ws_root = workspace_root.clone();
            let mut env_ov = base_env.clone().unwrap_or_default();
            for (k, v) in &out_env_vars {
                env_ov.set.insert(k.clone(), v.clone());
            }
            let timeout = spec.timeout_ms.or(default_timeout_ms);
            let cancel_tok = cancel.clone();
            let sh_prog = shell_program.clone();
            let sh_dialect = shell_dialect.clone();
            let limit = OutputLimitSpec {
                max_inline_bytes: Some(per_job_inline_cap),
                ..Default::default()
            };

            handles.push(tokio::task::spawn_blocking(move || {
                let outcome = execute_single_request(
                    &spec.id,
                    CommandSpec::Shell {
                        command: spec.command.clone(),
                        shell_program: sh_prog,
                        shell_dialect: sh_dialect,
                        capture_cwd: false,
                        external_prelude: None,
                        login_shell: false,
                    },
                    job_cwd,
                    ws_root,
                    Some(env_ov),
                    None,
                    timeout,
                    limit,
                    false,
                    false,
                    true,
                    cancel_tok,
                    PromoteToken::new(),
                    None,
                )
                .expect("builtin_only is false in batch");
                (spec, outcome)
            }));
        }

        for h in handles {
            if let Ok((spec, outcome)) = h.await {
                let succeeded =
                    outcome.status == ExecStatus::Completed && outcome.exit_code == Some(0);
                if !succeeded {
                    failed_ids.insert(spec.id.clone());
                    if fail_fast {
                        abort_remaining = true;
                    }
                } else {
                    let safe_id = sanitize_env_id(&spec.id);
                    let trimmed_out = outcome.stdout.text.trim_end_matches(['\r', '\n']);
                    let env_preview = if trimmed_out.len() <= 16_384 {
                        trimmed_out.to_string()
                    } else {
                        trimmed_out.chars().take(8_192).collect()
                    };
                    out_env_vars.insert(format!("OUT_{}", safe_id), env_preview);

                    if let Some(ref persisted) = outcome.stdout.artifact_path {
                        out_env_vars.insert(format!("FILE_{}", safe_id), persisted.clone());
                    } else {
                        let seq = BATCH_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
                        let tmp_file = std::env::temp_dir().join(format!(
                            "lcode-execd-dag-{}-{}-{}.txt",
                            std::process::id(),
                            seq,
                            safe_id
                        ));
                        if fs::write(&tmp_file, outcome.stdout.text.as_bytes()).is_ok() {
                            out_env_vars.insert(
                                format!("FILE_{}", safe_id),
                                tmp_file.to_string_lossy().into_owned(),
                            );
                            temp_out_files.push(tmp_file);
                        }
                    }
                }

                completed.insert(
                    spec.id.clone(),
                    BatchJobResult {
                        id: spec.id,
                        command: spec.command,
                        skipped: false,
                        outcome: Some(outcome),
                    },
                );
            }
        }
    }

    for f in temp_out_files {
        let _ = fs::remove_file(f);
    }

    job_order
        .into_iter()
        .filter_map(|id| completed.remove(&id))
        .collect()
}

fn sanitize_env_id(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn run_doctor() {
    let started = Instant::now();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut timings = Vec::new();
    for _ in 0..5 {
        let t0 = Instant::now();
        let _ = try_execute_shell_builtin(
            "echo ok",
            cwd.clone(),
            None,
            HashMap::new(),
            None,
            &OutputLimitSpec::default(),
            false,
            CancelToken::new(),
        );
        timings.push(t0.elapsed().as_micros());
    }
    timings.sort();
    let median_us = timings[timings.len() / 2];

    println!(
        "lcode-execd {} ({}/{})",
        VERSION,
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    println!(
        "  builtin median latency : {:.3} ms",
        median_us as f64 / 1000.0
    );
    println!(
        "  vfs cache generation   : {}",
        WorkspaceCache::global().generation()
    );
    println!(
        "  doctor elapsed         : {} ms",
        started.elapsed().as_millis()
    );
}
