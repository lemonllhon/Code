import assert from "node:assert/strict";
import test from "node:test";
import { taskOutputToolEntry } from "./task-output.js";

test("TaskOutput respects budgets on either side of the full path hint length", () => {
  const file = "logs/task.log";
  const hint = `[Truncated. Full output: ${file}]\n\n`;
  const output = "0123456789".repeat(25);
  for (const limit of [1, hint.length - 1, hint.length, hint.length + 1, output.length]) {
    const prior = process.env.TASK_MAX_OUTPUT_LENGTH;
    process.env.TASK_MAX_OUTPUT_LENGTH = String(limit);
    try {
      const rendered = taskOutputToolEntry.formatModelContent!({
        retrieval_status: "success",
        task: { task_id: "task", task_type: "local_bash", status: "completed", description: "", output, outputFile: file },
      });
      assert.equal(typeof rendered, "string");
      const content = String(rendered).match(/<output>\n([\s\S]*)\n<\/output>/)?.[1];
      assert.equal(content, limit === output.length ? output : limit <= hint.length ? output.slice(-limit) : hint + output.slice(-1));
    } finally {
      if (prior === undefined) delete process.env.TASK_MAX_OUTPUT_LENGTH;
      else process.env.TASK_MAX_OUTPUT_LENGTH = prior;
    }
  }
});
