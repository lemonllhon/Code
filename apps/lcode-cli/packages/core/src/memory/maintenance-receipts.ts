import type { VerifiedChange } from "./explicit-maintenance-tool.js";
import type { MaintenanceAudit } from "./maintenance-audit.js";
import type { RecallSummary } from "./maintenance-recall-summary.js";

function path(name: string) {
  return "`" + name.replaceAll("`", "ˋ").replace(/[\u202A-\u202E\u2066-\u2069]/gu, "�") + "`";
}
function list(names: string[]) {
  return names.slice(0, 6).map(path).join(", ") + (names.length > 6 ? " …" : "");
}

function indexStatus(en: boolean, a: MaintenanceAudit) {
  if (a.index === "unverified")
    return en
      ? "MEMORY.md unverified (incomplete inventory, read or parsing)"
      : "MEMORY.md 未能核验（清单、读取或解析不完整）";
  const labels = en
    ? ["unindexed", "broken", "duplicate", "invalid"]
    : ["未索引", "失效", "重复", "异常"];
  const issues = [a.unindexed, a.broken, a.duplicate].map(
    (names, i) => labels[i] + " " + names.length + (names.length ? " · " + list(names) : ""),
  );
  issues.push(labels[3] + " " + a.invalid);
  return (
    "MEMORY.md" +
    (a.index === "missing" ? (en ? " missing" : " 缺失") : "") +
    " · " +
    issues.join(" / ")
  );
}

export function formatMaintenancePreflight(
  en: boolean,
  a: MaintenanceAudit,
  summary: RecallSummary,
) {
  const lines = [indexStatus(en, a)];
  const groups = a.overlapCandidates;
  const stats = [groups.length, a.missingMetadata.length, a.unchecked];
  lines.push(
    (en
      ? ["Possible overlaps", "Incomplete headers", "Unchecked topics"]
      : ["疑似重叠组", "文件头待补全", "未能预检"]
    )
      .map(
        (label, i) =>
          label +
          " " +
          stats[i] +
          (i === 1 && a.missingMetadata.length ? " · " + list(a.missingMetadata) : ""),
      )
      .join(" · "),
  );
  for (const group of groups.slice(0, 4)) lines.push("- " + list(group));
  if (summary.status === "observed") {
    const { turns, entries, characters, top } = summary;
    lines.push(
      en
        ? "Session recall history · " +
            turns +
            " turns · " +
            entries +
            " injections · " +
            characters +
            " characters (not savings)"
        : "当前会话历史召回 · " +
            turns +
            " 轮 · " +
            entries +
            " 次注入 · 累计 " +
            characters +
            " 字符（不代表节省量）",
    );
    lines.push(
      top
        .slice(0, 5)
        .map((f) => path(f.fileName) + " × " + f.count)
        .join(" · "),
    );
    const pair = summary.pairs[0];
    if (pair)
      lines.push(
        (en ? `Recalled together in ${pair.count} turns` : `共同召回 ${pair.count} 轮`) +
          " · " +
          list(pair.files),
      );
  } else {
    const status = en
      ? { disabled: "off", empty: "no matching records", unavailable: "unavailable" }
      : { disabled: "未开启观察", empty: "无匹配记录", unavailable: "观察记录不可用" };
    lines.push((en ? "Session recall history · " : "当前会话历史召回 · ") + status[summary.status]);
  }
  return lines.join("\n\n");
}

export function formatMaintenanceAudit(
  en: boolean,
  before: MaintenanceAudit,
  after: MaintenanceAudit,
  changes: VerifiedChange[],
) {
  const lines = [en ? "**Project Memory audit**" : "**项目记忆复核**"];
  const bytes =
    before.markdownBytes === null || after.markdownBytes === null
      ? null
      : after.markdownBytes - before.markdownBytes;
  lines.push(
    (en ? "Verified changes " : "已核验变更 ") +
      changes.length +
      (bytes === null
        ? ""
        : (en ? " · Markdown size change " : " · Markdown 大小变化 ") +
          (bytes > 0 ? "+" : "") +
          bytes +
          " B"),
  );
  const labels = en
    ? {
        write: "Wrote",
        delete_empty: "Removed empty file",
        retire_merged: "Merged",
        retire_invalid: "Retired",
      }
    : {
        write: "写入",
        delete_empty: "清理空文件",
        retire_merged: "合并",
        retire_invalid: "退役失效文件",
      };
  const operations = changes.map(
    (c) =>
      "- " + labels[c.action] + " " + path(c.fileName) + (c.target ? " → " + path(c.target) : ""),
  );
  const counts = new Map<string, number>();
  for (const line of operations) counts.set(line, (counts.get(line) ?? 0) + 1);
  if (operations.length)
    lines.push([...counts].map(([line, n]) => (n === 1 ? line : line + " × " + n)).join("\n"));
  lines.push(indexStatus(en, after));
  return lines.join("\n\n");
}
