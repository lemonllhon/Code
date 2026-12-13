use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use execd_protocol::{
    CommandSpec, EnvBase, EnvOverlay, ExecEngineKind, ExecOutcome, ExecStatus, OutputLimitSpec,
    StreamOutcome, DEFAULT_ORPHAN_DRAIN_MS,
};
use parking_lot::{Condvar, Mutex};

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod win;

pub const DEFAULT_MAX_INLINE_BYTES: usize = 30_000;
pub const TAIL_PREVIEW_BYTES: usize = 4_096;
const MAX_CR_LINE_BUF_BYTES: usize = 65_536;

static ACTIVE_PIPE_THREADS: AtomicU32 = AtomicU32::new(0);

pub(crate) struct PipeThreadGuard;

impl PipeThreadGuard {
    pub(crate) fn acquire() -> Self {
        ACTIVE_PIPE_THREADS.fetch_add(1, Ordering::AcqRel);
        Self
    }
}

impl Drop for PipeThreadGuard {
    fn drop(&mut self) {
        ACTIVE_PIPE_THREADS.fetch_sub(1, Ordering::AcqRel);
    }
}

/// 返回仍在阻塞读写子进程管道的后台 OS 线程数（含已结算命令遗留的孤儿孙进程持管读线程）。
pub fn active_pipe_thread_count() -> u32 {
    ACTIVE_PIPE_THREADS.load(Ordering::Acquire)
}

pub type ProgressCallback = Box<dyn Fn(ProgressSnapshot) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct ProgressSnapshot {
    pub elapsed_ms: u64,
    pub pid: Option<u32>,
    pub stdout_bytes: u64,
    pub stderr_bytes: u64,
    pub stdout_tail: String,
    pub stderr_tail: String,
}

#[derive(Clone, Default)]
pub struct CancelToken {
    inner: Arc<CancelInner>,
}

struct CancelInner {
    cancelled: AtomicBool,
    hooks: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
}

impl Default for CancelInner {
    fn default() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            hooks: Mutex::new(Vec::new()),
        }
    }
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::Acquire)
    }

    pub fn cancel(&self) {
        if !self.inner.cancelled.swap(true, Ordering::AcqRel) {
            let hooks: Vec<Box<dyn FnOnce() + Send>> = {
                let mut guard = self.inner.hooks.lock();
                std::mem::take(&mut *guard)
            };
            for hook in hooks {
                hook();
            }
        }
    }

    pub fn on_cancel<F: FnOnce() + Send + 'static>(&self, hook: F) {
        if self.is_cancelled() {
            hook();
            return;
        }
        let mut guard = self.inner.hooks.lock();
        if self.is_cancelled() {
            drop(guard);
            hook();
        } else {
            guard.push(Box::new(hook));
        }
    }
}

#[derive(Clone, Default)]
pub struct PromoteToken {
    inner: Arc<CancelInner>,
}

impl PromoteToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_promoted(&self) -> bool {
        self.inner.cancelled.load(Ordering::Acquire)
    }

    pub fn promote(&self) {
        if !self.inner.cancelled.swap(true, Ordering::AcqRel) {
            let hooks: Vec<Box<dyn FnOnce() + Send>> = {
                let mut guard = self.inner.hooks.lock();
                std::mem::take(&mut *guard)
            };
            for hook in hooks {
                hook();
            }
        }
    }

    pub fn on_promote<F: FnOnce() + Send + 'static>(&self, hook: F) {
        if self.is_promoted() {
            hook();
            return;
        }
        let mut guard = self.inner.hooks.lock();
        if self.is_promoted() {
            drop(guard);
            hook();
        } else {
            guard.push(Box::new(hook));
        }
    }
}

pub struct OsSpawnRequest {
    pub command: CommandSpec,
    pub cwd: PathBuf,
    pub env: Option<EnvOverlay>,
    pub stdin_data: Option<Vec<u8>>,
    pub timeout: Option<Duration>,
    pub output_limit: OutputLimitSpec,
    pub orphan_drain_ms: u64,
    pub kill_descendants_on_exit: bool,
    pub cancel: CancelToken,
    pub promote: PromoteToken,
    pub on_started: Option<Box<dyn FnOnce(u32) + Send>>,
    pub on_progress: Option<ProgressCallback>,
}

impl OsSpawnRequest {
    pub fn simple(command: CommandSpec, cwd: PathBuf) -> Self {
        Self {
            command,
            cwd,
            env: None,
            stdin_data: None,
            timeout: Some(Duration::from_secs(60)),
            output_limit: OutputLimitSpec::default(),
            orphan_drain_ms: DEFAULT_ORPHAN_DRAIN_MS,
            kill_descendants_on_exit: false,
            cancel: CancelToken::new(),
            promote: PromoteToken::new(),
            on_started: None,
            on_progress: None,
        }
    }
}

pub struct StreamCollector {
    inline_buf: Vec<u8>,
    tail_buf: Vec<u8>,
    max_inline: usize,
    total_bytes: u64,
    raw_input_bytes: u64,
    truncated: bool,
    always_persist: bool,
    persisted_file_created: bool,
    persisted_file: Option<File>,
    persisted_file_failed: bool,
    persisted_path: Option<String>,
    persisted_bytes: u64,
    max_persisted: Option<u64>,
    limit_exceeded: bool,
    compact_progress_cr: bool,
    cr_line_buf: Vec<u8>,
    cr_pending: bool,
}

impl StreamCollector {
    pub fn new(
        max_inline: usize,
        persisted_path: Option<String>,
        max_persisted: Option<u64>,
    ) -> Self {
        Self {
            inline_buf: Vec::with_capacity(max_inline.min(16_384)),
            tail_buf: Vec::with_capacity(TAIL_PREVIEW_BYTES),
            max_inline,
            total_bytes: 0,
            raw_input_bytes: 0,
            truncated: false,
            always_persist: false,
            persisted_file_created: false,
            persisted_file: None,
            persisted_file_failed: false,
            persisted_path,
            persisted_bytes: 0,
            max_persisted,
            limit_exceeded: false,
            compact_progress_cr: false,
            cr_line_buf: Vec::new(),
            cr_pending: false,
        }
    }

    pub fn with_cr_compaction(mut self, enabled: bool) -> Self {
        self.compact_progress_cr = enabled;
        self
    }

    fn ensure_persisted_file_open(&mut self) -> bool {
        if self.persisted_file.is_some() {
            return true;
        }
        if self.persisted_file_failed {
            return false;
        }
        if let Some(p) = &self.persisted_path {
            if let Some(parent) = Path::new(p).parent() {
                let _ = fs::create_dir_all(parent);
            }
            match File::create(p) {
                Ok(f) => {
                    self.persisted_file = Some(f);
                    self.persisted_file_created = true;
                    return true;
                }
                Err(_) => {
                    self.persisted_file_failed = true;
                }
            }
        } else {
            self.persisted_file_failed = true;
        }
        false
    }

    fn write_persisted_slice(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        if let Some(file) = self.persisted_file.as_mut() {
            let allowed = match self.max_persisted {
                Some(limit) => {
                    let rem = limit.saturating_sub(self.persisted_bytes) as usize;
                    if data.len() > rem {
                        self.limit_exceeded = true;
                    }
                    rem.min(data.len())
                }
                None => data.len(),
            };
            if allowed > 0 && file.write_all(&data[..allowed]).is_ok() {
                self.persisted_bytes += allowed as u64;
                if self.always_persist {
                    let _ = file.flush();
                }
            }
        }
    }

    /// 原因：前台 auto_on_timeout 命令超时晋升后台后，TaskOutput 与 readBackgroundBashOutput 需直接读取实时落盘文件；
    /// 修复依据：仅在真正触发后台晋升时才创建日志文件并刷入已缓存的 inline_buf，常态前台短命令保持零磁盘 IO。
    pub fn promote_to_persisted(&mut self) {
        if self.always_persist {
            return;
        }
        self.always_persist = true;
        let was_open = self.persisted_file.is_some();
        if !was_open && self.ensure_persisted_file_open() {
            let initial = self.inline_buf.clone();
            self.write_persisted_slice(&initial);
            if let Some(file) = self.persisted_file.as_mut() {
                let _ = file.flush();
            }
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> bool {
        if chunk.is_empty() {
            return false;
        }
        self.raw_input_bytes += chunk.len() as u64;
        if !self.compact_progress_cr {
            return self.push_raw(chunk);
        }

        for &b in chunk {
            if self.cr_pending {
                if b == b'\n' {
                    self.cr_line_buf.push(b'\r');
                    self.cr_line_buf.push(b'\n');
                    self.cr_pending = false;
                    self.flush_cr_line_buf();
                } else if b == b'\r' {
                    // Consecutive '\r' -> stay pending
                } else {
                    // Bare '\r' followed by non-LF byte -> progress bar overwrite of current line
                    self.cr_line_buf.clear();
                    self.cr_line_buf.push(b);
                    self.cr_pending = false;
                }
            } else if b == b'\r' {
                self.cr_pending = true;
            } else if b == b'\n' {
                self.cr_line_buf.push(b'\n');
                self.flush_cr_line_buf();
            } else {
                self.cr_line_buf.push(b);
                if self.cr_line_buf.len() >= MAX_CR_LINE_BUF_BYTES {
                    self.flush_cr_line_buf();
                }
            }
        }

        if let Some(limit) = self.max_persisted {
            if self.raw_input_bytes > limit.saturating_mul(8) {
                self.limit_exceeded = true;
            }
        }
        self.limit_exceeded
    }

    fn flush_cr_line_buf(&mut self) {
        if self.cr_line_buf.is_empty() {
            return;
        }
        let line = std::mem::take(&mut self.cr_line_buf);
        self.push_raw(&line);
    }

    fn push_raw(&mut self, chunk: &[u8]) -> bool {
        if chunk.is_empty() {
            return false;
        }
        self.total_bytes += chunk.len() as u64;

        let was_persisting = self.persisted_file.is_some();
        let mut overflow_slice: &[u8] = &[];
        if self.inline_buf.len() < self.max_inline {
            let rem = self.max_inline - self.inline_buf.len();
            let take = rem.min(chunk.len());
            self.inline_buf.extend_from_slice(&chunk[..take]);
            if take < chunk.len() {
                self.truncated = true;
                overflow_slice = &chunk[take..];
            }
        } else {
            self.truncated = true;
            overflow_slice = chunk;
        }

        if chunk.len() >= TAIL_PREVIEW_BYTES {
            self.tail_buf.clear();
            self.tail_buf
                .extend_from_slice(&chunk[chunk.len() - TAIL_PREVIEW_BYTES..]);
        } else {
            let overflow = (self.tail_buf.len() + chunk.len()).saturating_sub(TAIL_PREVIEW_BYTES);
            if overflow > 0 {
                self.tail_buf.drain(..overflow);
            }
            self.tail_buf.extend_from_slice(chunk);
        }

        // Lazy spill: touch disk only when output exceeds max_inline OR task was promoted to background.
        if was_persisting {
            self.write_persisted_slice(chunk);
        } else if (self.truncated || self.always_persist) && self.ensure_persisted_file_open() {
            let initial = self.inline_buf.clone();
            self.write_persisted_slice(&initial);
            self.write_persisted_slice(overflow_slice);
        }

        if let Some(limit) = self.max_persisted {
            if self.total_bytes > limit {
                self.limit_exceeded = true;
            }
        }

        self.limit_exceeded
    }

    pub fn total_bytes(&self) -> u64 {
        self.total_bytes + self.cr_line_buf.len() as u64
    }

    pub fn tail_string(&self) -> String {
        if self.cr_line_buf.is_empty() {
            return decode_smart_bytes(&self.tail_buf);
        }
        let mut combined = Vec::with_capacity(
            (self.tail_buf.len() + self.cr_line_buf.len()).min(TAIL_PREVIEW_BYTES),
        );
        let total = self.tail_buf.len() + self.cr_line_buf.len();
        if self.cr_line_buf.len() >= TAIL_PREVIEW_BYTES {
            combined.extend_from_slice(
                &self.cr_line_buf[self.cr_line_buf.len() - TAIL_PREVIEW_BYTES..],
            );
        } else {
            let drop_from_tail = total.saturating_sub(TAIL_PREVIEW_BYTES);
            if drop_from_tail < self.tail_buf.len() {
                combined.extend_from_slice(&self.tail_buf[drop_from_tail..]);
            }
            combined.extend_from_slice(&self.cr_line_buf);
        }
        decode_smart_bytes(&combined)
    }

    pub fn finish(&mut self) -> StreamOutcome {
        if self.compact_progress_cr {
            self.cr_pending = false;
            self.flush_cr_line_buf();
        }
        if let Some(mut f) = self.persisted_file.take() {
            let _ = f.flush();
        }
        let text = decode_truncated_utf8_safe(&self.inline_buf, self.truncated);
        let expose_artifact = (self.truncated && self.persisted_bytes > 0)
            || (self.always_persist && self.persisted_file_created);
        let artifact_path = if expose_artifact {
            self.persisted_path.clone()
        } else {
            None
        };
        let artifact_bytes = artifact_path.as_ref().map(|_| self.persisted_bytes);
        StreamOutcome {
            text,
            bytes: self.total_bytes,
            truncated: self.truncated,
            artifact_path,
            artifact_bytes,
        }
    }
}

pub struct SharedStreams {
    pub stdout: Mutex<StreamCollector>,
    pub stderr: Mutex<StreamCollector>,
    merge_stderr: bool,
    done_lock: Mutex<u8>,
    done_cv: Condvar,
}

impl SharedStreams {
    pub fn new(limit: &OutputLimitSpec) -> Arc<Self> {
        let max_inline = limit.max_inline_bytes.unwrap_or(DEFAULT_MAX_INLINE_BYTES);
        let merge_stderr = limit.merge_stderr_into_stdout;
        let compact_cr = limit.compact_progress_cr;
        Arc::new(Self {
            stdout: Mutex::new(
                StreamCollector::new(
                    max_inline,
                    limit.persisted_stdout_path.clone(),
                    limit.max_persisted_bytes,
                )
                .with_cr_compaction(compact_cr),
            ),
            stderr: Mutex::new(
                StreamCollector::new(
                    max_inline,
                    if merge_stderr {
                        None
                    } else {
                        limit.persisted_stderr_path.clone()
                    },
                    limit.max_persisted_bytes,
                )
                .with_cr_compaction(compact_cr),
            ),
            merge_stderr,
            done_lock: Mutex::new(0),
            done_cv: Condvar::new(),
        })
    }

    pub fn push_stdout(&self, chunk: &[u8]) -> bool {
        self.stdout.lock().push(chunk)
    }

    pub fn push_stderr(&self, chunk: &[u8]) -> bool {
        if self.merge_stderr {
            self.stdout.lock().push(chunk)
        } else {
            self.stderr.lock().push(chunk)
        }
    }

    pub fn promote_to_persisted(&self) {
        self.stdout.lock().promote_to_persisted();
        if !self.merge_stderr {
            self.stderr.lock().promote_to_persisted();
        }
    }

    pub fn mark_reader_done(&self) {
        let mut count = self.done_lock.lock();
        *count += 1;
        if *count >= 2 {
            self.done_cv.notify_all();
        }
    }

    pub fn wait_readers(&self, timeout: Duration) -> bool {
        let mut count = self.done_lock.lock();
        let deadline = Instant::now() + timeout;
        while *count < 2 {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            let res = self.done_cv.wait_for(&mut count, deadline - now);
            if res.timed_out() && *count < 2 {
                return false;
            }
        }
        true
    }

    pub fn snapshot(&self, elapsed_ms: u64, pid: Option<u32>) -> ProgressSnapshot {
        let out = self.stdout.lock();
        let err = self.stderr.lock();
        ProgressSnapshot {
            elapsed_ms,
            pid,
            stdout_bytes: out.total_bytes(),
            stderr_bytes: err.total_bytes(),
            stdout_tail: out.tail_string(),
            stderr_tail: err.tail_string(),
        }
    }
}

pub fn decode_smart_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.len() >= 4
        && bytes
            .as_chunks::<2>()
            .0
            .iter()
            .take(16)
            .filter(|c| c[1] == 0)
            .count()
            >= 6
    {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(bytes);
        return cow.into_owned();
    }
    #[cfg(windows)]
    {
        // 原因：Windows Git Bash (UTF-8) 在同一管道内调用 cmd.exe / mklink / taskkill (CP936/GBK) 时会产生混合字节流；
        // \n (0x0A) 绝不出现在 UTF-8 或 GB18030 多字节序列内部，按行分别判定可避免整段流降级导致 UTF-8 中文乱码。
        let mut out = String::with_capacity(bytes.len());
        for line in bytes.split_inclusive(|&b| b == b'\n') {
            if let Ok(utf8_line) = std::str::from_utf8(line) {
                out.push_str(utf8_line);
            } else {
                let (cow, _, _) = encoding_rs::GB18030.decode(line);
                out.push_str(&cow);
            }
        }
        out
    }
    #[cfg(not(windows))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

fn decode_truncated_utf8_safe(bytes: &[u8], was_truncated: bool) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let slice = if was_truncated {
        match std::str::from_utf8(bytes) {
            Ok(s) => return s.to_string(),
            Err(e) if e.error_len().is_none() => &bytes[..e.valid_up_to()],
            Err(_) => bytes,
        }
    } else {
        bytes
    };
    decode_smart_bytes(slice)
}

pub fn build_merged_env(overlay: Option<&EnvOverlay>) -> HashMap<String, String> {
    let mut map: HashMap<String, String> = match overlay.map(|o| o.base).unwrap_or_default() {
        EnvBase::Inherit => std::env::vars().collect(),
        EnvBase::Empty => HashMap::new(),
    };
    if let Some(ov) = overlay {
        for key in &ov.unset {
            #[cfg(windows)]
            {
                let upper = key.to_ascii_uppercase();
                map.retain(|k, _| k.to_ascii_uppercase() != upper);
            }
            #[cfg(not(windows))]
            {
                map.remove(key);
            }
        }
        for (k, v) in &ov.set {
            #[cfg(windows)]
            {
                let upper = k.to_ascii_uppercase();
                map.retain(|existing, _| existing.to_ascii_uppercase() != upper);
            }
            map.insert(k.clone(), v.clone());
        }
    }
    map
}

pub struct PreparedArgv {
    pub program: String,
    pub args: Vec<String>,
    pub cwd_capture_file: Option<PathBuf>,
}

pub fn prepare_command_argv(spec: &CommandSpec, env: &HashMap<String, String>) -> PreparedArgv {
    match spec {
        CommandSpec::Argv { file, args } => PreparedArgv {
            program: file.clone(),
            args: args.clone(),
            cwd_capture_file: None,
        },
        CommandSpec::Shell {
            command,
            shell_program,
            shell_dialect,
            capture_cwd,
            external_prelude,
            login_shell,
        } => {
            let effective_command =
                match external_prelude.as_deref().filter(|s| !s.trim().is_empty()) {
                    Some(prelude) => format!("{}\n{}", prelude, command),
                    None => command.clone(),
                };
            resolve_shell_invocation(
                &effective_command,
                shell_program.as_deref(),
                shell_dialect.as_deref(),
                *capture_cwd,
                *login_shell,
                env,
            )
        }
    }
}

fn resolve_shell_invocation(
    command: &str,
    explicit_shell: Option<&str>,
    dialect: Option<&str>,
    capture_cwd: bool,
    login_shell: bool,
    env: &HashMap<String, String>,
) -> PreparedArgv {
    #[cfg(windows)]
    {
        if let Some(sh) = explicit_shell.filter(|s| !s.trim().is_empty()) {
            let low = sh.to_ascii_lowercase();
            let d = dialect.unwrap_or("");
            if low.contains("bash") || low.contains("sh.exe") || d == "git-bash" || d == "posix" {
                return wrap_posix_shell(sh, command, capture_cwd, true, login_shell);
            }
            if low.contains("pwsh") || low.contains("powershell") || d == "powershell" {
                return wrap_powershell(sh, command, capture_cwd);
            }
            return PreparedArgv {
                program: sh.to_string(),
                args: vec!["/d".into(), "/s".into(), "/c".into(), command.to_string()],
                cwd_capture_file: None,
            };
        }
        if let Some(git_bash) = find_windows_git_bash(env) {
            return wrap_posix_shell(&git_bash, command, capture_cwd, true, login_shell);
        }
        let pwsh = find_in_path("pwsh.exe", env).unwrap_or_else(|| "powershell.exe".to_string());
        wrap_powershell(&pwsh, command, capture_cwd)
    }
    #[cfg(unix)]
    {
        let _ = dialect;
        let sh = explicit_shell
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                env.get("SHELL")
                    .filter(|s| s.ends_with("/bash") || s.ends_with("/zsh") || s.ends_with("/sh"))
                    .cloned()
            })
            .unwrap_or_else(|| {
                if Path::new("/bin/bash").exists() {
                    "/bin/bash".to_string()
                } else {
                    "/bin/sh".to_string()
                }
            });
        wrap_posix_shell(&sh, command, capture_cwd, false, login_shell)
    }
}

fn wrap_posix_shell(
    shell_path: &str,
    command: &str,
    capture_cwd: bool,
    is_windows_git_bash: bool,
    login_shell: bool,
) -> PreparedArgv {
    let make_args = |script: String| -> Vec<String> {
        if login_shell {
            vec!["-l".to_string(), "-c".to_string(), script]
        } else {
            vec!["-c".to_string(), script]
        }
    };
    if !capture_cwd {
        return PreparedArgv {
            program: shell_path.to_string(),
            args: make_args(command.to_string()),
            cwd_capture_file: None,
        };
    }
    let tmp = temp_cwd_file_path();
    let posix_tmp = if is_windows_git_bash {
        tmp.to_string_lossy().replace('\\', "/")
    } else {
        tmp.to_string_lossy().into_owned()
    };
    let escaped = posix_tmp.replace('\'', "'\\''");
    // 原因：旧实现未校验退出码 0 且在 Windows Git Bash 下使用 `pwd -P`，导致 cd /tmp 等 MSYS 虚拟挂载目录无法还原为真实 Windows 路径；
    // 修复依据：仅在 `$ec -eq 0` 时写回 cwd，并在 Git Bash 下优先使用内置 `pwd -P -W` 输出真实宿主路径。
    let pwd_expr = if is_windows_git_bash {
        format!(
            "pwd -P -W > '{0}' 2>/dev/null || pwd -P > '{0}' 2>/dev/null || true",
            escaped
        )
    } else {
        format!("pwd -P > '{}' 2>/dev/null || true", escaped)
    };
    let wrapped = format!(
        "__lcode_cwd_trap() {{ local ec=$?; if [ \"$ec\" -eq 0 ]; then {}; fi; return $ec; }}; trap __lcode_cwd_trap EXIT;\n{}",
        pwd_expr, command
    );
    PreparedArgv {
        program: shell_path.to_string(),
        args: make_args(wrapped),
        cwd_capture_file: Some(tmp),
    }
}

#[cfg(windows)]
fn wrap_powershell(shell_path: &str, command: &str, capture_cwd: bool) -> PreparedArgv {
    if !capture_cwd {
        return PreparedArgv {
            program: shell_path.to_string(),
            args: vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-Command".into(),
                command.to_string(),
            ],
            cwd_capture_file: None,
        };
    }
    let tmp = temp_cwd_file_path();
    let escaped = tmp.to_string_lossy().replace('\'', "''");
    let wrapped = format!(
        "try {{ {}\n }} finally {{ (Get-Location).ProviderPath | Out-File -LiteralPath '{}' -Encoding utf8 -NoNewline }}",
        command, escaped
    );
    PreparedArgv {
        program: shell_path.to_string(),
        args: vec![
            "-NoLogo".into(),
            "-NoProfile".into(),
            "-NonInteractive".into(),
            "-Command".into(),
            wrapped,
        ],
        cwd_capture_file: Some(tmp),
    }
}

fn temp_cwd_file_path() -> PathBuf {
    use std::sync::atomic::AtomicU64;
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("lcode-execd-cwd-{}-{}.tmp", std::process::id(), n))
}

pub fn consume_captured_cwd(file: Option<PathBuf>) -> Option<String> {
    let path = file?;
    let raw = fs::read_to_string(&path).ok();
    let _ = fs::remove_file(&path);
    let trimmed = raw?.trim().trim_start_matches('\u{feff}').to_string();
    if trimmed.is_empty() {
        return None;
    }
    #[cfg(windows)]
    {
        if let Some(converted) = git_bash_path_to_windows(&trimmed) {
            return Some(converted);
        }
    }
    Some(trimmed)
}

#[cfg(windows)]
fn git_bash_path_to_windows(p: &str) -> Option<String> {
    let bytes = p.as_bytes();
    if bytes.len() >= 2
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && (bytes.len() == 2 || bytes[2] == b'/')
    {
        let drive = (bytes[1] as char).to_ascii_uppercase();
        let rest = if bytes.len() > 2 {
            p[2..].replace('/', "\\")
        } else {
            "\\".to_string()
        };
        return Some(format!("{}:{}", drive, rest));
    }
    None
}

#[cfg(windows)]
fn find_windows_git_bash(env: &HashMap<String, String>) -> Option<String> {
    for fixed in [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
        r"D:\Git\bin\bash.exe",
    ] {
        if Path::new(fixed).is_file() {
            return Some(fixed.to_string());
        }
    }
    if let Some(git_exe) = find_in_path("git.exe", env) {
        let p = Path::new(&git_exe);
        if let Some(parent) = p.parent().and_then(|d| d.parent()) {
            let candidate = parent.join("bin").join("bash.exe");
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    None
}

pub fn find_in_path(binary: &str, env: &HashMap<String, String>) -> Option<String> {
    let path_val = env
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(_, v)| v.as_str())?;
    let sep = if cfg!(windows) { ';' } else { ':' };
    for dir in path_val.split(sep).filter(|s| !s.is_empty()) {
        let candidate = Path::new(dir).join(binary);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
        #[cfg(windows)]
        if !binary.contains('.') {
            for ext in [".exe", ".cmd", ".bat"] {
                let with_ext = Path::new(dir).join(format!("{}{}", binary, ext));
                if with_ext.is_file() {
                    return Some(with_ext.to_string_lossy().into_owned());
                }
            }
        }
    }
    None
}

pub fn run_external_process(req: OsSpawnRequest) -> ExecOutcome {
    #[cfg(windows)]
    {
        win::run_windows_process(req)
    }
    #[cfg(unix)]
    {
        unix::run_unix_process(req)
    }
}

pub fn make_spawn_error_outcome(msg: String, started: Instant) -> ExecOutcome {
    ExecOutcome {
        status: ExecStatus::SpawnError,
        exit_code: None,
        signal: None,
        stdout: StreamOutcome {
            text: String::new(),
            bytes: 0,
            truncated: false,
            artifact_path: None,
            artifact_bytes: None,
        },
        stderr: StreamOutcome {
            text: msg.clone(),
            bytes: msg.len() as u64,
            truncated: false,
            artifact_path: None,
            artifact_bytes: None,
        },
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out: false,
        cancelled: false,
        pid: None,
        resolved_cwd: None,
        engine: ExecEngineKind::External,
        error_type: Some("spawn_error".to_string()),
        error_message: Some(msg),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_echo_and_exit_code() {
        let cwd = std::env::temp_dir();
        let req = OsSpawnRequest::simple(
            CommandSpec::Shell {
                command: "echo hello_execd && exit 7".to_string(),
                shell_program: None,
                shell_dialect: None,
                capture_cwd: false,
                external_prelude: None,
                login_shell: false,
            },
            cwd,
        );
        let out = run_external_process(req);
        assert_eq!(out.exit_code, Some(7));
        assert!(out.stdout.text.contains("hello_execd"));
    }

    #[test]
    fn orphan_grandchild_holding_stdout_does_not_hang() {
        let python = if cfg!(windows) { "python" } else { "python3" };
        let env = build_merged_env(None);
        if find_in_path(python, &env).is_none() {
            return;
        }
        let script = "import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(25)']); sys.stdout.write('READY_FAST\\n'); sys.stdout.flush()";
        let started = Instant::now();
        let mut req = OsSpawnRequest::simple(
            CommandSpec::Argv {
                file: python.to_string(),
                args: vec!["-c".to_string(), script.to_string()],
            },
            std::env::temp_dir(),
        );
        req.timeout = Some(Duration::from_secs(10));
        let out = run_external_process(req);
        let elapsed = started.elapsed();
        assert_eq!(out.status, ExecStatus::Completed);
        assert!(
            out.stdout.text.contains("READY_FAST"),
            "got: {:?}",
            out.stdout.text
        );
        assert!(
            elapsed < Duration::from_millis(2_500),
            "expected fast orphan drain (<2.5s), took {:?}",
            elapsed
        );
    }

    #[test]
    fn cancellation_kills_process_tree_immediately() {
        let cancel = CancelToken::new();
        let cancel_clone = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            cancel_clone.cancel();
        });
        let started = Instant::now();
        let cmd = if cfg!(windows) {
            "ping -n 30 127.0.0.1"
        } else {
            "sleep 30"
        };
        let mut req = OsSpawnRequest::simple(
            CommandSpec::Shell {
                command: cmd.to_string(),
                shell_program: None,
                shell_dialect: None,
                capture_cwd: false,
                external_prelude: None,
                login_shell: false,
            },
            std::env::temp_dir(),
        );
        req.cancel = cancel;
        let out = run_external_process(req);
        assert!(out.cancelled);
        assert_eq!(out.status, ExecStatus::Cancelled);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn stream_collector_does_not_touch_disk_unless_truncated() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lcode-execd-lazy-io-{}", std::process::id()));
        // 3. Promoted collector flushes pre-promotion inline bytes and appends post-promotion chunks without duplication
        let promoted_log = tmp_dir.join("sub3/promoted.log");
        let mut c3 = StreamCollector::new(
            32,
            Some(promoted_log.to_string_lossy().into_owned()),
            Some(1024),
        );
        c3.push(b"HEAD_");
        assert!(!promoted_log.exists());
        c3.promote_to_persisted();
        assert!(promoted_log.exists());
        assert_eq!(fs::read(&promoted_log).unwrap(), b"HEAD_");
        c3.push(b"MID_");
        c3.push(b"012345678901234567890123456789_OVERFLOW");
        let out3 = c3.finish();
        assert!(out3.truncated);
        assert_eq!(out3.artifact_path.as_deref(), promoted_log.to_str());
        assert_eq!(
            fs::read(&promoted_log).unwrap(),
            b"HEAD_MID_012345678901234567890123456789_OVERFLOW"
        );

        let _ = fs::remove_dir_all(&tmp_dir);

        // 1. Small output <= max_inline: parent dir and file MUST NOT be created on disk!
        let small_log = tmp_dir.join("sub1/small.log");
        let mut c1 = StreamCollector::new(
            64,
            Some(small_log.to_string_lossy().into_owned()),
            Some(1024),
        );
        c1.push(b"short output\n");
        let out1 = c1.finish();
        assert!(!out1.truncated);
        assert!(out1.artifact_path.is_none());
        assert!(
            !small_log.exists(),
            "lazy StreamCollector must not touch disk when not truncated"
        );

        // 2. Large output > max_inline: file IS created lazily and receives 100% of bytes from byte 0!
        let large_log = tmp_dir.join("sub2/large.log");
        let mut c2 = StreamCollector::new(
            10,
            Some(large_log.to_string_lossy().into_owned()),
            Some(1024),
        );
        c2.push(b"0123456789ABCDEF");
        c2.push(b"_TAIL");
        let out2 = c2.finish();
        assert!(out2.truncated);
        assert_eq!(out2.text, "0123456789");
        assert!(large_log.exists());
        assert_eq!(fs::read(&large_log).unwrap(), b"0123456789ABCDEF_TAIL");

        // 3. Promoted collector flushes pre-promotion inline bytes and appends post-promotion chunks without duplication
        let promoted_log = tmp_dir.join("sub3/promoted.log");
        let mut c3 = StreamCollector::new(
            32,
            Some(promoted_log.to_string_lossy().into_owned()),
            Some(1024),
        );
        c3.push(b"HEAD_");
        assert!(!promoted_log.exists());
        c3.promote_to_persisted();
        assert!(promoted_log.exists());
        assert_eq!(fs::read(&promoted_log).unwrap(), b"HEAD_");
        c3.push(b"MID_");
        c3.push(b"012345678901234567890123456789_OVERFLOW");
        let out3 = c3.finish();
        assert!(out3.truncated);
        assert_eq!(out3.artifact_path.as_deref(), promoted_log.to_str());
        assert_eq!(
            fs::read(&promoted_log).unwrap(),
            b"HEAD_MID_012345678901234567890123456789_OVERFLOW"
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn stream_collector_cr_compaction_collapses_spinners_across_chunks_while_preserving_crlf() {
        let mut col = StreamCollector::new(128, None, None).with_cr_compaction(true);
        col.push(b"Header line\r\n");
        // Split CRLF across two chunks: '\r' at end of chunk 1, '\n' at start of chunk 2
        col.push(b"Keep CRLF line\r");
        col.push(b"\n");
        // Emit 500 progress overwrite frames (> 10 KB raw bytes, which would exceed 128B cap without CR compaction!)
        for pct in 0..500 {
            let frame = format!("Downloading {}%\r", pct);
            col.push(frame.as_bytes());
        }
        col.push(b"Downloading 100% done\n");
        col.push(b"Trailing without newline\r");

        assert!(col.tail_string().contains("Trailing without newline"));
        let out = col.finish();
        assert!(
            !out.truncated,
            "compacted output fits easily inside 128B cap"
        );
        assert_eq!(
            out.text,
            "Header line\r\nKeep CRLF line\r\nDownloading 100% done\nTrailing without newline"
        );
    }

    #[cfg(windows)]
    #[test]
    fn decode_smart_bytes_preserves_mixed_utf8_and_gb18030_lines() {
        let mut mixed = Vec::new();
        mixed.extend_from_slice("=== 复制 cfworker 输入到 worktree ===\n".as_bytes());
        let (gbk_err, _, _) = encoding_rs::GB18030.encode("文件名、目录名或卷标语法不正确。\r\n");
        mixed.extend_from_slice(&gbk_err);
        mixed.extend_from_slice("=== 验证 ===\n".as_bytes());

        let decoded = decode_smart_bytes(&mixed);
        assert_eq!(
            decoded,
            "=== 复制 cfworker 输入到 worktree ===\n文件名、目录名或卷标语法不正确。\r\n=== 验证 ===\n"
        );
    }
}
