// Copyright 2026 Lemon (zcode-full). SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyReleaseInputs } from "./verify-release-inputs.mjs";
import { verifyReleaseVersion } from "./verify-release-version.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;
const USAGE =
  "Usage: pnpm verify:release-state [--tag=vX.Y.Z] [--version=X.Y.Z] | --tag-only --tag=vX.Y.Z [--version=X.Y.Z]";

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
export async function verifyReleaseState({ root = repoRoot, tag, tagOnly, expectedVersion } = {}) {
  if (tagOnly && tag === undefined) throw new Error("--tag-only requires --tag=vX.Y.Z");
  if (tag !== undefined && (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/u.test(tag)))
    throw new Error("Expected a release tag of the form vX.Y.Z");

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
  const tagRef = `refs/tags/${tag}`;
  const readHead = () => git(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const readTagOid = () => git(root, ["rev-parse", "--verify", tagRef]);
  const checkTagObject = () =>
    stage("tag-object", async () => {
      const oid = await readTagOid();
      const type = await git(root, ["cat-file", "-t", oid]);
      if (type !== "tag") throw new Error("Release requires an annotated tag");
      return { oid, type };
    });
  const checkTagTarget = (object, headCommit) =>
    stage("tag-target", async () => {
      // 中文依据：直接解引用固定的附注 tag 对象，避免二次解析可移动的 tag 或由 Shell 拆开参数。
      const commit = await git(root, ["rev-parse", "--verify", `${object.oid}^{commit}`]);
      if (headCommit !== undefined && commit !== headCommit)
        throw new Error(
          `Release tag ${tag} points to ${commit}, but the inspected HEAD is ${headCommit}. To verify the published commit, run pnpm verify:release-state --tag-only --tag=${tag}`,
        );
      return { commit };
    });

  const taggedObject = tagOnly ? await checkTagObject() : undefined;
  // 分支后续提交不代表历史发行树。旧 tag 核对只读取它实际指向的提交。
  const source = tagOnly
    ? await checkTagTarget(taggedObject)
    : await stage("head", async () => ({ commit: await readHead() }));
  await stage("version", async () => {
    const pkg = JSON.parse(await git(root, ["show", `${source.commit}:package.json`]));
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
  if (tag !== undefined && !tagOnly) {
    const object = await checkTagObject();
    await checkTagTarget(object, source?.commit);
  }
  await stage("inputs", () => verifyReleaseInputs({ root, source: source.commit }));
  if (tagOnly) {
    await stage("tag-unchanged", async () => {
      const oid = await readTagOid();
      if (oid !== taggedObject.oid)
        throw new Error(`Release tag ${tag} changed during verification`);
      return { oid };
    });
  } else {
    await stage("head-unchanged", async () => {
      const commit = await readHead();
      if (commit !== source.commit)
        throw new Error("HEAD changed during verification; rerun against current state");
      return { commit };
    });
  }
  return { ok: !failed, stages };
}

export async function runReleaseStateVerification(args) {
  const options = {};
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg === "--tag-only" && options.tagOnly === undefined) {
      options.tagOnly = true;
      continue;
    }
    const match = /^--(tag|version)=(.+)$/u.exec(arg);
    const key = match?.[1] === "tag" ? "tag" : "expectedVersion";
    if (!match || options[key] !== undefined) throw new Error(USAGE);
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
