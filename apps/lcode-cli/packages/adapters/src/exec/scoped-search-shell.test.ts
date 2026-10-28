import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ExecutionShellSelection } from "@lcode/contracts";
import { NodeExecutionAdapter } from "./node-execution-adapter.js";
import { resolveEffectiveBashShellSelection } from "./bash-shell-provider.js";
import { powerShellCommandArgs } from "./powershell-command.js";

const windows = process.platform === "win32";
const pathCandidates = (name: string) =>
  (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, name));
const exists = async (path: string) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
const shells: ExecutionShellSelection[] = [];
const automatic = resolveEffectiveBashShellSelection({
  env: process.env,
  platform: process.platform,
}).selection;
if (automatic.path) shells.push(automatic);
const candidates: Array<[string, ExecutionShellSelection["dialect"]]> = windows
  ? [
      [
        join(
          process.env.SystemRoot ?? "C:/Windows",
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        "powershell",
      ],
      [join(process.env.SystemRoot ?? "C:/Windows", "System32/cmd.exe"), "cmd"],
      ...pathCandidates("pwsh.exe").map((path) => [path, "powershell"] as [string, "powershell"]),
    ]
  : [
      ["/bin/bash", "posix"],
      ["/bin/zsh", "posix"],
      ["/bin/sh", "sh"],
    ];
for (const [path, dialect] of candidates) {
  if ((await exists(path)) && !shells.some((shell) => shell.path === path))
    shells.push({ path, dialect, source: "user-config", display: { name: dialect } });
}
const rgAvailable = (await Promise.all(pathCandidates(windows ? "rg.exe" : "rg").map(exists))).some(
  Boolean,
);

for (const shell of shells) {
  test(
    `native bounded rg filter and empty result via ${shell.dialect}: ${shell.path}`,
    { skip: !rgAvailable, timeout: 30_000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-scoped-search-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const cwd = join(root, "中文 Space [repo] ' quoted");
      await mkdir(cwd);
      await writeFile(join(cwd, "view with space.tsx"), "fixture");
      await writeFile(join(cwd, "other.ts"), "fixture");
      const adapter = new NodeExecutionAdapter({ outputRootDir: join(root, "output") });
      const run = (command: string) =>
        adapter.run({
          command: { mode: "shell", shellProfile: "posix-bash", shellOverride: shell, command },
          cwd,
          timeoutMs: 10_000,
        });
      const location = await run(
        shell.dialect === "powershell"
          ? "(Get-Location).ProviderPath"
          : shell.dialect === "cmd"
            ? "cd"
            : "pwd",
      );
      const normalize = (value: string) => value.trim().replaceAll("\\", "/").toLowerCase();
      if (shell.dialect !== "git-bash")
        assert.equal(normalize(location.stdout.text), normalize(cwd), location.stderr.text);
      const matched = await run('rg --files -g "*.tsx" -- .');
      assert.equal(matched.exitCode, 0, matched.stderr.text);
      assert.match(matched.stdout.text, /view with space\.tsx/);
      assert.doesNotMatch(matched.stdout.text, /other\.ts/);
      const empty = await run('rg --files -g "*__missing__*.tsx" -- .');
      assert.equal(empty.exitCode, 1, empty.stderr.text);
      assert.equal(empty.stderr.text.trim(), "");
      if (shell.dialect === "powershell") {
        const guarded = await adapter.run({
          command: {
            mode: "argv",
            file: shell.path!,
            args: powerShellCommandArgs("Write-Output '__must_not_run__'", join(root, "missing")),
          },
          cwd,
          timeoutMs: 10_000,
        });
        assert.equal(guarded.exitCode, 1);
        assert.doesNotMatch(guarded.stdout.text, /__must_not_run__/);
      }
    },
  );
}
