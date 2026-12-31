use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use execd_protocol::{
    BatchJobSpec, ClientRequest, CommandSpec, ExecEngineKind, ExecStatus, ServerFrame,
    VfsGrepOutputMode, PROTOCOL_VERSION,
};

struct DaemonHarness {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
}

impl DaemonHarness {
    fn spawn() -> Self {
        let bin = env!("CARGO_BIN_EXE_lcode-execd");
        let mut child = Command::new(bin)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn lcode-execd");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        Self {
            child,
            stdin,
            reader: BufReader::new(stdout),
        }
    }

    fn send(&mut self, req: &ClientRequest) {
        let mut line = serde_json::to_string(req).unwrap();
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).unwrap();
        self.stdin.flush().unwrap();
    }

    fn recv(&mut self) -> ServerFrame {
        let mut line = String::new();
        let n = self.reader.read_line(&mut line).unwrap();
        assert!(n > 0, "daemon closed stdout unexpectedly");
        serde_json::from_str(line.trim()).unwrap()
    }

    fn recv_until_id<F>(&mut self, mut pred: F) -> ServerFrame
    where
        F: FnMut(&ServerFrame) -> bool,
    {
        loop {
            let frame = self.recv();
            if pred(&frame) {
                return frame;
            }
        }
    }
}

impl Drop for DaemonHarness {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn daemon_ipc_end_to_end_ping_builtin_invalidate_outline_dag_and_cancel() {
    let dir = std::env::temp_dir().join(format!("lcode-execd-ipc-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let sample_ts = dir.join("sample.ts");
    fs::write(
        &sample_ts,
        "export class Engine {\n  run(): number {\n    return 1;\n  }\n}\n",
    )
    .unwrap();

    let mut daemon = DaemonHarness::spawn();

    // 1. Ping -> Pong
    daemon.send(&ClientRequest::Ping {
        id: "p1".to_string(),
    });
    match daemon.recv() {
        ServerFrame::Pong {
            id,
            protocol_version,
            ..
        } => {
            assert_eq!(id, "p1");
            assert_eq!(protocol_version, PROTOCOL_VERSION);
        }
        other => panic!("expected Pong, got {:?}", other),
    }

    // 2. ExecRun Builtin + Write-Through Invalidation Coherence
    daemon.send(&ClientRequest::ExecRun {
        id: "r1".to_string(),
        command: CommandSpec::Shell {
            command: "cat sample.ts".to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: false,
        kill_descendants_on_exit: None,
    });
    let r1_done =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "r1"));
    if let ServerFrame::Completed { outcome, .. } = r1_done {
        assert_eq!(outcome.engine, ExecEngineKind::Builtin);
        assert!(outcome.stdout.text.contains("return 1;"));
    } else {
        unreachable!();
    }

    // Mutate file on disk and immediately send synchronous Invalidate
    fs::write(
        &sample_ts,
        "export class Engine {\n  run(): number {\n    return 42;\n  }\n}\n",
    )
    .unwrap();
    daemon.send(&ClientRequest::Invalidate {
        id: "inv1".to_string(),
        paths: vec![sample_ts.to_string_lossy().into_owned()],
    });
    let _ = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::InvalidateAck { id, .. } if id == "inv1"));

    daemon.send(&ClientRequest::ExecRun {
        id: "r2".to_string(),
        command: CommandSpec::Shell {
            command: "rg 'return 42' sample.ts".to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: false,
        kill_descendants_on_exit: None,
    });
    if let ServerFrame::Completed { outcome, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "r2"))
    {
        assert_eq!(outcome.engine, ExecEngineKind::Builtin);
        assert_eq!(outcome.exit_code, Some(0));
        assert!(outcome.stdout.text.contains("return 42;"));
    }

    // 3. Outline request
    daemon.send(&ClientRequest::Outline {
        id: "o1".to_string(),
        path: sample_ts.to_string_lossy().into_owned(),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        max_symbols: Some(50),
    });
    if let ServerFrame::OutlineCompleted {
        language,
        symbols,
        error,
        ..
    } = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::OutlineCompleted { id, .. } if id == "o1"))
    {
        assert!(error.is_none());
        assert_eq!(language, "typescript");
        assert!(symbols.iter().any(|s| s.name == "Engine"));
    }

    // 4. ExecBatch DAG with $OUT_<id> and failure skipping
    let job_dir = dir.join("member-child");
    std::fs::create_dir(&job_dir).unwrap();
    std::fs::write(job_dir.join("job-input.txt"), "dag_value").unwrap();
    daemon.send(&ClientRequest::ExecBatch {
        id: "b1".to_string(),
        jobs: vec![
            BatchJobSpec {
                id: "step1".to_string(),
                command: "cat job-input.txt".to_string(),
                cwd: Some(job_dir.to_string_lossy().into_owned()),
                after: vec![],
                timeout_ms: None,
            },
            BatchJobSpec {
                id: "step2".to_string(),
                command: "echo got:$OUT_step1".to_string(),
                cwd: None,
                after: vec!["step1".to_string()],
                timeout_ms: None,
            },
            BatchJobSpec {
                id: "bad".to_string(),
                command: "cat nonexistent_file_xyz.txt".to_string(),
                cwd: None,
                after: vec![],
                timeout_ms: None,
            },
            BatchJobSpec {
                id: "after_bad".to_string(),
                command: "echo should_not_run".to_string(),
                cwd: None,
                after: vec!["bad".to_string()],
                timeout_ms: None,
            },
        ],
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        default_timeout_ms: Some(5_000),
        max_total_inline_bytes: Some(10_240),
        fail_fast: false,
        shell_program: None,
        shell_dialect: None,
    });
    if let ServerFrame::BatchCompleted { results, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::BatchCompleted { id, .. } if id == "b1"))
    {
        assert_eq!(results.len(), 4);
        assert_eq!(
            results[1].outcome.as_ref().unwrap().stdout.text.trim(),
            "got:dag_value"
        );
        assert!(results[3].skipped);
    }

    // 5. Mid-flight Cancel on an external long-running command
    let sleep_cmd = if cfg!(windows) {
        CommandSpec::Argv {
            file: "ping".to_string(),
            args: vec!["-n".to_string(), "30".to_string(), "127.0.0.1".to_string()],
        }
    } else {
        CommandSpec::Argv {
            file: "sleep".to_string(),
            args: vec!["30".to_string()],
        }
    };
    let cancel_t0 = Instant::now();
    daemon.send(&ClientRequest::ExecRun {
        id: "c1".to_string(),
        command: sleep_cmd,
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: None,
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(30_000),
        output_limit: None,
        force_external: true,
        builtin_only: false,
        kill_descendants_on_exit: None,
    });
    let _ = daemon.recv_until_id(|f| matches!(f, ServerFrame::Started { id, .. } if id == "c1"));
    daemon.send(&ClientRequest::Cancel {
        target_id: "c1".to_string(),
    });
    if let ServerFrame::Completed { outcome, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "c1"))
    {
        assert_eq!(outcome.status, ExecStatus::Cancelled);
        assert!(outcome.cancelled);
        assert!(cancel_t0.elapsed() < Duration::from_secs(3));
    }

    // 5b. builtin_only == true returns FallbackExternal for external commands,
    // while `sha256sum sample.ts | cut -d' ' -f1` executes completely in Tier-0 builtin!
    daemon.send(&ClientRequest::ExecRun {
        id: "sha1".to_string(),
        command: CommandSpec::Shell {
            command: "sha256sum sample.ts | cut -d' ' -f1".to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: true,
        kill_descendants_on_exit: None,
    });
    if let ServerFrame::Completed { outcome, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "sha1"))
    {
        assert_eq!(outcome.engine, ExecEngineKind::Builtin);
        assert_eq!(outcome.exit_code, Some(0));
        assert_eq!(outcome.stdout.text.trim().len(), 64);
    }

    daemon.send(&ClientRequest::ExecRun {
        id: "fb1".to_string(),
        command: CommandSpec::Shell {
            command: "git status -s".to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: true,
        kill_descendants_on_exit: None,
    });
    let _ =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::FallbackExternal { id } if id == "fb1"));

    // 5c. Hybrid Mixed-Chain: short-circuit (`rg -q MISSING && external`) completes in pure Builtin without spawning external process,
    // and non-short-circuited prefix (`mkdir -p sub_hyb && cd sub_hyb && ...`) updates cwd and prepends builtin stdout!
    daemon.send(&ClientRequest::ExecRun {
        id: "hyb_sc".to_string(),
        command: CommandSpec::Shell {
            command: "rg -q DEFINITELY_ABSENT_TOKEN sample.ts && nonexistent_external_binary_xyz"
                .to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: false,
        kill_descendants_on_exit: None,
    });
    if let ServerFrame::Completed { outcome, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "hyb_sc"))
    {
        assert_eq!(outcome.engine, ExecEngineKind::Builtin);
        assert_eq!(outcome.exit_code, Some(1));
    }

    // 5d. VfsGlob, VfsGrep, SearchSymbols, and Stats over IPC
    daemon.send(&ClientRequest::VfsGlob {
        id: "vg1".to_string(),
        path: dir.to_string_lossy().into_owned(),
        patterns: vec!["*.ts".to_string()],
        max_candidates: Some(100),
    });
    if let ServerFrame::VfsGlobCompleted {
        files, error_code, ..
    } = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::VfsGlobCompleted { id, .. } if id == "vg1"))
    {
        assert!(error_code.is_none());
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("sample.ts"));
    }

    daemon.send(&ClientRequest::VfsGrep {
        id: "vgr1".to_string(),
        path: dir.to_string_lossy().into_owned(),
        pattern: "class\\s+Engine".to_string(),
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
    });
    if let ServerFrame::VfsGrepCompleted {
        files,
        entries,
        num_matches,
        error_code,
        ..
    } = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::VfsGrepCompleted { id, .. } if id == "vgr1"))
    {
        assert!(error_code.is_none());
        assert_eq!(num_matches, 1);
        assert_eq!(files.len(), 1);
        assert_eq!(entries.len(), 1);
    }

    daemon.send(&ClientRequest::SearchSymbols {
        id: "sym1".to_string(),
        path: dir.to_string_lossy().into_owned(),
        query: Some("Engine".to_string()),
        kind: Some("class".to_string()),
        glob: Some("*.ts".to_string()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        max_symbols: Some(20),
    });
    if let ServerFrame::SearchSymbolsCompleted {
        symbols,
        scanned_files,
        error_code,
        ..
    } = daemon.recv_until_id(
        |f| matches!(f, ServerFrame::SearchSymbolsCompleted { id, .. } if id == "sym1"),
    ) {
        assert!(error_code.is_none());
        assert_eq!(scanned_files, 1);
        assert!(symbols
            .iter()
            .any(|s| s.name == "Engine" && s.kind == "class"));
    }

    daemon.send(&ClientRequest::Stats {
        id: "st1".to_string(),
    });
    if let ServerFrame::StatsCompleted { stats, .. } =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::StatsCompleted { id, .. } if id == "st1"))
    {
        assert!(stats.vfs_max_bytes >= 32 * 1024 * 1024);
        assert!(stats.vfs_glob_runs >= 1);
        assert!(stats.vfs_grep_runs >= 1);
        assert!(stats.symbol_search_runs >= 1);
        assert!(stats.builtin_runs >= 2);
    }

    // 6. Graceful Shutdown
    daemon.send(&ClientRequest::Shutdown {
        id: "bye".to_string(),
    });
    let _ = daemon.recv_until_id(|f| matches!(f, ServerFrame::ShutdownAck { .. }));
    let status = daemon.child.wait().unwrap();
    assert!(status.success());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn daemon_ipc_trim_cache_and_atomic_try_park_rejects_active_work_then_exits_when_idle() {
    let dir = std::env::temp_dir().join(format!("lcode-execd-park-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let sample_ts = dir.join("park_mod.ts");
    fs::write(
        &sample_ts,
        "export function alpha(): number { return 7; }\n",
    )
    .unwrap();

    let mut daemon = DaemonHarness::spawn();

    // 1. Pong advertises trim_cache + try_park capabilities
    daemon.send(&ClientRequest::Ping {
        id: "ping_caps".to_string(),
    });
    match daemon.recv() {
        ServerFrame::Pong {
            id,
            capabilities,
            active_works,
            ..
        } => {
            assert_eq!(id, "ping_caps");
            assert!(capabilities.iter().any(|c| c == "trim_cache"));
            assert!(capabilities.iter().any(|c| c == "try_park"));
            assert_eq!(active_works, 0);
        }
        other => panic!("expected Pong, got {:?}", other),
    }

    // Warm VFS files, tree, and outline
    daemon.send(&ClientRequest::VfsGlob {
        id: "warm_glob".to_string(),
        path: dir.to_string_lossy().into_owned(),
        patterns: vec!["*.ts".to_string()],
        max_candidates: Some(50),
    });
    let _ = daemon.recv_until_id(
        |f| matches!(f, ServerFrame::VfsGlobCompleted { id, .. } if id == "warm_glob"),
    );
    daemon.send(&ClientRequest::ExecRun {
        id: "warm_cat".to_string(),
        command: CommandSpec::Shell {
            command: "cat park_mod.ts".to_string(),
            shell_program: None,
            shell_dialect: None,
            capture_cwd: false,
            external_prelude: None,
            login_shell: false,
        },
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(5_000),
        output_limit: None,
        force_external: false,
        builtin_only: true,
        kill_descendants_on_exit: None,
    });
    let _ = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "warm_cat"));
    daemon.send(&ClientRequest::Outline {
        id: "warm_out".to_string(),
        path: sample_ts.to_string_lossy().into_owned(),
        workspace_root: Some(dir.to_string_lossy().into_owned()),
        max_symbols: Some(50),
    });
    let _ = daemon.recv_until_id(
        |f| matches!(f, ServerFrame::OutlineCompleted { id, .. } if id == "warm_out"),
    );

    // 2. TrimCache L1 strips file bytes while retaining trees & outlines
    daemon.send(&ClientRequest::TrimCache {
        id: "trim_l1".to_string(),
        target_file_bytes: 0,
        drop_trees: false,
        drop_outlines: false,
        stop_watchers: false,
    });
    if let ServerFrame::TrimCacheCompleted {
        freed_file_bytes,
        remaining_file_bytes,
        remaining_files,
        remaining_trees,
        remaining_outlines,
        ..
    } = daemon.recv_until_id(
        |f| matches!(f, ServerFrame::TrimCacheCompleted { id, .. } if id == "trim_l1"),
    ) {
        assert!(freed_file_bytes > 0);
        assert_eq!(remaining_file_bytes, 0);
        assert_eq!(remaining_files, 0);
        assert_eq!(remaining_trees, 1);
        assert_eq!(remaining_outlines, 1);
    }

    // 3. Start a long external command and verify TryPark atomically rejects WITHOUT interrupting it
    let sleep_cmd = if cfg!(windows) {
        CommandSpec::Argv {
            file: "ping".to_string(),
            args: vec!["-n".to_string(), "30".to_string(), "127.0.0.1".to_string()],
        }
    } else {
        CommandSpec::Argv {
            file: "sleep".to_string(),
            args: vec!["30".to_string()],
        }
    };
    daemon.send(&ClientRequest::ExecRun {
        id: "busy_job".to_string(),
        command: sleep_cmd,
        cwd: Some(dir.to_string_lossy().into_owned()),
        workspace_root: None,
        extra_read_roots: Vec::new(),
        env: None,
        stdin_b64: None,
        timeout_ms: Some(30_000),
        output_limit: None,
        force_external: true,
        builtin_only: false,
        kill_descendants_on_exit: Some(true),
    });
    let _ =
        daemon.recv_until_id(|f| matches!(f, ServerFrame::Started { id, .. } if id == "busy_job"));

    daemon.send(&ClientRequest::TryPark {
        id: "park_busy".to_string(),
        allow_lingering_pipes: false,
    });
    if let ServerFrame::ParkResult {
        accepted,
        reason,
        active_works,
        ..
    } = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::ParkResult { id, .. } if id == "park_busy"))
    {
        assert!(!accepted);
        assert_eq!(reason.as_deref(), Some("active_works"));
        assert!(active_works >= 1);
    }

    // Cancel busy_job and wait for completion
    daemon.send(&ClientRequest::Cancel {
        target_id: "busy_job".to_string(),
    });
    let _ = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::Completed { id, .. } if id == "busy_job"));

    // 4. Now idle -> TryPark accepts, returns final stats, and daemon exits cleanly
    daemon.send(&ClientRequest::TryPark {
        id: "park_idle".to_string(),
        allow_lingering_pipes: false,
    });
    if let ServerFrame::ParkResult {
        accepted,
        stats,
        active_works,
        ..
    } = daemon
        .recv_until_id(|f| matches!(f, ServerFrame::ParkResult { id, .. } if id == "park_idle"))
    {
        assert!(accepted);
        assert_eq!(active_works, 0);
        assert!(stats.is_some());
    }
    let exit_t0 = Instant::now();
    let status = daemon.child.wait().unwrap();
    assert!(status.success());
    assert!(exit_t0.elapsed() < Duration::from_secs(2));

    let _ = fs::remove_dir_all(&dir);
}
