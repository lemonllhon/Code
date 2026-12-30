import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// 仅固化该属性依赖的函数。更新摘要前须重新核对模型和跨连接运行时回放。
const sources = [
  {
    id: "start",
    events: ["goalVerifyStart"],
    file: "core/src/runtime/methods/target-completion-verification.ts",
    start: "export async function verifyActiveTargetCompletionForContinuation(",
    end: "async function verifyTargetCompletion(",
    sha256: "e7d81da04bca89d76a5d8149876c2b046b94c7dfbf22f152a66c84d43416fbf2",
  },
  {
    id: "controls",
    events: ["pauseGoal", "resumeGoal"],
    file: "bootstrap/src/lcode-protocol-v4/commands/handlers/goal-compact.ts",
    start: "async function pauseGoal(",
    end: "export const goalCompactHandlers =",
    sha256: "fc3fe908f993031fb8566af0252e91489540276007643f56fd1fdc84de97b16d",
  },
  {
    id: "commit",
    events: ["goalVerifyPass"],
    file: "core/src/runtime/methods/target-completion-commit.ts",
    start: "export async function commitVerifiedGoalCompletion(",
    end: "async function rejectStrictCompletion(",
    sha256: "55dd4ac8650b6c413a473075faa12c91f7dbe4cb64c427e892daacd9101a14a9",
  },
  {
    id: "status",
    events: ["pauseGoal", "resumeGoal", "goalVerifyPass"],
    file: "adapters/src/storage/session-target-status.ts",
    start: "export function updateSessionTargetStatus(",
    sha256: "d5d90ce0e230860728706addc5708e9444dc4a49ec34cf9a5f92a945f73ff85b",
  },
];

export async function inspectSources(read = (url) => readFile(url, "utf8")) {
  return Promise.all(
    sources.map(async ({ id, events, file, start, end, sha256 }) => {
      const path = "apps/lcode-cli/packages/" + file;
      const text = (await read(new URL("../../../" + path, import.meta.url))).replaceAll(
        "\r\n",
        "\n",
      );
      const from = text.indexOf(start);
      const to = end ? text.indexOf(end) : text.length;
      const link = { id, events, path };
      if (
        from < 0 ||
        from !== text.lastIndexOf(start) ||
        to <= from ||
        (end && to !== text.lastIndexOf(end))
      ) {
        return { ...link, current: false, reason: "missing or ambiguous function boundary" };
      }
      const line = text.slice(0, from).split("\n").length;
      const body = text.slice(from, to).trimEnd();
      const digest = createHash("sha256").update(body).digest("hex");
      return {
        ...link,
        line,
        endLine: line + body.split("\n").length - 1,
        sha256: digest,
        current: digest === sha256,
      };
    }),
  );
}
