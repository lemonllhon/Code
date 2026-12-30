import { BashOutputSchema, BashBatchOutputSchema } from "@lcode/contracts";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { ToolExecutionResult } from "../deps.js";
import { isErrorForToolResult } from "../helpers/tool-result.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

const NOTES = {
  edit: "Check the affected path against the goal, including failure cases and the original reproducer where applicable.",
  failure:
    "A command returned a nonzero code. Check its meaning and distinguish an expected result from a real failure before retrying.",
  repeat:
    "Two command batches returned nonzero codes. If unexpected, revisit the shared assumption and choose a discriminating check before retrying.",
  unknown:
    "Command outcome unverified. Distinguish pending, interrupted or missing evidence from success. Respect cancellation and approval boundaries.",
  evidence:
    "A clean exit alone does not prove the requested outcome. Separate verified results, failures and untested paths.",
};

type Note = keyof typeof NOTES;
export type TaskGuidance = {
  anchor: RuntimeMessageEntry;
  entry?: RuntimeMessageEntry;
  skillVisible: boolean;
  feedback?: TaskFeedback;
};
type TaskFeedback = {
  seen: Set<Note>;
  byResult: WeakMap<RuntimeMessageEntry, RuntimeMessageEntry>;
  previousFailure: boolean;
};
type Result = Pick<ToolExecutionResult, "toolName" | "success" | "output" | "fileMutation">;
type Outcome = "failure" | "unknown" | "completed" | "blocked";

function outcome(result: Result): Outcome {
  // 工具成功只代表收到回执。取消、后台和不完整回执都不能作为检查通过或失败重试的依据。
  if (!result.success) return "blocked";
  if (result.toolName === "Bash") {
    const out = BashOutputSchema.safeParse(result.output).data;
    if (
      !out ||
      out.interrupted ||
      out.timedOut ||
      out.cancelled ||
      out.backgroundTaskId ||
      out.signal ||
      out.failureType ||
      out.exitCode === undefined ||
      (out.status && out.status !== "completed" && out.status !== "failed")
    )
      return "unknown";
    if (out.exitCode !== 0) return "failure";
    return out.status === "failed" ? "unknown" : "completed";
  }
  const out = BashBatchOutputSchema.safeParse(result.output).data;
  if (!out || !out.totalJobs || out.jobs.length !== out.totalJobs || out.status === "cancelled")
    return "unknown";
  if (
    out.jobs.some(
      (job) =>
        (job.status === "failed" || job.status === "completed") &&
        job.exitCode !== undefined &&
        job.exitCode !== 0,
    )
  )
    return "failure";
  return out.status === "completed" &&
    out.totalJobs === out.succeededJobs &&
    !out.failedJobs &&
    !out.skippedJobs &&
    out.jobs.every((job) => job.status === "completed" && job.exitCode === 0)
    ? "completed"
    : "unknown";
}

export function observeTaskResults(state: RegularTurnLoopState, results: readonly Result[]) {
  const hint = state.taskGuidance;
  if (!hint || state.currentUserMessageId !== state.userMessageId || !results.length) return;
  const anchor = state.turnRequestState.entries.at(-1);
  if (!anchor || anchor === hint.anchor) return;
  // 执行器仅在写入提交后记录 fileMutation，不能从工具名或模型可见输出推断发生了改动。
  const edited = results.some(
    (result) =>
      result.fileMutation &&
      ["Edit", "Write", "ApplyPatch"].includes(result.toolName) &&
      !isErrorForToolResult(result),
  );
  // 未识别的请求在首次成功写入前保持静默，既不计入探查命令，也不积累失败次数。
  if (!hint.entry && !edited && !hint.feedback) return;
  const commands = results.filter(
    (item) => item.toolName === "Bash" || item.toolName === "BashBatch",
  );
  if (!edited && !commands.length) return;
  const feedback: TaskFeedback = (hint.feedback ??= {
    seen: new Set<Note>(),
    byResult: new WeakMap(),
    previousFailure: false,
  });
  if (feedback.byResult.has(anchor)) return;
  const notes: string[] = [];
  function add(kind: Note) {
    if (feedback.seen.has(kind)) return;
    feedback.seen.add(kind);
    notes.push(NOTES[kind]);
  }
  if (edited) add("edit");
  if (commands.length) {
    const statuses = commands.map(outcome);
    // 同一步的并行失败只算一次，独立读取不重置连续命令结果。
    const failed = statuses.includes("failure");
    if (failed) add(feedback.previousFailure ? "repeat" : "failure");
    else if (statuses.includes("unknown")) add("unknown");
    else if (
      !statuses.includes("blocked") &&
      (feedback.seen.has("edit") || feedback.seen.has("failure"))
    )
      add("evidence");
    feedback.previousFailure = failed;
  }
  if (notes.length)
    feedback.byResult.set(
      anchor,
      systemReminderAttachmentEntry(
        "prompt_attachment",
        "Within the authorized scope: " + notes.join(" "),
      ),
    );
}
