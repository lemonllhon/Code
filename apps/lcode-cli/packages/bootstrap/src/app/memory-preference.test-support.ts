import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type test from "node:test";

// 避免真实系统目录与提权差异，仅拒绝测试项目的 mkdir。选址、登记、抽取和 SQLite 都走真实链路。
export function denyProjectMemoryDirectory(
  t: test.TestContext,
  workspacePath: string,
  includeProfile = false,
) {
  const targets = [join(workspacePath, ".lcode")];
  if (includeProfile) targets.push(join(workspacePath, "profile"));
  const mkdir = fs.mkdir;
  const mock = t.mock.method(fs, "mkdir", (async (path, options) => {
    if (typeof path === "string" && targets.includes(path))
      throw Object.assign(new Error("fixture denied mkdir"), { code: "EPERM", path });
    return mkdir(path, options);
  }) as typeof fs.mkdir);
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
}
