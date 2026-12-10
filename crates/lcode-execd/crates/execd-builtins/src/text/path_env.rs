use std::path::Path;
use execd_os::find_in_path;
use execd_vfs::{resolve_scoped_path, PathAccess};
use crate::{BuiltinCtx, StepResult};

pub fn builtin_pwd(args: &[String], ctx: &BuiltinCtx) -> StepResult {
    for a in args {
        if !matches!(a.as_str(), "-P" | "-L") {
            return StepResult::Unsupported;
        }
    }
    let mut s = ctx.cwd.to_string_lossy().replace('\\', "/");
    s.push('\n');
    StepResult::ok(s.into_bytes())
}

pub fn builtin_cd(args: &[String], ctx: &mut BuiltinCtx) -> StepResult {
    if args.len() > 1 {
        return StepResult::Unsupported;
    }
    let raw_arg = args.first().map(|s| s.as_str()).unwrap_or("~");
    let print_new_dir = raw_arg == "-";
    let target_owned: String;
    let target = if print_new_dir {
        let Some(old) = ctx.env.get("OLDPWD").cloned().filter(|s| !s.is_empty()) else {
            return StepResult::err(1, "cd: OLDPWD not set\n".to_string());
        };
        target_owned = old;
        target_owned.as_str()
    } else {
        raw_arg
    };

    let Ok(resolved) = resolve_scoped_path(
        target,
        &ctx.cwd,
        ctx.workspace_root.as_deref(),
        PathAccess::Read,
    ) else {
        return StepResult::Unsupported;
    };
    if !ctx.dry_run && !resolved.is_dir() {
        return StepResult::err(1, format!("cd: {}: Not a directory\n", target));
    }
    let old_pwd = ctx.cwd.to_string_lossy().replace('\\', "/");
    let new_pwd = resolved.to_string_lossy().replace('\\', "/");
    ctx.env.insert("OLDPWD".to_string(), old_pwd);
    ctx.env.insert("PWD".to_string(), new_pwd.clone());
    ctx.cwd = resolved;
    if print_new_dir {
        StepResult::ok(format!("{}\n", new_pwd).into_bytes())
    } else {
        StepResult::ok(Vec::new())
    }
}


pub fn builtin_path_helpers(cmd: &str, args: &[String], ctx: &BuiltinCtx) -> StepResult {
    match cmd {
        "basename" => {
            if args.is_empty() || args.len() > 2 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            let mut name = Path::new(&args[0])
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| args[0].clone());
            if let Some(suf) = args.get(1) {
                if let Some(stripped) = name.strip_suffix(suf.as_str()) {
                    if !stripped.is_empty() {
                        name = stripped.to_string();
                    }
                }
            }
            name.push('\n');
            StepResult::ok(name.into_bytes())
        }
        "dirname" => {
            if args.len() != 1 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            let parent = Path::new(&args[0])
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| ".".to_string());
            StepResult::ok(format!("{}\n", parent).into_bytes())
        }
        "realpath" => {
            if args.len() != 1 || args[0].starts_with('-') {
                return StepResult::Unsupported;
            }
            match resolve_scoped_path(
                &args[0],
                &ctx.cwd,
                ctx.workspace_root.as_deref(),
                PathAccess::Read,
            ) {
                Ok(p) => StepResult::ok(
                    format!("{}\n", p.to_string_lossy().replace('\\', "/")).into_bytes(),
                ),
                Err(_) => StepResult::Unsupported,
            }
        }
        "which" => {
            if args.is_empty() || args.iter().any(|a| a.starts_with('-')) {
                return StepResult::Unsupported;
            }
            let mut out = String::new();
            let mut code = 0;
            for name in args {
                if let Some(found) = find_in_path(name, &ctx.env) {
                    out.push_str(&found.replace('\\', "/"));
                    out.push('\n');
                } else {
                    code = 1;
                }
            }
            StepResult::with_code(code, out.into_bytes())
        }
        "env" => {
            if !args.is_empty() {
                return StepResult::Unsupported;
            }
            let mut pairs: Vec<(&String, &String)> = ctx.env.iter().collect();
            pairs.sort_by_key(|(k, _)| *k);
            let mut out = String::new();
            for (k, v) in pairs {
                out.push_str(&format!("{}={}\n", k, v));
            }
            StepResult::ok(out.into_bytes())
        }
        _ => StepResult::Unsupported,
    }
}

