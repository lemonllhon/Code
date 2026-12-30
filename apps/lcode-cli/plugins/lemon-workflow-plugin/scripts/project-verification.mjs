// Read-only project check discovery. No package imports, shell evaluation or writes.
import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const dir = ".lcode/skills/verify-project";
const digest = (data) => createHash("sha256").update(data).digest("hex");

async function file(path, limit = 4 * 1024 * 1024) {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 1024 ||
    path.trim() !== path ||
    /[\\:\x00-\x1f]/u.test(path) ||
    path.split("/").some((part) => !part || /[. ]$/u.test(part) || /^\.git$/iu.test(part))
  )
    throw new Error("Invalid workspace input");
  let current = ".";
  for (const part of path.split("/")) {
    current += "/" + part;
    if ((await lstat(current)).isSymbolicLink()) throw new Error("Linked input");
  }
  const before = await lstat(current);
  if (!before.isFile() || before.size > limit)
    throw new Error("Input must be a bounded regular file");
  const handle = await open(current, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino)
      throw new Error("Changed input");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error("Incomplete input");
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error("Changed input");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function present(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) throw new Error("Invalid manifest");
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function scan() {
  const checks = [];
  const notes = [];
  if (await present("package.json")) {
    const pkg = JSON.parse(await file("package.json"));
    const runners = new Set();
    for (const [path, runner] of [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["package-lock.json", "npm"],
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
    ])
      if (await present(path)) runners.add(runner);
    const declared = /^(npm|pnpm|yarn|bun)@[\w.+-]+$/u.exec(pkg.packageManager)?.[1];
    if (declared) runners.add(declared);
    if (runners.size > 1 || (pkg.packageManager && !declared))
      notes.push("Check package manager before drafting");
    else {
      const runner = declared ?? [...runners][0] ?? "npm";
      for (const [id, body] of Object.entries(pkg.scripts ?? {})) {
        if (
          typeof body === "string" &&
          body.trim() &&
          id.length <= 100 &&
          /^(?:test|typecheck|lint|check|verify|e2e)(?:[:-][\w.-]+)*$/u.test(id)
        )
          checks.push({ id, command: runner + " run " + id, manifest: "package.json" });
        if (checks.length === 128) {
          notes.push("Script list limited to 128 entries");
          break;
        }
      }
    }
  }
  for (const [manifest, id, command] of [
    ["go.mod", "go-test", "go test ./..."],
    ["Cargo.toml", "cargo-test", "cargo test"],
    ["pyproject.toml", "python-test", "python -m pytest"],
  ])
    if (await present(manifest)) checks.push({ id, manifest, command });
  return { status: "not-run", checks, notes };
}

async function draft(id, paths) {
  const check = (await scan()).checks.find((item) => item.id === id);
  if (!check) throw new Error("Unknown check");
  const inputPaths = [...new Set([check.manifest, ...paths])];
  if (inputPaths.length < 2 || inputPaths.length > 64)
    throw new Error("Choose 1 to 63 additional inputs");
  const hashes = [];
  for (const path of inputPaths) hashes.push(digest(await file(path)));
  const acceptance = {
    policy: "strict",
    requirements: [
      {
        id,
        description: "Run " + check.command,
        source: "Bash",
        command: check.command,
        inputPaths,
        artifactPaths: [],
      },
    ],
  };
  const json = JSON.stringify(acceptance);
  if (Buffer.byteLength(json) > 65536) throw new Error("Acceptance too large");
  // Only the allowlisted check command is dynamic. File names and script bodies remain data.
  const recipe = [
    "---",
    "name: verify-project",
    "description: 手动复核当前项目的 " + id + " 检查和用户验收路径",
    "disable-model-invocation: true",
    "---",
    "",
    "# 项目验收草稿",
    "",
    "状态为未运行。只在用户指定的范围内使用现有权限工具。先核对 [检查及输入](acceptance.json) 和 [维护记录](verification-lock.json)，用 /verify audit 检查漂移。",
    "",
    "1. 确认项目入口、依赖和独立测试数据。运行前审阅命令及其关联脚本，说明副作用。",
    "2. 选定检查为 `" +
      check.command +
      "`。保存真实退出状态、执行范围与输出证据。单项通过不代表完整验收通过。",
    "3. 根据当前功能补齐独立启动、就绪信号、操作路径、正反例和可见结果。逐项区分已实测、未运行与环境阻塞。",
    "4. 记录失败步骤和证据位置。仅清理本次实例与测试数据，确认保留的证据仍可打开。",
    "",
  ].join("\n");
  return {
    status: "not-run",
    acceptance,
    recipe,
    lock: { version: 1, contract: digest(json), hashes },
  };
}

async function audit() {
  try {
    if (!(await file(dir + "/SKILL.md", 65536)).toString("utf8").trim())
      return { status: "unknown", reason: "missing-recipe" };
    const acceptance = JSON.parse(await file(dir + "/acceptance.json", 65536));
    const lock = JSON.parse(await file(dir + "/verification-lock.json", 65536));
    if (lock?.version !== 1) return { status: "unknown", reason: "unsupported-lock" };
    if (digest(JSON.stringify(acceptance)) !== lock.contract)
      return { status: "stale", reason: "contract" };
    const [check] = acceptance.requirements;
    if (
      !(await scan()).checks.some((item) => item.id === check.id && item.command === check.command)
    )
      return { status: "stale", reason: "command" };
    const current = await draft(check.id, check.inputPaths);
    if (
      !isDeepStrictEqual(current.acceptance, acceptance) ||
      !isDeepStrictEqual(current.lock, lock)
    )
      return { status: "stale", reason: "inputs" };
    return { status: "not-run" };
  } catch {
    return { status: "unknown", reason: "unreadable-or-missing" };
  }
}

const [action = "scan", id, ...paths] = process.argv.slice(2);
try {
  if (!["scan", "draft", "audit"].includes(action))
    throw new Error("Expected scan, draft or audit");
  const result =
    action === "scan" ? await scan() : action === "draft" ? await draft(id, paths) : await audit();
  process.stdout.write(JSON.stringify(result) + "\n");
} catch {
  process.stderr.write(
    "Could not prepare check. Inspect the manifest, check ID and input files.\n",
  );
  process.exitCode = 1;
}
