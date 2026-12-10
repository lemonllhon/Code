import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 只创建临时合成历史，集成测试不访问真实供应商目录。 */
export async function writeCodexImportFixture(
  codexHome: string,
  workspacePath: string,
  ids: string[],
) {
  await mkdir(join(codexHome, "sessions"), { recursive: true });
  for (const id of ids) {
    const timestamp = "2025-10-01T00:00:00Z";
    await writeFile(
      join(codexHome, "sessions", `${id}.jsonl`),
      [
        {
          type: "session_meta",
          timestamp,
          payload: { id, cwd: workspacePath, source: "cli", timestamp },
        },
        { type: "event_msg", timestamp, payload: { type: "user_message", message: "question" } },
        {
          type: "event_msg",
          timestamp: "2025-10-01T00:01:40Z",
          payload: { type: "agent_message", message: "answer" },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n"),
    );
  }
  await writeFile(
    join(codexHome, "session_index.jsonl"),
    ids
      .map((id) =>
        JSON.stringify({
          id,
          thread_name: id,
          updated_at: "2025-10-01T00:01:40Z",
        }),
      )
      .join("\n"),
  );
}
