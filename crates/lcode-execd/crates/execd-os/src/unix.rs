use std::io::{Read, Write};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use execd_protocol::{ExecEngineKind, ExecOutcome, ExecStatus};
use parking_lot::{Condvar, Mutex};

use crate::{
    build_merged_env, consume_captured_cwd, make_spawn_error_outcome, prepare_command_argv,
    OsSpawnRequest, PipeThreadGuard, SharedStreams,
};

fn kill_process_group(pgid: i32) {
    if pgid <= 1 {
        return;
    }
    unsafe {
        libc::killpg(pgid, libc::SIGTERM);
    }
    thread::sleep(Duration::from_millis(40));
    unsafe {
        libc::killpg(pgid, libc::SIGKILL);
    }
}

pub fn run_unix_process(mut req: OsSpawnRequest) -> ExecOutcome {
    let started = Instant::now();
    if req.cancel.is_cancelled() {
        let mut out =
            make_spawn_error_outcome("Execution cancelled before spawn".to_string(), started);
        out.status = ExecStatus::Cancelled;
        out.cancelled = true;
        return out;
    }

    let env_map = build_merged_env(req.env.as_ref());
    let prepared = prepare_command_argv(&req.command, &env_map);

    let mut cmd = Command::new(&prepared.program);
    cmd.args(&prepared.args)
        .current_dir(&req.cwd)
        .env_clear()
        .envs(&env_map)
        .stdin(if req.stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    unsafe {
        cmd.pre_exec(|| {
            let _ = libc::setsid();
            #[cfg(target_os = "linux")]
            {
                let _ = libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            }
            Ok(())
        });
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = consume_captured_cwd(prepared.cwd_capture_file);
            return make_spawn_error_outcome(
                format!("Failed to spawn '{}': {}", prepared.program, e),
                started,
            );
        }
    };

    let pid = child.id();
    let pgid = pid as i32;

    if let Some(cb) = req.on_started.take() {
        cb(pid);
    }

    let wake_pair = Arc::new((Mutex::new(false), Condvar::new()));
    {
        let wake_cancel = Arc::clone(&wake_pair);
        req.cancel.on_cancel(move || {
            unsafe {
                libc::killpg(pgid, libc::SIGKILL);
            }
            let (lock, cv) = &*wake_cancel;
            *lock.lock() = true;
            cv.notify_all();
        });
    }

    if let Some(stdin_bytes) = req.stdin_data.take() {
        if let Some(mut stdin_pipe) = child.stdin.take() {
            let pipe_guard = PipeThreadGuard::acquire();
            thread::spawn(move || {
                let _guard = pipe_guard;
                let _ = stdin_pipe.write_all(&stdin_bytes);
                let _ = stdin_pipe.flush();
            });
        }
    }

    let streams = SharedStreams::new(&req.output_limit);
    {
        let streams_promote = Arc::clone(&streams);
        req.promote.on_promote(move || {
            streams_promote.promote_to_persisted();
        });
    }
    let limit_exceeded_flag = Arc::new(AtomicBool::new(false));
    let kill_on_limit = req.output_limit.kill_on_persisted_limit;

    if let Some(mut out_pipe) = child.stdout.take() {
        let streams_out = Arc::clone(&streams);
        let limit_flag = Arc::clone(&limit_exceeded_flag);
        let wake_limit = Arc::clone(&wake_pair);
        let pipe_guard = PipeThreadGuard::acquire();
        thread::spawn(move || {
            let _guard = pipe_guard;
            let mut buf = [0u8; 16 * 1024];
            loop {
                match out_pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let exceeded = streams_out.push_stdout(&buf[..n]);
                        if exceeded && kill_on_limit && !limit_flag.swap(true, Ordering::AcqRel) {
                            let (lock, cv) = &*wake_limit;
                            *lock.lock() = true;
                            cv.notify_all();
                        }
                    }
                }
            }
            streams_out.mark_reader_done();
        });
    } else {
        streams.mark_reader_done();
    }

    if let Some(mut err_pipe) = child.stderr.take() {
        let streams_err = Arc::clone(&streams);
        let limit_flag = Arc::clone(&limit_exceeded_flag);
        let wake_limit = Arc::clone(&wake_pair);
        let pipe_guard = PipeThreadGuard::acquire();
        thread::spawn(move || {
            let _guard = pipe_guard;
            let mut buf = [0u8; 16 * 1024];
            loop {
                match err_pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let exceeded = streams_err.push_stderr(&buf[..n]);
                        if exceeded && kill_on_limit && !limit_flag.swap(true, Ordering::AcqRel) {
                            let (lock, cv) = &*wake_limit;
                            *lock.lock() = true;
                            cv.notify_all();
                        }
                    }
                }
            }
            streams_err.mark_reader_done();
        });
    } else {
        streams.mark_reader_done();
    }

    let deadline = req.timeout.map(|d| started + d);
    let mut timed_out = false;
    let mut output_killed = false;
    let mut last_progress = started;
    let mut exit_status = None;

    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                exit_status = Some(st);
                break;
            }
            Ok(None) => {}
            Err(_) => break,
        }

        if req.cancel.is_cancelled() {
            kill_process_group(pgid);
            exit_status = child.wait().ok();
            break;
        }
        if limit_exceeded_flag.load(Ordering::Acquire) {
            output_killed = true;
            kill_process_group(pgid);
            exit_status = child.wait().ok();
            break;
        }
        if let Some(dl) = deadline {
            if Instant::now() >= dl {
                timed_out = true;
                kill_process_group(pgid);
                exit_status = child.wait().ok();
                break;
            }
        }

        if let Some(cb) = &req.on_progress {
            if started.elapsed() >= Duration::from_secs(2)
                && last_progress.elapsed() >= Duration::from_secs(1)
            {
                last_progress = Instant::now();
                cb(streams.snapshot(started.elapsed().as_millis() as u64, Some(pid)));
            }
        }

        let (lock, cv) = &*wake_pair;
        let mut guard = lock.lock();
        if !*guard {
            let _ = cv.wait_for(&mut guard, Duration::from_millis(8));
        }
    }

    let cancelled = req.cancel.is_cancelled();
    let promoted = req.promote.is_promoted();
    let should_kill_descendants = req.kill_descendants_on_exit && !promoted;
    if should_kill_descendants || timed_out || cancelled || output_killed {
        unsafe {
            libc::killpg(pgid, libc::SIGKILL);
        }
    }

    let drain_ms = if promoted && !cancelled && !timed_out && !output_killed {
        3_600_000
    } else {
        req.orphan_drain_ms
    };
    let _ = streams.wait_readers(Duration::from_millis(drain_ms));

    let exit_code = exit_status.and_then(|s| s.code());
    let signal = exit_status
        .and_then(|s| s.signal())
        .map(|sig| format!("SIG{}", sig));

    let stdout_out = streams.stdout.lock().finish();
    let stderr_out = streams.stderr.lock().finish();
    let resolved_cwd = if !timed_out && !cancelled && exit_code == Some(0) {
        consume_captured_cwd(prepared.cwd_capture_file)
    } else {
        let _ = consume_captured_cwd(prepared.cwd_capture_file);
        None
    };

    let (status, error_type, error_message) = if cancelled {
        (
            ExecStatus::Cancelled,
            Some("cancelled".to_string()),
            Some("Command execution cancelled".to_string()),
        )
    } else if timed_out {
        (
            ExecStatus::TimedOut,
            Some("timeout".to_string()),
            Some("Command execution timed out".to_string()),
        )
    } else if output_killed {
        (
            ExecStatus::Failed,
            Some("output_limit".to_string()),
            Some("Command exceeded maximum persisted output budget".to_string()),
        )
    } else {
        (ExecStatus::Completed, None, None)
    };

    ExecOutcome {
        status,
        exit_code,
        signal,
        stdout: stdout_out,
        stderr: stderr_out,
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out,
        cancelled,
        pid: Some(pid),
        resolved_cwd,
        engine: ExecEngineKind::External,
        error_type,
        error_message,
    }
}
