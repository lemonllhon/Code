import { readFile } from "node:fs/promises";
import path from "node:path";
import { posix } from "./policy.mjs";

export function legacyProductionFile(relative) {
  // 此文件由 browser-use-plugin 的 esbuild 构建生成，并由包自己的 .gitignore 排除。
  if (relative === "apps/lcode-cli/packages/browser-use-plugin/scripts/browser-client.mjs")
    return false;
  return !/(?:^|\/)(?:__tests__|tests?|fixtures?|out|dist|build)\/|\.(?:test|spec)\.|\.d\.[cm]?ts$/u.test(
    relative,
  );
}

export function sourceLineCount(source) {
  return source.split("\n").length - Number(!source.length || source.endsWith("\n"));
}

export async function checkLegacyFileLimits({ cwd, policy, modulesByFile, changed, violation }) {
  if (!policy.global.legacyFileLimits) return { registered: 0, violations: [] };
  const limits = JSON.parse(
    await readFile(path.resolve(cwd, policy.global.legacyFileLimits), "utf8"),
  );
  for (const [file, limit] of Object.entries(limits)) {
    if (!Number.isSafeInteger(limit) || limit <= policy.global.maxFileLines) {
      throw new Error(`Invalid legacy file limit for ${file}`);
    }
  }
  const files = [...modulesByFile].filter(
    ([file, module]) =>
      module &&
      !module.managed &&
      (!changed || changed.has(file)) &&
      legacyProductionFile(posix(path.relative(cwd, file))),
  );
  const violations = [];
  // 历史体量检查只需行数，分批读取，避免同时打开所有源码或构造整仓 AST。
  for (let index = 0; index < files.length; index += 32) {
    await Promise.all(
      files.slice(index, index + 32).map(async ([file, module]) => {
        const relative = posix(path.relative(cwd, file));
        const max = limits[relative] ?? policy.global.maxFileLines;
        const lines = sourceLineCount(await readFile(file, "utf8"));
        if (lines > max)
          violations.push(
            violation({
              rule: "max-file-lines",
              file,
              module,
              detail: String(lines),
              message: `文件 ${lines} 行，超过该路径上限 ${max} 行`,
            }),
          );
      }),
    );
  }
  return { registered: Object.keys(limits).length, violations };
}
