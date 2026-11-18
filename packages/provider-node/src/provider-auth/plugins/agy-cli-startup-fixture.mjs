// 仅测试本地 ACP 等待点；不联网、不读取真实凭据、不发送模型请求。
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
const args = process.argv.slice(2);
if (args.includes("--help")) {
  process.stdout.write("--settings --include-default-customizations --disable-telemetry\n");
} else if (args.includes("models")) {
  process.stdout.write("gemini-fixture  Gemini fixture\n");
} else if (args.includes("acp")) {
  const mode = await readFile(new URL("./startup-mode", import.meta.url), "utf8");
  const send = (id, result) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  process.stderr.write(
    "fixture-private-token private-account@example.test https://user:pass@proxy.invalid\n",
  );
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (method === "initialize") {
      if (mode === "exit") return process.exit(7);
      if (mode === "initialize") return;
      return send(id, {
        protocolVersion: 1,
        agentInfo: { name: "fixture", version: "1.5.11" },
        agentCapabilities: {},
      });
    }
    if (method === "session/new") {
      if (mode === "session_new") return;
      return send(id, {
        sessionId: "fixture-session",
        models: {
          currentModelId: mode === "model_select" ? "fixture-other" : "gemini-fixture",
          availableModels: [{ modelId: "gemini-fixture", name: "Fixture model" }],
        },
      });
    }
    if (method === "session/set_model" && mode === "model_select") return;
    if (method === "session/prompt") throw new Error("Fixture must never receive a prompt");
    send(id, {});
  });
}
