pub mod outline;
mod outline_cfamily;
mod outline_treesitter;
mod parser;
mod search;
mod sha256;
mod text;
pub mod vfs_ops;
pub mod vfs_symbol_search;

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use execd_os::{CancelToken, StreamCollector, DEFAULT_MAX_INLINE_BYTES};
use execd_protocol::{ExecEngineKind, ExecOutcome, ExecStatus, OutputLimitSpec};
use execd_vfs::{resolve_scoped_path, PathAccess, WorkspaceCache};
use globset::GlobBuilder;

use crate::parser::{
    parse_posix_script, split_top_level_chain_segments, ChainItem, ChainOp, Pipeline, RedirSpec,
    SimpleCmd,
};

#[allow(clippy::large_enum_variant)]
pub enum BuiltinAttempt {
    Executed(ExecOutcome),
    FallbackExternal,
}

pub struct HybridPrefixContinuation {
    pub cwd: PathBuf,
    pub remaining_script: String,
    pub stdout_prefix: Vec<u8>,
    pub stderr_prefix: Vec<u8>,
    pub mutated_fs: bool,
}

#[allow(clippy::large_enum_variant)]
pub enum HybridAttempt {
    Executed(ExecOutcome),
    HybridExternal(HybridPrefixContinuation),
    FallbackExternal,
}

pub enum StepResult {
    Done {
        code: i32,
        stdout: Vec<u8>,
        stderr: Vec<u8>,
    },
    Unsupported,
    Cancelled,
}

impl StepResult {
    pub fn ok(stdout: Vec<u8>) -> Self {
        Self::Done {
            code: 0,
            stdout,
            stderr: Vec::new(),
        }
    }

    pub fn with_code(code: i32, stdout: Vec<u8>) -> Self {
        Self::Done {
            code,
            stdout,
            stderr: Vec::new(),
        }
    }

    pub fn err(code: i32, msg: String) -> Self {
        Self::Done {
            code,
            stdout: Vec::new(),
            stderr: msg.into_bytes(),
        }
    }

    pub fn full(code: i32, stdout: Vec<u8>, stderr: Vec<u8>) -> Self {
        Self::Done {
            code,
            stdout,
            stderr,
        }
    }
}

pub struct BuiltinCtx {
    pub cwd: PathBuf,
    pub workspace_root: Option<PathBuf>,
    pub extra_read_roots: Vec<PathBuf>,
    pub env: HashMap<String, String>,
    pub cancel: CancelToken,
    pub has_piped_stdin: bool,
    pub dry_run: bool,
}

impl BuiltinCtx {
    pub fn child_without_stdin(&self) -> Self {
        Self {
            cwd: self.cwd.clone(),
            workspace_root: self.workspace_root.clone(),
            extra_read_roots: self.extra_read_roots.clone(),
            env: self.env.clone(),
            cancel: self.cancel.clone(),
            has_piped_stdin: false,
            dry_run: self.dry_run,
        }
    }
}

/// Attempts to parse and execute a POSIX command script in-process via verified Tier-0 builtins.
/// If ANY shell construct, command name, or flag is outside the verified capability gate,
/// returns `BuiltinAttempt::FallbackExternal` with zero side effects (pre-flight AST validation).
#[allow(clippy::too_many_arguments)]
pub fn try_execute_shell_builtin(
    script: &str,
    initial_cwd: PathBuf,
    workspace_root: Option<PathBuf>,
    env: HashMap<String, String>,
    stdin_data: Option<&[u8]>,
    output_limit: &OutputLimitSpec,
    capture_cwd: bool,
    cancel: CancelToken,
) -> BuiltinAttempt {
    try_execute_shell_builtin_with_extra_roots(
        script,
        initial_cwd,
        workspace_root,
        Vec::new(),
        env,
        stdin_data,
        output_limit,
        capture_cwd,
        cancel,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn try_execute_shell_builtin_with_extra_roots(
    script: &str,
    initial_cwd: PathBuf,
    workspace_root: Option<PathBuf>,
    extra_read_roots: Vec<PathBuf>,
    env: HashMap<String, String>,
    stdin_data: Option<&[u8]>,
    output_limit: &OutputLimitSpec,
    capture_cwd: bool,
    cancel: CancelToken,
) -> BuiltinAttempt {
    let started = Instant::now();
    let trimmed = script.trim();
    if trimmed.is_empty() {
        return BuiltinAttempt::Executed(finish_builtin_outcome(
            0,
            &[],
            &[],
            output_limit,
            if capture_cwd {
                Some(&initial_cwd)
            } else {
                None
            },
            started,
        ));
    }

    if let Some(ref root) = workspace_root {
        // 原因：会话 cwd 已被授权切到工作区外（如 profile 记忆目录）时，VFS 无监听覆盖，直接无损回退外部 Shell。
        if resolve_scoped_path(".", &initial_cwd, Some(root), PathAccess::Read).is_err() {
            return BuiltinAttempt::FallbackExternal;
        }
    }

    // Parse initial AST and pre-flight verify that EVERY command in the script is a known builtin
    // BEFORE executing any step (preventing partial execution before a mid-chain fallback!).
    let Ok(prelim_items) = parse_posix_script(trimmed) else {
        return BuiltinAttempt::FallbackExternal;
    };
    for item in &prelim_items {
        for cmd in &item.pipeline.commands {
            if let Some(first) = cmd.argv.first() {
                let Some(prog_name) = first.static_literal() else {
                    return BuiltinAttempt::FallbackExternal;
                };
                if !is_registered_builtin(prog_name) {
                    return BuiltinAttempt::FallbackExternal;
                }
            }
        }
    }
    let mut env = env;
    env.insert(
        "PWD".to_string(),
        initial_cwd.to_string_lossy().replace('\\', "/"),
    );

    let item_mutates =
        |it: &crate::parser::ChainItem, cur_env: &HashMap<String, String>, code: i32| -> bool {
            it.pipeline
                .commands
                .iter()
                .any(|c| simple_cmd_mutates_fs(c, cur_env, code))
        };

    let total_commands: usize = prelim_items
        .iter()
        .map(|it| it.pipeline.commands.len())
        .sum();
    let script_has_fs_mutation = prelim_items.iter().any(|it| item_mutates(it, &env, 0));
    if total_commands > 1 && script_has_fs_mutation {
        // 原因：多步命令链/管道包含写操作（如 mkdir -p a && cp -n ../out a/ 或 sed -i ... && rg -P ...）时，
        // 必须在第 1 步落盘前对全链所有分支做无副作用 dry_run 预检；任一步不支持或越界立即回退外部 Shell。
        let mut dry_ctx = BuiltinCtx {
            cwd: initial_cwd.clone(),
            workspace_root: workspace_root.clone(),
            extra_read_roots: extra_read_roots.clone(),
            env: env.clone(),
            cancel: cancel.clone(),
            has_piped_stdin: stdin_data.is_some(),
            dry_run: true,
        };
        for item in &prelim_items {
            if dry_ctx.cancel.is_cancelled() {
                return BuiltinAttempt::Executed(cancelled_outcome(started));
            }
            match execute_pipeline(&item.pipeline, &[], &mut dry_ctx, 0) {
                StepResult::Done { .. } => {}
                StepResult::Unsupported => return BuiltinAttempt::FallbackExternal,
                StepResult::Cancelled => {
                    return BuiltinAttempt::Executed(cancelled_outcome(started))
                }
            }
        }
    }

    let mut ctx = BuiltinCtx {
        cwd: initial_cwd,
        workspace_root,
        extra_read_roots,
        env,
        cancel,
        has_piped_stdin: stdin_data.is_some(),
        dry_run: false,
    };

    let mut acc_stdout: Vec<u8> = Vec::new();
    let mut acc_stderr: Vec<u8> = Vec::new();
    let mut last_code: i32 = 0;
    let mut executed_mutation = false;

    for (item_idx, item) in prelim_items.iter().enumerate() {
        if ctx.cancel.is_cancelled() {
            return BuiltinAttempt::Executed(cancelled_outcome(started));
        }
        if let Some(op) = item.op_before {
            match op {
                ChainOp::And if last_code != 0 => continue,
                ChainOp::Or if last_code == 0 => continue,
                _ => {}
            }
        }
        let step_stdin = if item_idx == 0 {
            stdin_data.unwrap_or(&[])
        } else {
            &[]
        };
        let step_has_mutation = item_mutates(item, &ctx.env, last_code);
        match execute_pipeline(&item.pipeline, step_stdin, &mut ctx, last_code) {
            StepResult::Done {
                code,
                stdout,
                stderr,
            } => {
                if step_has_mutation {
                    executed_mutation = true;
                }
                last_code = code;
                acc_stdout.extend_from_slice(&stdout);
                acc_stderr.extend_from_slice(&stderr);
            }
            StepResult::Unsupported => {
                if executed_mutation {
                    // Should be extremely rare; return error rather than re-running already-executed mutation
                    return BuiltinAttempt::Executed(finish_builtin_outcome(
                        2,
                        &acc_stdout,
                        b"execd: unsupported step after already-committed mutation\n",
                        output_limit,
                        None,
                        started,
                    ));
                }
                return BuiltinAttempt::FallbackExternal;
            }
            StepResult::Cancelled => {
                return BuiltinAttempt::Executed(cancelled_outcome(started));
            }
        }
    }

    let resolved_cwd = if capture_cwd && last_code == 0 {
        Some(ctx.cwd.as_path())
    } else {
        None
    };

    BuiltinAttempt::Executed(finish_builtin_outcome(
        last_code,
        &acc_stdout,
        &acc_stderr,
        output_limit,
        resolved_cwd,
        started,
    ))
}

/// Attempts full-script Tier-0 builtin execution first; if the script chains leading Tier-0
/// builtins before an external command (e.g. `cd pkg && mkdir -p dist && pnpm test` or
/// `rg -q FLAG src/cfg.ts && cargo build`), executes the verified builtin prefix in-process,
/// short-circuits the external suffix in 0 ms when POSIX `&&`/`||` eliminates it, or returns
/// `HybridAttempt::HybridExternal` with the verbatim remaining command slice and updated `cwd`.
#[allow(clippy::too_many_arguments)]
pub fn try_execute_shell_builtin_or_hybrid(
    script: &str,
    initial_cwd: PathBuf,
    workspace_root: Option<PathBuf>,
    env: HashMap<String, String>,
    stdin_data: Option<&[u8]>,
    output_limit: &OutputLimitSpec,
    capture_cwd: bool,
    allow_hybrid_prefix: bool,
    cancel: CancelToken,
) -> HybridAttempt {
    try_execute_shell_builtin_or_hybrid_with_extra_roots(
        script,
        initial_cwd,
        workspace_root,
        Vec::new(),
        env,
        stdin_data,
        output_limit,
        capture_cwd,
        allow_hybrid_prefix,
        cancel,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn try_execute_shell_builtin_or_hybrid_with_extra_roots(
    script: &str,
    initial_cwd: PathBuf,
    workspace_root: Option<PathBuf>,
    extra_read_roots: Vec<PathBuf>,
    env: HashMap<String, String>,
    stdin_data: Option<&[u8]>,
    output_limit: &OutputLimitSpec,
    capture_cwd: bool,
    allow_hybrid_prefix: bool,
    cancel: CancelToken,
) -> HybridAttempt {
    match try_execute_shell_builtin_with_extra_roots(
        script,
        initial_cwd.clone(),
        workspace_root.clone(),
        extra_read_roots.clone(),
        env.clone(),
        stdin_data,
        output_limit,
        capture_cwd,
        cancel.clone(),
    ) {
        BuiltinAttempt::Executed(outcome) => return HybridAttempt::Executed(outcome),
        BuiltinAttempt::FallbackExternal => {}
    }

    if !allow_hybrid_prefix || stdin_data.is_some() {
        return HybridAttempt::FallbackExternal;
    }

    let started = Instant::now();
    let trimmed = script.trim();
    if let Some(ref root) = workspace_root {
        if resolve_scoped_path(".", &initial_cwd, Some(root), PathAccess::Read).is_err() {
            return HybridAttempt::FallbackExternal;
        }
    }

    let Some(segments) = split_top_level_chain_segments(trimmed) else {
        return HybridAttempt::FallbackExternal;
    };
    if segments.len() < 2 {
        return HybridAttempt::FallbackExternal;
    }

    let mut prefix_items: Vec<ChainItem> = Vec::new();
    for seg in &segments {
        if seg.is_opaque_compound {
            break;
        }
        let Ok(mut parsed) = parse_posix_script(seg.raw) else {
            break;
        };
        if parsed.len() != 1 {
            break;
        }
        let item = &mut parsed[0];
        let all_registered = item.pipeline.commands.iter().all(|cmd| {
            !cmd.argv.is_empty()
                && cmd
                    .argv
                    .first()
                    .and_then(|w| w.static_literal())
                    .is_some_and(is_registered_builtin)
        });
        if !all_registered {
            break;
        }
        item.op_before = seg.op_before;
        prefix_items.push(parsed.remove(0));
    }

    // Must leave at least one external tail segment (full-builtin case was already handled above).
    if prefix_items.len() >= segments.len() {
        prefix_items.truncate(segments.len() - 1);
    }
    if prefix_items.is_empty() {
        return HybridAttempt::FallbackExternal;
    }

    let mut base_env = env;
    base_env.insert(
        "PWD".to_string(),
        initial_cwd.to_string_lossy().replace('\\', "/"),
    );

    // Pre-flight zero-side-effect dry_run over prefix_items; truncate at first Unsupported step.
    {
        let mut dry_ctx = BuiltinCtx {
            cwd: initial_cwd.clone(),
            workspace_root: workspace_root.clone(),
            extra_read_roots: extra_read_roots.clone(),
            env: base_env.clone(),
            cancel: cancel.clone(),
            has_piped_stdin: false,
            dry_run: true,
        };
        let mut valid_len = prefix_items.len();
        for (idx, item) in prefix_items.iter().enumerate() {
            if dry_ctx.cancel.is_cancelled() {
                return HybridAttempt::Executed(cancelled_outcome(started));
            }
            match execute_pipeline(&item.pipeline, &[], &mut dry_ctx, 0) {
                StepResult::Done { .. } => {}
                StepResult::Unsupported => {
                    valid_len = idx;
                    break;
                }
                StepResult::Cancelled => {
                    return HybridAttempt::Executed(cancelled_outcome(started))
                }
            }
        }
        prefix_items.truncate(valid_len);
    }

    if prefix_items.is_empty() {
        return HybridAttempt::FallbackExternal;
    }

    let mut ctx = BuiltinCtx {
        cwd: initial_cwd,
        workspace_root,
        extra_read_roots,
        env: base_env,
        cancel,
        has_piped_stdin: false,
        dry_run: false,
    };

    let mut acc_stdout: Vec<u8> = Vec::new();
    let mut acc_stderr: Vec<u8> = Vec::new();
    let mut last_code: i32 = 0;
    let mut mutated_fs = false;

    for item in &prefix_items {
        if ctx.cancel.is_cancelled() {
            return HybridAttempt::Executed(cancelled_outcome(started));
        }
        if let Some(op) = item.op_before {
            match op {
                ChainOp::And if last_code != 0 => continue,
                ChainOp::Or if last_code == 0 => continue,
                _ => {}
            }
        }
        let step_mutates = item
            .pipeline
            .commands
            .iter()
            .any(|c| simple_cmd_mutates_fs(c, &ctx.env, last_code));
        match execute_pipeline(&item.pipeline, &[], &mut ctx, last_code) {
            StepResult::Done {
                code,
                stdout,
                stderr,
            } => {
                if step_mutates {
                    mutated_fs = true;
                }
                last_code = code;
                acc_stdout.extend_from_slice(&stdout);
                acc_stderr.extend_from_slice(&stderr);
            }
            StepResult::Unsupported => {
                if !mutated_fs && acc_stdout.is_empty() && acc_stderr.is_empty() {
                    return HybridAttempt::FallbackExternal;
                }
                return HybridAttempt::Executed(finish_builtin_outcome(
                    2,
                    &acc_stdout,
                    b"execd: unexpected unsupported step in pre-validated hybrid prefix\n",
                    output_limit,
                    None,
                    started,
                ));
            }
            StepResult::Cancelled => return HybridAttempt::Executed(cancelled_outcome(started)),
        }
    }

    if mutated_fs {
        WorkspaceCache::global().invalidate_trees_only();
    }

    // Evaluate POSIX left-associative short-circuiting across the external boundary!
    let mut tail_idx = prefix_items.len();
    while tail_idx < segments.len() {
        let seg = &segments[tail_idx];
        match seg.op_before {
            Some(ChainOp::And) if last_code != 0 => {
                if seg.is_opaque_compound {
                    // Opaque compound tail (e.g. heredoc / `if`) may contain top-level `||` or `;` inside raw tail;
                    // delegate exact exit-status precedence to external shell via `(exit N) && <tail>`.
                    let remaining = format!(
                        "(exit {}) && {}",
                        last_code,
                        trimmed[seg.start_offset..].trim_start()
                    );
                    return HybridAttempt::HybridExternal(HybridPrefixContinuation {
                        cwd: ctx.cwd,
                        remaining_script: remaining,
                        stdout_prefix: acc_stdout,
                        stderr_prefix: acc_stderr,
                        mutated_fs,
                    });
                }
                tail_idx += 1;
            }
            Some(ChainOp::Or) if last_code == 0 => {
                if seg.is_opaque_compound {
                    let remaining =
                        format!("(exit 0) || {}", trimmed[seg.start_offset..].trim_start());
                    return HybridAttempt::HybridExternal(HybridPrefixContinuation {
                        cwd: ctx.cwd,
                        remaining_script: remaining,
                        stdout_prefix: acc_stdout,
                        stderr_prefix: acc_stderr,
                        mutated_fs,
                    });
                }
                tail_idx += 1;
            }
            _ => break,
        }
    }

    if tail_idx >= segments.len() {
        // Entire external suffix was short-circuited! Zero external process spawn!
        let resolved_cwd = if capture_cwd && last_code == 0 {
            Some(ctx.cwd.as_path())
        } else {
            None
        };
        return HybridAttempt::Executed(finish_builtin_outcome(
            last_code,
            &acc_stdout,
            &acc_stderr,
            output_limit,
            resolved_cwd,
            started,
        ));
    }

    let remaining_slice = trimmed[segments[tail_idx].start_offset..].trim_start();
    if remaining_slice.is_empty() {
        let resolved_cwd = if capture_cwd && last_code == 0 {
            Some(ctx.cwd.as_path())
        } else {
            None
        };
        return HybridAttempt::Executed(finish_builtin_outcome(
            last_code,
            &acc_stdout,
            &acc_stderr,
            output_limit,
            resolved_cwd,
            started,
        ));
    }

    HybridAttempt::HybridExternal(HybridPrefixContinuation {
        cwd: ctx.cwd,
        remaining_script: remaining_slice.to_string(),
        stdout_prefix: acc_stdout,
        stderr_prefix: acc_stderr,
        mutated_fs,
    })
}

fn execute_pipeline(
    pipeline: &Pipeline,
    initial_stdin: &[u8],
    ctx: &mut BuiltinCtx,
    prior_status: i32,
) -> StepResult {
    let n = pipeline.commands.len();
    if n == 1 {
        return execute_simple_cmd(
            &pipeline.commands[0],
            initial_stdin,
            ctx,
            ctx.has_piped_stdin,
            prior_status,
        );
    }

    let mut current_input: Vec<u8> = initial_stdin.to_vec();
    let mut agg_stderr: Vec<u8> = Vec::new();
    let mut last_code = 0;

    for (idx, cmd) in pipeline.commands.iter().enumerate() {
        if ctx.cancel.is_cancelled() {
            return StepResult::Cancelled;
        }
        // In POSIX pipelines, subshell `cd`/env changes inside pipeline stages do not persist to parent shell.
        let mut stage_ctx = BuiltinCtx {
            cwd: ctx.cwd.clone(),
            workspace_root: ctx.workspace_root.clone(),
            extra_read_roots: ctx.extra_read_roots.clone(),
            env: ctx.env.clone(),
            cancel: ctx.cancel.clone(),
            has_piped_stdin: idx > 0 || ctx.has_piped_stdin,
            dry_run: ctx.dry_run,
        };
        let has_piped = stage_ctx.has_piped_stdin;
        match execute_simple_cmd(cmd, &current_input, &mut stage_ctx, has_piped, prior_status) {
            StepResult::Done {
                code,
                stdout,
                stderr,
            } => {
                last_code = code;
                current_input = stdout;
                agg_stderr.extend_from_slice(&stderr);
            }
            other => return other,
        }
    }

    StepResult::full(last_code, current_input, agg_stderr)
}

fn execute_simple_cmd(
    cmd: &SimpleCmd,
    stdin: &[u8],
    ctx: &mut BuiltinCtx,
    piped_stdin: bool,
    prior_status: i32,
) -> StepResult {
    if cmd.argv.is_empty() {
        for (k, v_expr) in &cmd.env_assigns {
            let expanded = v_expr.expand(&ctx.env, prior_status);
            ctx.env.insert(k.clone(), expanded);
        }
        return StepResult::ok(Vec::new());
    }

    let mut effective_stdin: Option<Vec<u8>> = None;
    for r in &cmd.redirs {
        match r {
            RedirSpec::StdinFrom(target_expr) => {
                let target = target_expr.expand(&ctx.env, prior_status);
                if is_null_device(&target) {
                    effective_stdin = Some(Vec::new());
                } else {
                    let Ok(p) = resolve_scoped_path(
                        &target,
                        &ctx.cwd,
                        ctx.workspace_root.as_deref(),
                        PathAccess::Read,
                    ) else {
                        return StepResult::Unsupported;
                    };
                    if ctx.dry_run {
                        effective_stdin = Some(Vec::new());
                    } else {
                        match WorkspaceCache::global().read_file_bytes(&p) {
                            Ok(b) => effective_stdin = Some(b.to_vec()),
                            Err(e) => return StepResult::err(1, format!("{}\n", e)),
                        }
                    }
                }
            }
            RedirSpec::StdoutOverwrite(t_expr)
            | RedirSpec::StdoutAppend(t_expr)
            | RedirSpec::StderrOverwrite(t_expr)
            | RedirSpec::StderrAppend(t_expr) => {
                let t = t_expr.expand(&ctx.env, prior_status);
                if !is_null_device(&t)
                    && resolve_scoped_path(
                        &t,
                        &ctx.cwd,
                        ctx.workspace_root.as_deref(),
                        PathAccess::Write,
                    )
                    .is_err()
                {
                    // 原因：执行命令前预检输出重定向目标，越界或命中 .lcode/memory* 时零副作用回退真实 Shell。
                    return StepResult::Unsupported;
                }
            }
            RedirSpec::StderrToStdout => {}
        }
    }

    let Some(expanded_argv) = expand_argv_with_globs(&cmd.argv, ctx, prior_status) else {
        return StepResult::Unsupported;
    };

    let saved_env = if !cmd.env_assigns.is_empty() {
        let snap = ctx.env.clone();
        for (k, v_expr) in &cmd.env_assigns {
            let expanded = v_expr.expand(&ctx.env, prior_status);
            ctx.env.insert(k.clone(), expanded);
        }
        Some(snap)
    } else {
        None
    };

    let prev_piped = ctx.has_piped_stdin;
    ctx.has_piped_stdin = piped_stdin || effective_stdin.is_some();

    let prog = &expanded_argv[0];
    let args: &[String] = &expanded_argv[1..];
    let input_slice = effective_stdin.as_deref().unwrap_or(stdin);

    let res = dispatch_single_builtin(prog, args, input_slice, ctx);

    ctx.has_piped_stdin = prev_piped;
    if let Some(snap) = saved_env {
        ctx.env = snap;
    }

    let StepResult::Done {
        code,
        mut stdout,
        mut stderr,
    } = res
    else {
        return res;
    };

    if ctx.dry_run {
        return StepResult::full(code, stdout, stderr);
    }

    let mut mutated_paths: Vec<PathBuf> = Vec::new();
    for r in &cmd.redirs {
        match r {
            RedirSpec::StderrToStdout => {
                stdout.extend_from_slice(&stderr);
                stderr.clear();
            }
            RedirSpec::StdoutOverwrite(t_expr) | RedirSpec::StdoutAppend(t_expr) => {
                let t = t_expr.expand(&ctx.env, prior_status);
                let append = matches!(r, RedirSpec::StdoutAppend(_));
                if !is_null_device(&t) {
                    match write_redir_file(&t, &stdout, append, ctx) {
                        Ok(p) => mutated_paths.push(p),
                        Err(e) => return StepResult::err(1, format!("{}\n", e)),
                    }
                }
                stdout.clear();
            }
            RedirSpec::StderrOverwrite(t_expr) | RedirSpec::StderrAppend(t_expr) => {
                let t = t_expr.expand(&ctx.env, prior_status);
                let append = matches!(r, RedirSpec::StderrAppend(_));
                if !is_null_device(&t) {
                    match write_redir_file(&t, &stderr, append, ctx) {
                        Ok(p) => mutated_paths.push(p),
                        Err(e) => return StepResult::err(1, format!("{}\n", e)),
                    }
                }
                stderr.clear();
            }
            RedirSpec::StdinFrom(_) => {}
        }
    }
    if !mutated_paths.is_empty() {
        WorkspaceCache::global().invalidate_paths(&mutated_paths);
    }

    StepResult::full(code, stdout, stderr)
}

fn write_redir_file(
    target: &str,
    bytes: &[u8],
    append: bool,
    ctx: &BuiltinCtx,
) -> Result<PathBuf, String> {
    let p = resolve_scoped_path(
        target,
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Write,
    )
    .map_err(|e| e.to_string())?;
    if append {
        let mut f = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&p)
            .map_err(|e| format!("{}: {}", target, e))?;
        f.write_all(bytes)
            .map_err(|e| format!("{}: {}", target, e))?;
    } else {
        fs::write(&p, bytes).map_err(|e| format!("{}: {}", target, e))?;
    }
    Ok(p)
}

const MAX_GLOB_EXPANSION_MATCHES: usize = 256;

/// 仅对工作区内的只读内建命令展开单段无引号路径通配符（如 `specs/lsp*.md`、`run*.test.ts`）。
/// 遇到写命令、`find`/`fd`、`**`、字符类 `[...]`、波浪线 `~`、越界目录、零匹配或超 256 项时返回 None 回退真实 Shell。
fn expand_argv_with_globs(
    argv: &[crate::parser::WordExpr],
    ctx: &BuiltinCtx,
    prior_status: i32,
) -> Option<Vec<String>> {
    if argv.is_empty() {
        return Some(Vec::new());
    }
    let has_any_glob = argv.iter().skip(1).any(|w| w.has_unquoted_glob);
    if !has_any_glob {
        return Some(
            argv.iter()
                .map(|w| w.expand(&ctx.env, prior_status))
                .collect(),
        );
    }

    let prog = argv[0].expand(&ctx.env, prior_status);
    let raw_args: Vec<String> = argv
        .iter()
        .skip(1)
        .map(|w| w.expand(&ctx.env, prior_status))
        .collect();
    if argv_mutates_fs(&prog, &raw_args) || matches!(prog.as_str(), "find" | "fd" | "xargs") {
        return None;
    }

    let mut out = Vec::with_capacity(argv.len());
    out.push(prog);
    for (expr, raw) in argv.iter().skip(1).zip(raw_args.into_iter()) {
        if !expr.has_unquoted_glob {
            out.push(raw);
            continue;
        }
        if raw.contains("**") || raw.contains('[') || raw.contains(']') || raw.starts_with('~') {
            return None;
        }
        let (dir_prefix, sep_char, file_glob) = match raw.rfind(['/', '\\']) {
            Some(pos) => (
                &raw[..pos],
                Some(raw.as_bytes()[pos] as char),
                &raw[pos + 1..],
            ),
            None => ("", None, raw.as_str()),
        };
        if dir_prefix.contains(['*', '?', '[']) || file_glob.is_empty() {
            return None;
        }
        let lookup_dir = if dir_prefix.is_empty() {
            if sep_char.is_some() {
                return None;
            }
            "."
        } else {
            dir_prefix
        };
        let resolved_dir = resolve_scoped_path(
            lookup_dir,
            &ctx.cwd,
            ctx.workspace_root.as_deref(),
            PathAccess::Read,
        )
        .ok()?;
        if !resolved_dir.is_dir() {
            return None;
        }
        let matcher = GlobBuilder::new(file_glob)
            .literal_separator(true)
            .build()
            .ok()?
            .compile_matcher();
        let match_hidden = file_glob.starts_with('.');
        let read_dir = fs::read_dir(&resolved_dir).ok()?;
        let mut matches: Vec<String> = Vec::new();
        for entry_res in read_dir {
            let Ok(entry) = entry_res else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !match_hidden && name.starts_with('.') {
                continue;
            }
            if matcher.is_match(&name) {
                matches.push(name);
                if matches.len() > MAX_GLOB_EXPANSION_MATCHES {
                    return None;
                }
            }
        }
        if matches.is_empty() {
            return None;
        }
        matches.sort();
        for name in matches {
            if let Some(sep) = sep_char {
                out.push(format!("{}{}{}", dir_prefix, sep, name));
            } else {
                out.push(name);
            }
        }
    }
    Some(out)
}

fn is_null_device(s: &str) -> bool {
    s == "/dev/null" || s.eq_ignore_ascii_case("nul")
}

pub fn argv_mutates_fs(prog: &str, args: &[String]) -> bool {
    match prog {
        "mkdir" | "touch" | "rm" | "cp" | "mv" => true,
        "tee" => args.iter().any(|a| !a.starts_with('-')),
        "iconv" => args
            .iter()
            .any(|a| a == "-o" || a == "--output" || a.starts_with("--output=")),
        "sed" => args.iter().any(|a| {
            a == "-i"
                || a == "--in-place"
                || (a.starts_with("-i") && a != "-n")
                || a.starts_with("--in-place=")
        }),
        "xargs" => {
            let mut i = 0usize;
            while i < args.len() {
                let a = &args[i];
                match a.as_str() {
                    "-0" | "--null" | "-r" | "--no-run-if-empty" => i += 1,
                    "-n" | "--max-args" => i += 2,
                    _ if a.starts_with('-') => return false,
                    _ => return argv_mutates_fs(a, &args[i + 1..]),
                }
            }
            false
        }
        _ => false,
    }
}

fn simple_cmd_mutates_fs(
    cmd: &SimpleCmd,
    env: &HashMap<String, String>,
    prior_status: i32,
) -> bool {
    if cmd.redirs.iter().any(|r| match r {
        RedirSpec::StdoutOverwrite(t)
        | RedirSpec::StdoutAppend(t)
        | RedirSpec::StderrOverwrite(t)
        | RedirSpec::StderrAppend(t) => !is_null_device(&t.expand(env, prior_status)),
        RedirSpec::StdinFrom(_) | RedirSpec::StderrToStdout => false,
    }) {
        return true;
    }
    if cmd.argv.is_empty() {
        return false;
    }
    let expanded: Vec<String> = cmd
        .argv
        .iter()
        .map(|w| w.expand(env, prior_status))
        .collect();
    argv_mutates_fs(&expanded[0], &expanded[1..])
}

pub fn is_registered_builtin(name: &str) -> bool {
    matches!(
        name,
        "rg" | "grep"
            | "fd"
            | "find"
            | "echo"
            | "printf"
            | "pwd"
            | "cd"
            | "true"
            | "false"
            | ":"
            | "sleep"
            | "cat"
            | "nl"
            | "head"
            | "tail"
            | "wc"
            | "slice"
            | "outline"
            | "sort"
            | "uniq"
            | "cut"
            | "tr"
            | "sed"
            | "jq"
            | "awk"
            | "diff"
            | "xargs"
            | "tee"
            | "iconv"
            | "ls"
            | "stat"
            | "du"
            | "mkdir"
            | "touch"
            | "rm"
            | "cp"
            | "mv"
            | "basename"
            | "dirname"
            | "realpath"
            | "which"
            | "env"
            | "sha256sum"
            | "shasum"
    )
}

pub fn dispatch_single_builtin(
    prog: &str,
    args: &[String],
    stdin: &[u8],
    ctx: &mut BuiltinCtx,
) -> StepResult {
    match prog {
        "true" | ":" => StepResult::ok(Vec::new()),
        "false" => StepResult::with_code(1, Vec::new()),
        "echo" => text::builtin_echo(args),
        "printf" => text::builtin_printf(args),
        "pwd" => text::builtin_pwd(args, ctx),
        "cd" => text::builtin_cd(args, ctx),
        "sleep" => {
            if args.len() != 1 {
                return StepResult::Unsupported;
            }
            let raw = args[0].trim_end_matches('s');
            let Ok(secs) = raw.parse::<f64>() else {
                return StepResult::Unsupported;
            };
            if secs < 0.0 || secs > 300.0 {
                return StepResult::Unsupported;
            }
            if ctx.dry_run {
                return StepResult::ok(Vec::new());
            }
            let total_ms = (secs * 1000.0) as u64;
            let mut slept = 0u64;
            while slept < total_ms {
                if ctx.cancel.is_cancelled() {
                    return StepResult::Cancelled;
                }
                let step = (total_ms - slept).min(20);
                std::thread::sleep(Duration::from_millis(step));
                slept += step;
            }
            StepResult::ok(Vec::new())
        }
        "rg" => search::builtin_rg(args, stdin, ctx, false),
        "grep" => search::builtin_rg(args, stdin, ctx, true),
        "fd" => search::builtin_fd(args, ctx),
        "find" => search::builtin_find(args, ctx),
        "cat" => text::builtin_cat(args, stdin, ctx),
        "nl" => text::builtin_nl(args, stdin, ctx),
        "head" => text::builtin_head_tail(args, stdin, ctx, true),
        "tail" => text::builtin_head_tail(args, stdin, ctx, false),
        "wc" => text::builtin_wc(args, stdin, ctx),
        "slice" => text::builtin_slice(args, ctx),
        "outline" => text::builtin_outline_cmd(args, ctx),
        "sort" => text::builtin_sort(args, stdin, ctx),
        "uniq" => text::builtin_uniq(args, stdin, ctx),
        "cut" => text::builtin_cut(args, stdin, ctx),
        "tr" => text::builtin_tr(args, stdin),
        "sed" => text::builtin_sed(args, stdin, ctx),
        "jq" => text::builtin_jq(args, stdin, ctx),
        "awk" => text::builtin_awk(args, stdin, ctx),
        "diff" => text::builtin_diff(args, ctx),
        "xargs" => text::builtin_xargs(args, stdin, ctx),
        "tee" => text::builtin_tee(args, stdin, ctx),
        "iconv" => text::builtin_iconv(args, stdin, ctx),
        "ls" => text::builtin_ls(args, ctx),
        "stat" => text::builtin_stat(args, ctx),
        "du" => text::builtin_du(args, ctx),
        "mkdir" | "touch" | "rm" | "cp" | "mv" => text::builtin_fs_mut(prog, args, ctx),
        "basename" | "dirname" | "realpath" | "which" | "env" => {
            text::builtin_path_helpers(prog, args, ctx)
        }
        "sha256sum" | "shasum" => sha256::builtin_sha256(prog, args, stdin, ctx),
        _ => StepResult::Unsupported,
    }
}

fn finish_builtin_outcome(
    exit_code: i32,
    stdout_bytes: &[u8],
    stderr_bytes: &[u8],
    output_limit: &OutputLimitSpec,
    resolved_cwd: Option<&std::path::Path>,
    started: Instant,
) -> ExecOutcome {
    let max_inline = output_limit
        .max_inline_bytes
        .unwrap_or(DEFAULT_MAX_INLINE_BYTES);
    let mut out_col = StreamCollector::new(
        max_inline,
        output_limit.persisted_stdout_path.clone(),
        output_limit.max_persisted_bytes,
    )
    .with_cr_compaction(output_limit.compact_progress_cr);
    out_col.push(stdout_bytes);
    let mut err_col = StreamCollector::new(
        max_inline,
        if output_limit.merge_stderr_into_stdout {
            None
        } else {
            output_limit.persisted_stderr_path.clone()
        },
        output_limit.max_persisted_bytes,
    )
    .with_cr_compaction(output_limit.compact_progress_cr);
    if output_limit.merge_stderr_into_stdout {
        if !stdout_bytes.is_empty() && !stdout_bytes.ends_with(b"\n") && !stderr_bytes.is_empty() {
            out_col.push(b"\n");
        }
        out_col.push(stderr_bytes);
    } else {
        err_col.push(stderr_bytes);
    }

    ExecOutcome {
        status: ExecStatus::Completed,
        exit_code: Some(exit_code),
        signal: None,
        stdout: out_col.finish(),
        stderr: err_col.finish(),
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out: false,
        cancelled: false,
        pid: None,
        resolved_cwd: resolved_cwd.map(|p| p.to_string_lossy().into_owned()),
        engine: ExecEngineKind::Builtin,
        error_type: None,
        error_message: None,
    }
}

fn cancelled_outcome(started: Instant) -> ExecOutcome {
    let empty = execd_protocol::StreamOutcome {
        text: String::new(),
        bytes: 0,
        truncated: false,
        artifact_path: None,
        artifact_bytes: None,
    };
    ExecOutcome {
        status: ExecStatus::Cancelled,
        exit_code: None,
        signal: None,
        stdout: empty.clone(),
        stderr: empty,
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out: false,
        cancelled: true,
        pid: None,
        resolved_cwd: None,
        engine: ExecEngineKind::Builtin,
        error_type: Some("cancelled".to_string()),
        error_message: Some("Command execution cancelled".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_in_dir(script: &str, dir: &std::path::Path) -> BuiltinAttempt {
        try_execute_shell_builtin(
            script,
            dir.to_path_buf(),
            Some(dir.to_path_buf()),
            std::env::vars().collect(),
            None,
            &OutputLimitSpec::default(),
            true,
            CancelToken::new(),
        )
    }

    #[test]
    fn pipeline_rg_fd_wc_sort_jq_runs_zero_spawn() {
        let dir = std::env::temp_dir().join(format!("execd_builtin_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src/alpha.ts"),
            "export interface User {\n  id: string;\n}\nexport function greet(u: User) {\n  return u.id;\n}\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/beta.ts"),
            "export const MAGIC = 'PreToolUse';\nexport const OTHER = 'PreToolUse';\n",
        )
        .unwrap();
        fs::write(
            dir.join("package.json"),
            r#"{"name":"demo","scripts":{"build":"tsc","test":"vitest"}}"#,
        )
        .unwrap();
        WorkspaceCache::global().invalidate_paths(&[]);

        let BuiltinAttempt::Executed(out1) = run_in_dir(
            "fd -e ts | xargs wc -l | grep -v ' total$' | sort -rn",
            &dir,
        ) else {
            panic!("expected builtin execution");
        };
        assert_eq!(out1.engine, ExecEngineKind::Builtin);
        assert_eq!(out1.exit_code, Some(0));
        assert!(
            out1.stdout.text.contains("6 src/alpha.ts"),
            "got: {}",
            out1.stdout.text
        );

        let BuiltinAttempt::Executed(out2) = run_in_dir("rg -o PreToolUse src | wc -l", &dir)
        else {
            panic!("expected builtin execution");
        };
        assert_eq!(out2.stdout.text.trim(), "2");

        let BuiltinAttempt::Executed(out3) =
            run_in_dir("cat package.json | jq -r .scripts.build", &dir)
        else {
            panic!("expected builtin jq");
        };
        assert_eq!(out3.stdout.text.trim(), "tsc");

        let BuiltinAttempt::Executed(out4) = run_in_dir("outline src/alpha.ts", &dir) else {
            panic!("expected builtin outline");
        };
        assert!(out4.stdout.text.contains("[interface]"));
        assert!(out4.stdout.text.contains("[function]"));

        // CompatibilityGate: unsupported flag (`rg -P`) MUST transparently fall back!
        assert!(matches!(
            run_in_dir("rg -P '(?<=export )const' src", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        // CompatibilityGate: external command (`git status`) MUST transparently fall back!
        assert!(matches!(
            run_in_dir("git status -s", &dir),
            BuiltinAttempt::FallbackExternal
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compatibility_gate_never_drops_unsupported_flags_or_shell_syntax() {
        let dir = std::env::temp_dir().join(format!("lcode-execd-gate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), "hello\nworld\n").unwrap();

        let fallback_cases = [
            "rg -U 'hello\\nworld' a.txt",
            "rg --pcre2 'hello' a.txt",
            "sed -r -f script.sed a.txt",
            "find . -name '*.txt' -exec cat {} \\;",
            "(cd . && echo subshell)",
            "for f in a.txt; do cat $f; done",
            "echo $(cat a.txt)",
            "cat <<EOF\nhi\nEOF",
            "sleep 1 &",
            "export FOO=bar && echo $FOO",
        ];

        for cmd in fallback_cases {
            assert!(
                matches!(run_in_dir(cmd, &dir), BuiltinAttempt::FallbackExternal),
                "expected CompatibilityGate fallback for: {}",
                cmd
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_filters_fs_mutations_and_cwd_capture_are_exact() {
        let dir = std::env::temp_dir().join(format!("lcode-execd-filters-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("data.csv"),
            "alice:10\nbob:30\nalice:10\ncarol:20\n",
        )
        .unwrap();
        fs::write(
            dir.join("items.json"),
            r#"{"items":[{"name":"a","ok":true},{"name":"b","ok":false},{"name":"c","ok":true}]}"#,
        )
        .unwrap();
        WorkspaceCache::global().invalidate_paths(&[]);

        // awk + sort + uniq pipeline
        let BuiltinAttempt::Executed(awk_out) =
            run_in_dir("cat data.csv | awk -F: '{print $1}' | sort | uniq -c", &dir)
        else {
            panic!("expected awk+sort+uniq builtin");
        };
        assert!(
            awk_out.stdout.text.contains("2 alice"),
            "got: {}",
            awk_out.stdout.text
        );
        assert!(
            awk_out.stdout.text.contains("1 bob"),
            "got: {}",
            awk_out.stdout.text
        );

        // jq select + field projection
        let BuiltinAttempt::Executed(jq_out) =
            run_in_dir("jq -r '.items[] | select(.ok) | .name' items.json", &dir)
        else {
            panic!("expected jq select builtin");
        };
        assert_eq!(
            jq_out.stdout.text.lines().collect::<Vec<_>>(),
            vec!["a", "c"]
        );

        // sed line-range + slice + sed -i + diff -u
        fs::write(dir.join("lines.txt"), "L1\nL2\nL3\nL4\nL5\n").unwrap();
        WorkspaceCache::global().invalidate_paths(&[dir.join("lines.txt")]);

        let BuiltinAttempt::Executed(slice_out) = run_in_dir("slice lines.txt 2:4", &dir) else {
            panic!("expected slice builtin");
        };
        assert!(slice_out.stdout.text.contains("L2"));
        assert!(slice_out.stdout.text.contains("L4"));
        assert!(!slice_out.stdout.text.contains("L5"));

        let BuiltinAttempt::Executed(cp_out) = run_in_dir(
            "mkdir -p sub && cp lines.txt sub/copy.txt && sed -i 's/L3/CHANGED/' sub/copy.txt",
            &dir,
        ) else {
            panic!("expected mkdir+cp+sed -i builtin");
        };
        assert_eq!(cp_out.exit_code, Some(0));

        let BuiltinAttempt::Executed(diff_out) = run_in_dir("diff -u lines.txt sub/copy.txt", &dir)
        else {
            panic!("expected diff -u builtin");
        };
        assert_eq!(diff_out.exit_code, Some(1));
        assert!(diff_out.stdout.text.contains("-L3"));
        assert!(diff_out.stdout.text.contains("+CHANGED"));

        // capture_cwd + workspace boundary enforcement
        let BuiltinAttempt::Executed(cd_out) = try_execute_shell_builtin(
            "cd sub && pwd",
            dir.clone(),
            Some(dir.clone()),
            HashMap::new(),
            None,
            &OutputLimitSpec::default(),
            true,
            CancelToken::new(),
        ) else {
            panic!("expected cd && pwd builtin");
        };
        assert_eq!(cd_out.exit_code, Some(0));
        assert!(
            cd_out
                .resolved_cwd
                .as_deref()
                .is_some_and(|p| p.ends_with("sub")),
            "expected resolved_cwd ending with sub, got {:?}",
            cd_out.resolved_cwd
        );

        // 超出 workspace_root 的路径（如 profile 记忆目录或外部授权路径）及 .lcode/memory* 写操作
        // 必须零副作用返回 FallbackExternal，由真实 Shell 执行而非伪造 exit_code = 1。
        assert!(matches!(
            run_in_dir("rm -rf ../outside-escape-target", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(matches!(
            run_in_dir("cat ../outside-read-target", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        fs::create_dir_all(dir.join(".lcode/memory")).unwrap();
        fs::write(dir.join(".lcode/memory/topic.md"), "durable fact\n").unwrap();
        let BuiltinAttempt::Executed(mem_cat) = run_in_dir("cat .lcode/memory/topic.md", &dir)
        else {
            panic!("expected Tier-0 read on workspace memory to succeed");
        };
        assert_eq!(mem_cat.stdout.text, "durable fact\n");
        assert!(matches!(
            run_in_dir("sed -i 's/durable/forged/' .lcode/memory/topic.md", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(matches!(
            run_in_dir("rm -f .lcode/memory/topic.md", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(matches!(
            run_in_dir("echo forged > .lcode/memory/topic.md", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert_eq!(
            fs::read_to_string(dir.join(".lcode/memory/topic.md")).unwrap(),
            "durable fact\n"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dynamic_vars_exit_status_cd_dash_crlf_sed_cp_r_and_iconv_out_work() {
        let dir = std::env::temp_dir().join(format!("lcode-execd-dyn-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("pkg/nested")).unwrap();

        // 1. Late-bound $VAR and $?
        let BuiltinAttempt::Executed(var_out) = run_in_dir(
            "FOO=42; BAR=\"ans:$FOO\"; false; CODE=$?; echo \"$BAR/$CODE\"",
            &dir,
        ) else {
            panic!("expected late-bound var builtin");
        };
        assert_eq!(var_out.stdout.text.trim(), "ans:42/1");

        // 2. cd updates $PWD and supports `cd -`
        let BuiltinAttempt::Executed(cd_dash) = run_in_dir(
            "cd pkg/nested && echo \"in:$PWD\" && cd - >/dev/null && echo \"back:$PWD\"",
            &dir,
        ) else {
            panic!("expected cd - builtin");
        };
        let cd_lines: Vec<&str> = cd_dash.stdout.text.lines().collect();
        assert_eq!(cd_lines.len(), 2);
        assert!(cd_lines[0].ends_with("/pkg/nested"), "got: {}", cd_lines[0]);
        assert!(
            !cd_lines[1].ends_with("/pkg/nested"),
            "got: {}",
            cd_lines[1]
        );

        // 3. sed -i preserves CRLF and absence of trailing newline
        let crlf_path = dir.join("win.txt");
        fs::write(&crlf_path, b"alpha\r\nbeta\r\ngamma").unwrap();
        WorkspaceCache::global().invalidate_paths(std::slice::from_ref(&crlf_path));
        let BuiltinAttempt::Executed(sed_res) = run_in_dir("sed -i 's/beta/BETA/' win.txt", &dir)
        else {
            panic!("expected sed -i builtin");
        };
        assert_eq!(sed_res.exit_code, Some(0));
        assert_eq!(fs::read(&crlf_path).unwrap(), b"alpha\r\nBETA\r\ngamma");

        // 4. cp -r recursive directory copy + iconv -o write-through
        fs::write(dir.join("pkg/nested/item.txt"), "hello_cp_r").unwrap();
        WorkspaceCache::global().invalidate_paths(&[]);
        let BuiltinAttempt::Executed(cp_r) = run_in_dir(
            "cp -r pkg pkg_copy && iconv -f UTF-8 -t UTF-8 -o pkg_copy/out.txt pkg_copy/nested/item.txt && cat pkg_copy/out.txt",
            &dir,
        ) else {
            panic!("expected cp -r + iconv -o builtin");
        };
        assert_eq!(cp_r.exit_code, Some(0));
        assert_eq!(cp_r.stdout.text, "hello_cp_r");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_step_mutating_chain_falls_back_with_zero_side_effects_when_any_step_unsupported() {
        let dir =
            std::env::temp_dir().join(format!("lcode-execd-preflight-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("seed.txt"), "alpha\n").unwrap();
        WorkspaceCache::global().invalidate_paths(&[]);

        // 1. Regression for sess_01a25a69 MSG #43: `mkdir -p ... && cp -n '../outside/...' ...`
        // MUST fall back BEFORE creating `codex-aeon/test` on disk!
        assert!(matches!(
            run_in_dir(
                "mkdir -p codex-aeon/test && cp -n '../magpie plugins/test/codex-aeon.test.mjs' codex-aeon/test/",
                &dir
            ),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(
            !dir.join("codex-aeon").exists(),
            "mkdir -p must not mutate disk when later step in chain is unsupported"
        );

        // 2. Unsupported flag on second mutating command inside workspace (`cp -n`)
        assert!(matches!(
            run_in_dir("mkdir -p inside_dir && cp -n seed.txt inside_dir/", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(!dir.join("inside_dir").exists());

        // 3. `sed -i` followed by unsupported `rg -P` must NOT mutate `seed.txt` before fallback (prevents double edit)
        assert!(matches!(
            run_in_dir(
                "sed -i 's/alpha/alpha_edited/' seed.txt && rg -P '(?<=alpha)' seed.txt",
                &dir
            ),
            BuiltinAttempt::FallbackExternal
        ));
        assert_eq!(fs::read_to_string(dir.join("seed.txt")).unwrap(), "alpha\n");

        // 4. Mutating xargs (`xargs rm -f`) falls back atomically to external shell
        assert!(matches!(
            run_in_dir("echo seed.txt | xargs rm -f", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(dir.join("seed.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn brace_expansion_path_glob_rg_max_depth_and_extra_read_roots() {
        let base =
            std::env::temp_dir().join(format!("lcode-execd-brace-glob-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let dir = base.join("ws");
        let exec_logs = base.join("exec_logs");
        fs::create_dir_all(dir.join("pkg/a")).unwrap();
        fs::create_dir_all(dir.join("pkg/b/deep")).unwrap();
        fs::create_dir_all(&exec_logs).unwrap();
        fs::write(dir.join("pkg/a/alpha.ts"), "export const alpha = 1;\n").unwrap();
        fs::write(dir.join("pkg/a/beta.ts"), "export const beta = 2;\n").unwrap();
        fs::write(dir.join("pkg/b/top.ts"), "export const top = 3;\n").unwrap();
        fs::write(
            dir.join("pkg/b/deep/nested.ts"),
            "export const nested = 4;\n",
        )
        .unwrap();
        let log_file = exec_logs.join("call_abc-stdout.log");
        fs::write(&log_file, "line1\nerror TS2304: boom\nline3\n").unwrap();
        WorkspaceCache::global().invalidate_paths(&[]);

        // 1. Static brace expansion on rg + wc (including quoted prefix + braces)
        let BuiltinAttempt::Executed(br_rg) =
            run_in_dir("rg -n 'export const' pkg/{a/alpha,b/top}.ts", &dir)
        else {
            panic!("expected brace-expanded rg builtin");
        };
        assert_eq!(br_rg.exit_code, Some(0));
        assert!(br_rg.stdout.text.contains("alpha = 1"));
        assert!(br_rg.stdout.text.contains("top = 3"));
        assert!(!br_rg.stdout.text.contains("beta = 2"));

        let quoted_prefix = format!(
            "wc -l '{}/'{{alpha,beta}}.ts",
            dir.join("pkg/a").to_string_lossy().replace('\\', "/")
        );
        let BuiltinAttempt::Executed(br_wc) = run_in_dir(&quoted_prefix, &dir) else {
            panic!("expected quoted-prefix brace wc builtin");
        };
        assert_eq!(br_wc.exit_code, Some(0));
        assert!(br_wc.stdout.text.contains("2 total"));

        // Sequence brace `{1..3}` must fall back to real shell
        assert!(matches!(
            run_in_dir("echo {1..3}", &dir),
            BuiltinAttempt::FallbackExternal
        ));

        // 2. Single-segment unquoted path glob for read-only rg / wc, rejected for mutating rm
        let BuiltinAttempt::Executed(gl_rg) = run_in_dir("rg -n 'export' pkg/a/*.ts", &dir) else {
            panic!("expected path-glob rg builtin");
        };
        assert_eq!(gl_rg.exit_code, Some(0));
        assert!(gl_rg.stdout.text.contains("alpha.ts"));
        assert!(gl_rg.stdout.text.contains("beta.ts"));

        assert!(matches!(
            run_in_dir("rm pkg/a/*.ts", &dir),
            BuiltinAttempt::FallbackExternal
        ));
        assert!(matches!(
            run_in_dir("rg -n 'export' pkg/a/missing*.ts", &dir),
            BuiltinAttempt::FallbackExternal
        ));

        // 3. rg --max-depth / -d restricts depth accurately
        let BuiltinAttempt::Executed(md_res) =
            run_in_dir("rg -n --max-depth 1 'export' pkg/b", &dir)
        else {
            panic!("expected rg --max-depth builtin");
        };
        assert_eq!(md_res.exit_code, Some(0));
        assert!(md_res.stdout.text.contains("top.ts"));
        assert!(!md_res.stdout.text.contains("nested.ts"));

        // 4. extra_read_roots permits direct read-only rg/tail/wc on LCode persisted logs
        let log_arg = log_file.to_string_lossy().replace('\\', "/");
        let cmd = format!("rg -n 'error TS' '{}'", log_arg);
        let BuiltinAttempt::Executed(log_rg) = try_execute_shell_builtin_with_extra_roots(
            &cmd,
            dir.clone(),
            Some(dir.clone()),
            vec![exec_logs.clone()],
            HashMap::new(),
            None,
            &OutputLimitSpec::default(),
            false,
            CancelToken::new(),
        ) else {
            panic!("expected extra_read_roots rg builtin");
        };
        assert_eq!(log_rg.exit_code, Some(0));
        assert!(log_rg.stdout.text.contains("error TS2304"));

        // Without extra_read_roots the same command still falls back
        assert!(matches!(
            run_in_dir(&cmd, &dir),
            BuiltinAttempt::FallbackExternal
        ));

        let _ = fs::remove_dir_all(&base);
    }
}
