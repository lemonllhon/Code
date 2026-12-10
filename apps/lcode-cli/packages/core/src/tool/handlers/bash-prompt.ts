export function createBashProviderDescription(input: {
  defaultTimeoutMs: number;
  embeddedSearchEnabled?: boolean;
  maxTimeoutMs: number;
}): string {
  const avoidCommands = input.embeddedSearchEnabled
    ? "`cat`, `head`, `tail`, `sed`, `awk`, or `echo`"
    : "`find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo`";

  return [
    "Run commands in the active Shell shown in context; use that shell's syntax.",
    "",
    "- Prefer absolute paths. Commands start in the current working directory—omit redundant leading `cd` to the current workspace root so read-only commands stay concurrent and daemon-accelerated. Cwd persists, but environment variables and functions do not. Compound `cd` can prompt for approval. POSIX shells load profiles; PowerShell runs noninteractively without profiles.",
    "- Run verification/release checks separately or fail fast, preserving every exit status. Check PowerShell `$LASTEXITCODE` immediately after native commands and quote Git revisions with braces (e.g. `'refs/tags/v1.2.3^{}'`).",
    "- Let long-running build, typecheck, and test commands stream live output instead of buffering everything behind tail-only pipes (e.g. `Select-Object -Last`, `| tail`) or silent file redirection; when capturing logs, prefer `Tee-Object` or `tee` so progress stays visible (without `set -o pipefail`, `| tail` also masks upstream non-zero exit codes as 0).",
    "- PowerShell uses `$env:NAME`, `Set-Location -LiteralPath`, `& 'executable path'` and `$null`. Use script files for complex code. Avoid POSIX assignments, heredocs and `/dev/null`. PowerShell 5.1 lacks `&&`/`||` and passes native arguments differently from 7.",
    "- For directory entries in PowerShell, use `Get-ChildItem -LiteralPath '<directory>'` (add `-Recurse` only when needed). `dir /s /b` is CMD syntax.",
    '- Prefer Glob/Grep. For rg use a confirmed directory and quoted filters (e.g. `rg --files -g "*.tsx" -- packages/ui/src`), not wildcard path arguments. `rg -m` limits matches per file.',
    "- CMD uses double quotes, `%NAME%`, `cd /d` and `NUL`. Git Bash uses POSIX syntax; Windows programs may still require native paths (MSYS `/tmp` is virtualized and invisible as literal `/tmp/...` inside native Win32 tools like `node`/`python` — share temp paths via `os.tmpdir()`, `$TEMP`, or `cygpath -m`, and guard Windows `/flags` from MSYS path conversion with `MSYS_NO_PATHCONV=1`). Fish and Nushell have their own syntax. Unknown shells receive `-c` verbatim; do not assume cwd or profile persistence.",
    "- Windows Node/package-manager shims can reparse through CMD. Avoid complex `node -e`/`tsx -e` arguments. In Git Bash use a quoted heredoc with `node --input-type=module -` via stdin; in CMD use a script file. Browser/Computer Node REPL is not for general scripting.",
    `- Use dedicated tools instead of ${avoidCommands} unless explicitly requested or they cannot do the job.`,
    "- Prefer `BashBatch` whenever running 2+ independent foreground commands or checks in the same turn (e.g., `git status -s`, `git diff --stat`, parallel checks) to save turns and share a distilled output budget.",
    `- \`timeout\` is in milliseconds: default ${input.defaultTimeoutMs}, max ${input.maxTimeoutMs}.`,
    "- Finish grouped edits and await any formatter/generator before dependent checks. Re-read affected ranges before editing again; command success cannot refresh read authorization.",
    '- Start a process meant to stay running with `background_kind: "service"` and `run_in_background: true`. Use a separate, bounded readiness check. Temporary services use `keep_alive_after_task: false` and stop at turn end. Keep the service attached to its shell process.',
    "- Finite tasks default to `background_kind: task`. Await the actual result before reporting success.",
    "- Retain a server only when the user explicitly asks. Set `run_in_background: true` and `keep_alive_after_task: true`. One-time approval is required even in full access. Respect denial; approved retention never blocks the commit-message dialog.",
    "",
    "# Git",
    "- Interactive flags (`-i`, e.g. `git rebase -i`, `git add -i`) are not supported in this environment.",
    "- Use the `gh` CLI for GitHub operations (PRs, issues, API).",
    "- Commit or push only when the user asks. If on the default branch, branch first.",
  ].join("\n");
}
