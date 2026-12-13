use std::collections::HashMap;
use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use execd_protocol::{ExecEngineKind, ExecOutcome, ExecStatus};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT,
    INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ResumeThread, SetEvent, TerminateProcess,
    UpdateProcThreadAttribute, WaitForMultipleObjects, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST,
    PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

use crate::{
    build_merged_env, consume_captured_cwd, find_in_path, make_spawn_error_outcome,
    prepare_command_argv, OsSpawnRequest, PipeThreadGuard, SharedStreams,
};

const WAIT_TIMEOUT_WIN32: u32 = 0x0000_0102;

struct OwnedHandle(HANDLE);
unsafe impl Send for OwnedHandle {}
unsafe impl Sync for OwnedHandle {}

impl OwnedHandle {
    fn is_valid(&self) -> bool {
        !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE
    }

    fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if self.is_valid() {
            unsafe {
                CloseHandle(self.0);
            }
            self.0 = null_mut();
        }
    }
}

struct ProcAttrList {
    buf: Vec<usize>,
    _handles: Box<[HANDLE]>,
}

impl ProcAttrList {
    fn with_handles(handles: &[HANDLE]) -> Result<Self, String> {
        let mut size: usize = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        }
        if size == 0 {
            return Err("InitializeProcThreadAttributeList returned 0 size".to_string());
        }
        let words = size.div_ceil(std::mem::size_of::<usize>());
        let mut buf = vec![0usize; words];
        let ptr = buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        if unsafe { InitializeProcThreadAttributeList(ptr, 1, 0, &mut size) } == 0 {
            return Err(format!(
                "InitializeProcThreadAttributeList failed: {}",
                unsafe { GetLastError() }
            ));
        }
        let boxed: Box<[HANDLE]> = handles.to_vec().into_boxed_slice();
        let ok = unsafe {
            UpdateProcThreadAttribute(
                ptr,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                boxed.as_ptr() as *const c_void,
                std::mem::size_of_val(boxed.as_ref()),
                null_mut(),
                null(),
            )
        };
        if ok == 0 {
            unsafe {
                DeleteProcThreadAttributeList(ptr);
            }
            return Err(format!("UpdateProcThreadAttribute failed: {}", unsafe {
                GetLastError()
            }));
        }
        Ok(Self {
            buf,
            _handles: boxed,
        })
    }

    fn as_mut_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST
    }
}

impl Drop for ProcAttrList {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST);
        }
    }
}

fn create_inheritable_pipe(child_is_write: bool) -> Result<(OwnedHandle, OwnedHandle), String> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let mut read_h: HANDLE = null_mut();
    let mut write_h: HANDLE = null_mut();
    if unsafe { CreatePipe(&mut read_h, &mut write_h, &sa, 64 * 1024) } == 0 {
        return Err(format!("CreatePipe failed: {}", unsafe { GetLastError() }));
    }
    let read_owned = OwnedHandle(read_h);
    let write_owned = OwnedHandle(write_h);
    let parent_h = if child_is_write { read_h } else { write_h };
    if unsafe { SetHandleInformation(parent_h, HANDLE_FLAG_INHERIT, 0) } == 0 {
        return Err(format!("SetHandleInformation failed: {}", unsafe {
            GetLastError()
        }));
    }
    Ok((read_owned, write_owned))
}

fn create_kill_on_close_job() -> Result<OwnedHandle, String> {
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        return Err(format!("CreateJobObjectW failed: {}", unsafe {
            GetLastError()
        }));
    }
    let owned = OwnedHandle(job);
    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = unsafe {
        SetInformationJobObject(
            owned.0,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if ok == 0 {
        return Err(format!("SetInformationJobObject failed: {}", unsafe {
            GetLastError()
        }));
    }
    Ok(owned)
}

fn to_wide_nul(s: &OsStr) -> Vec<u16> {
    let mut v: Vec<u16> = s.encode_wide().collect();
    v.push(0);
    v
}

fn build_environment_block(env: &HashMap<String, String>) -> Vec<u16> {
    let mut pairs: Vec<(&String, &String)> = env.iter().collect();
    pairs.sort_by_key(|(a, _)| a.to_ascii_uppercase());
    let mut block: Vec<u16> = Vec::with_capacity(4096);
    for (k, v) in pairs {
        if k.is_empty() || k.contains('=') || k.contains('\0') || v.contains('\0') {
            continue;
        }
        block.extend(OsStr::new(k).encode_wide());
        block.push(b'=' as u16);
        block.extend(OsStr::new(v).encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty()
        && !arg
            .chars()
            .any(|c| c == ' ' || c == '\t' || c == '\n' || c == '\x0b' || c == '"')
    {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

fn build_command_line(
    program: &str,
    args: &[String],
    env: &HashMap<String, String>,
) -> (Option<Vec<u16>>, Vec<u16>) {
    let resolved_prog =
        if Path::new(program).is_absolute() || program.contains('\\') || program.contains('/') {
            if Path::new(program).is_file() {
                Some(program.to_string())
            } else {
                None
            }
        } else {
            find_in_path(program, env)
        };

    let effective_prog = resolved_prog.as_deref().unwrap_or(program);
    let is_batch = effective_prog.to_ascii_lowercase().ends_with(".cmd")
        || effective_prog.to_ascii_lowercase().ends_with(".bat");

    if is_batch {
        let comspec = env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("COMSPEC"))
            .map(|(_, v)| v.as_str())
            .unwrap_or(r"C:\Windows\System32\cmd.exe");
        let mut inner = quote_windows_arg(effective_prog);
        for a in args {
            inner.push(' ');
            inner.push_str(&quote_windows_arg(a));
        }
        let full = format!("\"{}\" /d /s /c \"{}\"", comspec, inner);
        return (
            Some(to_wide_nul(OsStr::new(comspec))),
            to_wide_nul(OsStr::new(&full)),
        );
    }

    let mut cmdline = quote_windows_arg(effective_prog);
    for a in args {
        cmdline.push(' ');
        cmdline.push_str(&quote_windows_arg(a));
    }
    let app_wide = resolved_prog
        .as_deref()
        .filter(|p| Path::new(p).is_file())
        .map(|p| to_wide_nul(OsStr::new(p)));
    (app_wide, to_wide_nul(OsStr::new(&cmdline)))
}

pub fn run_windows_process(mut req: OsSpawnRequest) -> ExecOutcome {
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
    let (app_name_wide, mut cmdline_wide) =
        build_command_line(&prepared.program, &prepared.args, &env_map);
    let env_block = build_environment_block(&env_map);
    let cwd_wide = to_wide_nul(req.cwd.as_os_str());

    let (stdin_read, mut stdin_write) = match create_inheritable_pipe(false) {
        Ok(p) => p,
        Err(e) => return make_spawn_error_outcome(e, started),
    };
    let (stdout_read, stdout_write) = match create_inheritable_pipe(true) {
        Ok(p) => p,
        Err(e) => return make_spawn_error_outcome(e, started),
    };
    let (stderr_read, stderr_write) = match create_inheritable_pipe(true) {
        Ok(p) => p,
        Err(e) => return make_spawn_error_outcome(e, started),
    };

    let wake_event = {
        let h = unsafe { CreateEventW(null(), 1, 0, null()) };
        if h.is_null() {
            return make_spawn_error_outcome("CreateEventW failed".to_string(), started);
        }
        Arc::new(OwnedHandle(h))
    };

    let inherited_handles = [stdin_read.0, stdout_write.0, stderr_write.0];
    let mut attr_list = match ProcAttrList::with_handles(&inherited_handles) {
        Ok(l) => l,
        Err(e) => return make_spawn_error_outcome(e, started),
    };

    let job = match create_kill_on_close_job() {
        Ok(j) => Arc::new(j),
        Err(e) => return make_spawn_error_outcome(e, started),
    };

    let mut si: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = stdin_read.0;
    si.StartupInfo.hStdOutput = stdout_write.0;
    si.StartupInfo.hStdError = stderr_write.0;
    si.lpAttributeList = attr_list.as_mut_ptr();

    let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreateProcessW(
            app_name_wide.as_ref().map_or(null(), |v| v.as_ptr()),
            cmdline_wide.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_SUSPENDED
                | CREATE_NO_WINDOW
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            env_block.as_ptr() as *const c_void,
            cwd_wide.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        )
    };

    drop(stdin_read);
    drop(stdout_write);
    drop(stderr_write);

    if created == 0 {
        let os_err = unsafe { GetLastError() };
        let _ = consume_captured_cwd(prepared.cwd_capture_file);
        return make_spawn_error_outcome(
            format!(
                "CreateProcessW failed for '{}': OS error {}",
                prepared.program, os_err
            ),
            started,
        );
    }

    let proc_handle = OwnedHandle(pi.hProcess);
    let thread_handle = OwnedHandle(pi.hThread);
    let pid = pi.dwProcessId;

    if unsafe { AssignProcessToJobObject(job.0, proc_handle.0) } == 0 {
        unsafe {
            TerminateProcess(proc_handle.0, 1);
        }
        let _ = consume_captured_cwd(prepared.cwd_capture_file);
        return make_spawn_error_outcome(
            format!("AssignProcessToJobObject failed: {}", unsafe {
                GetLastError()
            }),
            started,
        );
    }

    let job_for_cancel = Arc::clone(&job);
    let wake_for_cancel = Arc::clone(&wake_event);
    req.cancel.on_cancel(move || unsafe {
        TerminateJobObject(job_for_cancel.raw(), 130);
        SetEvent(wake_for_cancel.raw());
    });

    if unsafe { ResumeThread(thread_handle.0) } == u32::MAX {
        unsafe {
            TerminateJobObject(job.0, 1);
        }
        let _ = consume_captured_cwd(prepared.cwd_capture_file);
        return make_spawn_error_outcome("ResumeThread failed".to_string(), started);
    }
    drop(thread_handle);

    if let Some(cb) = req.on_started.take() {
        cb(pid);
    }

    if let Some(stdin_bytes) = req.stdin_data.take() {
        let stdin_h = OwnedHandle(stdin_write.0);
        stdin_write.0 = null_mut();
        let pipe_guard = PipeThreadGuard::acquire();
        thread::spawn(move || {
            let _guard = pipe_guard;
            let h = stdin_h.raw();
            let mut offset = 0usize;
            while offset < stdin_bytes.len() {
                let mut written: u32 = 0;
                let chunk = &stdin_bytes[offset..];
                let to_write = chunk.len().min(64 * 1024) as u32;
                let ok =
                    unsafe { WriteFile(h, chunk.as_ptr(), to_write, &mut written, null_mut()) };
                if ok == 0 || written == 0 {
                    break;
                }
                offset += written as usize;
            }
        });
    } else {
        drop(stdin_write);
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

    {
        let streams_out = Arc::clone(&streams);
        let limit_flag = Arc::clone(&limit_exceeded_flag);
        let wake_limit = Arc::clone(&wake_event);
        let pipe_guard = PipeThreadGuard::acquire();
        thread::spawn(move || {
            let _guard = pipe_guard;
            let h = stdout_read.raw();
            let mut buf = [0u8; 16 * 1024];
            loop {
                let mut read_n: u32 = 0;
                let ok = unsafe {
                    ReadFile(
                        h,
                        buf.as_mut_ptr(),
                        buf.len() as u32,
                        &mut read_n,
                        null_mut(),
                    )
                };
                if ok == 0 || read_n == 0 {
                    break;
                }
                let exceeded = streams_out.push_stdout(&buf[..read_n as usize]);
                if exceeded && kill_on_limit && !limit_flag.swap(true, Ordering::AcqRel) {
                    unsafe {
                        SetEvent(wake_limit.raw());
                    }
                }
            }
            streams_out.mark_reader_done();
        });
    }

    {
        let streams_err = Arc::clone(&streams);
        let limit_flag = Arc::clone(&limit_exceeded_flag);
        let wake_limit = Arc::clone(&wake_event);
        let pipe_guard = PipeThreadGuard::acquire();
        thread::spawn(move || {
            let _guard = pipe_guard;
            let h = stderr_read.raw();
            let mut buf = [0u8; 16 * 1024];
            loop {
                let mut read_n: u32 = 0;
                let ok = unsafe {
                    ReadFile(
                        h,
                        buf.as_mut_ptr(),
                        buf.len() as u32,
                        &mut read_n,
                        null_mut(),
                    )
                };
                if ok == 0 || read_n == 0 {
                    break;
                }
                let exceeded = streams_err.push_stderr(&buf[..read_n as usize]);
                if exceeded && kill_on_limit && !limit_flag.swap(true, Ordering::AcqRel) {
                    unsafe {
                        SetEvent(wake_limit.raw());
                    }
                }
            }
            streams_err.mark_reader_done();
        });
    }

    let deadline = req.timeout.map(|d| started + d);
    let mut timed_out = false;
    let mut output_killed = false;
    let mut last_progress = started;
    let wait_handles = [proc_handle.0, wake_event.0];

    loop {
        let slice_ms: u32 = match deadline {
            Some(dl) => {
                let now = Instant::now();
                if now >= dl {
                    timed_out = true;
                    unsafe {
                        TerminateJobObject(job.0, 124);
                    }
                    break;
                }
                (dl - now).as_millis().min(1_000) as u32
            }
            None => 1_000,
        };

        let rc = unsafe { WaitForMultipleObjects(2, wait_handles.as_ptr(), 0, slice_ms) };
        if rc == WAIT_OBJECT_0 {
            break;
        }
        if rc == WAIT_OBJECT_0 + 1 {
            if req.cancel.is_cancelled() {
                unsafe {
                    TerminateJobObject(job.0, 130);
                }
                break;
            }
            if limit_exceeded_flag.load(Ordering::Acquire) {
                output_killed = true;
                unsafe {
                    TerminateJobObject(job.0, 125);
                }
                break;
            }
        }
        if rc == WAIT_TIMEOUT_WIN32 {
            if let Some(cb) = &req.on_progress {
                if started.elapsed() >= Duration::from_secs(2)
                    && last_progress.elapsed() >= Duration::from_secs(1)
                {
                    last_progress = Instant::now();
                    cb(streams.snapshot(started.elapsed().as_millis() as u64, Some(pid)));
                }
            }
            continue;
        }
        break;
    }

    let cancelled = req.cancel.is_cancelled();
    let promoted = req.promote.is_promoted();
    let should_kill_descendants = req.kill_descendants_on_exit && !promoted;
    if should_kill_descendants || timed_out || cancelled || output_killed {
        unsafe {
            TerminateJobObject(job.0, 1);
        }
    }

    let drain_budget = if promoted && !cancelled && !timed_out && !output_killed {
        Duration::from_secs(3600)
    } else {
        Duration::from_millis(req.orphan_drain_ms)
    };
    let drained_cleanly = streams.wait_readers(drain_budget);
    if !drained_cleanly {
        // Orphaned background child inside the job still holds stdout/stderr open.
        // Closing/terminating the job releases inherited handles immediately; even if an
        // external service escaped the job, we proceed immediately without blocking.
        drop(job);
        let _ = streams.wait_readers(Duration::from_millis(15));
    } else {
        drop(job);
    }

    let mut raw_exit: u32 = 0;
    unsafe {
        GetExitCodeProcess(proc_handle.0, &mut raw_exit);
    }
    let exit_code = Some(raw_exit as i32);

    let stdout_out = streams.stdout.lock().finish();
    let stderr_out = streams.stderr.lock().finish();
    let resolved_cwd = if !timed_out && !cancelled && raw_exit == 0 {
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
        signal: None,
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
