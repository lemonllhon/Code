// 只在测试临时目录由受控 AGY_PATH 启动；不连接 Google，不执行任何工具。
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const args = process.argv.slice(2);
const log = new URL("./calls.jsonl", import.meta.url);
if (args.includes("--help")) {
  process.stdout.write("--settings --include-default-customizations --disable-telemetry\n");
} else if (args.includes("--version")) {
  process.stdout.write(
    await readFile(new URL("./cli-version", import.meta.url), "utf8").catch(() => "1.5.20"),
  );
} else if (args.includes("/usage") || args[0] === "usage") {
  await appendFile(new URL("./usage-commands.jsonl", import.meta.url), JSON.stringify(args) + "\n");
  const disabled = await readFile(new URL("./usage-disabled", import.meta.url), "utf8").then(
    () => true,
    () => false,
  );
  const error = disabled
    ? "PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."
    : "Please verify your account in your browser to continue: https://example.invalid/private-challenge";
  process.stdout.write(JSON.stringify({ status: "ERROR", error }));
  process.exitCode = 1;
} else if (args.includes("models")) {
  const mode = await readFile(new URL("./catalog-mode", import.meta.url), "utf8").catch(() => "");
  if (mode === "verify") {
    process.stderr.write(
      "Eligibility check failed: Please verify your account in your browser to continue: https://example.invalid/private-challenge",
    );
    process.exit(1);
  }
  if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 1600));
  process.stdout.write("gemini-fixture  Gemini fixture\ngemini-3.1-flash-image  Gemini Image\n");
} else if (args.includes("acp")) {
  let session = "fixture-session";
  let permissionPrompt;
  let mcp;
  let sequence = 0;
  const pending = new Map();
  const send = (message) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const control = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const startMcp = async () => {
    mcp = spawn("nc", ["127.0.0.1", process.env.AGY_BRIDGE_CONTROL_PORT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    mcp.once("error", (error) => {
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    });
    createInterface({ input: mcp.stdout }).on("line", (line) => {
      const message = JSON.parse(line),
        p = pending.get(message.id);
      if (p) {
        pending.delete(message.id);
        if (message.error) p.reject(new Error(message.error.message));
        else p.resolve(message.result);
      }
    });
    await control("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "fixture", version: "1" },
    });
    return control("tools/list");
  };
  process.stdin.once("end", () => mcp?.stdin.end());
  const update = (text, sessionUpdate = "agent_message_chunk") =>
    send({
      method: "session/update",
      params: {
        sessionId: session,
        update: { sessionUpdate, content: { type: "text", text } },
      },
    });
  const advertise = (sessionId, name) =>
    send({
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "available_commands_update", availableCommands: [{ name }] },
      },
    });
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, method, params, result } = JSON.parse(line);
    await appendFile(
      log,
      JSON.stringify({
        method,
        params,
        home: process.env.HOME,
        pid: process.pid,
        proxy: process.env.HTTPS_PROXY,
        noProxy: process.env.NO_PROXY,
      }) + "\n",
    );
    if (id === "fixture-permission-check" && !method) {
      update("Permission outcome: " + JSON.stringify(result));
      return send({ id: permissionPrompt, result: { stopReason: "end_turn" } });
    }
    if (method === "initialize")
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "fixture-agy", version: "1.5.9" },
          agentCapabilities: {
            promptCapabilities: {
              embeddedContext: await readFile(new URL("./embedded-context", import.meta.url)).then(
                () => true,
                () => false,
              ),
            },
          },
        },
      });
    if (method === "session/new") {
      session = "fixture-" + process.pid;
      if (process.env.AGY_BRIDGE_TOKEN) await startMcp();
      advertise(session, "fixture-skill");
      advertise("foreign-session", "foreign-only");
      return send({
        id,
        result: {
          sessionId: session,
          models: {
            currentModelId: "gemini-fixture",
            availableModels: [
              { modelId: "gemini-3.1-flash-image", name: "Image" },
              { modelId: "gemini-fixture", name: "Gemini fixture" },
            ],
          },
        },
      });
    }
    if (method === "session/prompt") {
      const text = JSON.stringify(params.prompt);
      if (text.includes("fixture-permission")) {
        permissionPrompt = id;
        return send({
          id: "fixture-permission-check",
          method: "session/request_permission",
          params: {
            sessionId: session,
            toolCall: { title: "Run shell command", kind: "execute" },
            options: [
              { kind: "allow_once", optionId: "allow" },
              { kind: "reject_once", optionId: "deny" },
            ],
          },
        });
      }
      if (text.includes("fixture-wait")) return;
      if (text.includes("fixture-disabled-new") || text.includes("fixture-capacity-busy")) {
        const notice = text.includes("fixture-disabled-new")
          ? "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product."
          : "Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model fixture on the server)";
        update("\n⚠ " + notice.slice(0, 25));
        update(notice.slice(25) + "\n");
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("fixture-empty")) return send({ id, result: { stopReason: "end_turn" } });
      if (text.includes("fixture-thought-only")) {
        update("fixture thought", "agent_thought_chunk");
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("fixture-silent-after-lookup")) {
        // 原请求必须消费工具结果才能结束。冷恢复只使用历史，重复发起工具会暴露为额外的 tool_use。
        if (text.includes("fixture-completed-lookup")) update("Recovered lookup result");
        else await control("tools/call", { name: "lookup", arguments: { value: 7 } });
        return send({ id, result: { stopReason: "end_turn" } });
      }
      if (text.includes("fixture-schema")) {
        update(JSON.stringify((await control("tools/list")).tools));
      } else if (text.includes("fixture-slash")) {
        const result = await control("tools/call", {
          name: "lookup",
          arguments: {
            values: ["/\u2060learn", "/\u2060fixture-skill", "/\u2060plan", "/\u2060untouched"],
          },
        });
        update("Tool answered: " + JSON.stringify(result));
      } else if (text.includes("Client tool calls that were still running have finished")) {
        update("Late tool continued: " + text);
      } else if (
        text.includes("fixture-hang-after-tool-result") &&
        !text.includes("fixture-hang-tool-output")
      ) {
        await control("tools/call", { name: "lookup", arguments: { value: 7 } });
        update("Partial output before stall");
        return;
      } else if (text.includes("fixture-tool")) {
        const result = await control("tools/call", { name: "lookup", arguments: { value: 7 } });
        update("Tool answered: " + JSON.stringify(result));
      } else update("Fixture nonempty answer");
      return send({ id, result: { stopReason: "end_turn" } });
    }
    if (method === "session/set_model" && params.modelId !== "gemini-fixture")
      return send({ id, error: { code: -32602, message: "Unknown model" } });
    if (id !== undefined) send({ id, result: {} });
  });
} else {
  process.stderr.write("Unsupported fixture invocation: " + fileURLToPath(import.meta.url));
  process.exitCode = 1;
}
