// Copyright 2026 Lemon (zcode-full). SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyReleaseInputs } from "./verify-release-inputs.mjs";
import { verifyReleaseVersion } from "./verify-release-version.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;

function failureExitCode(error) {
  const visited = new Set();
  while (error && !visited.has(error)) {
    if (Number.isInteger(error.code)) return error.code;
    visited.add(error);
    error = error.cause;
  }
  return 1;
}

function git(root, args) {
  return new Promise((done, reject) => {
    execFile(
      "git",
      args,
      { cwd: root, windowsHide: true, maxBuffer: MAX_GIT_OUTPUT_BYTES },
      (error, stdout) => (error ? reject(error) : done(stdout.trim())),
    );
  });
}

/** 只读阶段报告：原生 argv 的失败独立记录，不能被后续命令的退出码覆盖。 */
export async function verifyReleaseState({ root = repoRoot, tag, expectedVersion } = {}) {
  root = resolve(root);
  const stages = [];
  let failed = false;
  const stage = async (name, run) => {
    if (failed) {
      stages.push({ name, status: "skipped" });
      return;
    }
    try {
      const details = await run();
      stages.push({ name, status: "passed", details });
      return details;
    } catch (error) {
      failed = true;
      stages.push({
        name,
        status: "failed",
        exitCode: failureExitCode(error),
        error: error.message,
      });
    }
  };
  const head = await stage("head", async () => ({
    commit: await git(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
  }));
  await stage("version", async () => {
    const pkg = JSON.parse(await git(root, ["show", `${head.commit}:package.json`]));
    const version = verifyReleaseVersion({
      version: pkg.version,
      refType: tag ? "tag" : undefined,
      refName: tag,
    });
    if (expectedVersion !== undefined && expectedVersion !== version)
      throw new Error(
        `Expected version ${expectedVersion} does not match committed version ${version}`,
      );
    return { version };
  });
  if (tag !== undefined) {
    const object = await stage("tag-object", async () => {
      const oid = await git(root, ["rev-parse", "--verify", `refs/tags/${tag}`]);
      const type = await git(root, ["cat-file", "-t", oid]);
      if (type !== "tag") throw new Error("Release requires an annotated tag");
      return { oid, type };
    });
    await stage("tag-target", async () => {
      // 中文依据：带 ^{} 的 revision 直接作为 argv 传递，避免 PowerShell 把解引用表达式拆成空参数。
      const commit = await git(root, ["rev-parse", "--verify", `${object.oid}^{commit}`]);
      if (commit !== head.commit)
        throw new Error("Release tag does not point to the inspected HEAD");
      return { commit };
    });
  }
  await stage("inputs", () => verifyReleaseInputs({ root, source: head.commit }));
  await stage("head-unchanged", async () => {
    const commit = await git(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
    if (commit !== head.commit)
      throw new Error("HEAD changed during verification; rerun against current state");
    return { commit };
  });
  return { ok: !failed, stages };
}

export async function runReleaseStateVerification(args) {
  const options = {};
  for (const arg of args) {
    if (arg === "--") continue;
    const match = /^--(tag|version)=(.+)$/u.exec(arg);
    const key = match?.[1] === "tag" ? "tag" : "expectedVersion";
    if (!match || options[key] !== undefined)
      throw new Error("Usage: pnpm verify:release-state [--tag=vX.Y.Z] [--version=X.Y.Z]");
    options[key] = match[2];
  }
  const report = await verifyReleaseState(options);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runReleaseStateVerification(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
