import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadUserLsp } from "@lcode/adapters/lsp";
import { encodeProjectNativeValue, lspBatchResultSchema } from "@lcode/shared";
import { ProjectNativeServer } from "./project-native-server.js";

// 使用构建产物和隔离的目标端配置，覆盖远程协议的序列化与目标身份绑定。
test("project native Vue returns component symbols and binds each batch to the target session", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "lcode-vue-native-"));
  const workspacePath = join(fixture, "app");
  const configPath = join(fixture, "user.json");
  const seen: unknown[] = [];
  const server = new ProjectNativeServer(undefined, async () => {
    const manager = await loadUserLsp({ configPath });
    assert.ok(manager?.queryBatch);
    return {
      ...manager,
      queryBatch(request, options) {
        seen.push([request.workspaceRoot, request.workspaceIdentity, request.remoteSessionId]);
        return manager.queryBatch!(request, options);
      },
    };
  });
  t.after(async () => {
    await server.close();
    await rm(fixture, { recursive: true, force: true, maxRetries: 3 });
  });
  await mkdir(workspacePath);
  const entry = fileURLToPath(
    new URL("../../../cli/dist/packages/language-servers/vue/lib/server.cjs", import.meta.url),
  );
  await writeFile(
    configPath,
    JSON.stringify({
      lsp: {
        enabled: true,
        trustedRoots: [workspacePath],
        servers: [
          {
            id: "vue",
            command: process.execPath,
            args: [entry, "--stdio"],
            extensions: { ".vue": "vue" },
          },
        ],
      },
    }),
  );
  const filePath = "Card.vue";
  await writeFile(
    join(workspacePath, filePath),
    [
      '<script setup lang="ts">',
      "defineProps<{ title: string }>()",
      "const count = 42 as const",
      "</script>",
      "<template>{{ count }}</template>",
    ].join("\n"),
  );
  const items = [
    { operation: "documentSymbol", position: { line: 0, character: 0 } },
    { operation: "hover", position: { line: 2, character: 6 } },
  ];
  for (const [workspaceIdentity, remoteSessionId] of [
    ["member-a", "session-a"],
    ["member-b", "session-b"],
  ] as const) {
    const response = await server.call({
      workspace: {
        workspacePath,
        workspaceKey: workspaceIdentity,
        workspaceIdentity,
        remoteSessionId,
      },
      request: {
        ownerId: workspaceIdentity,
        callId: crypto.randomUUID(),
        routeToken: "verified",
        operation: {
          port: "lsp",
          method: "queryBatch",
          args: [encodeProjectNativeValue({ filePath, items })],
        },
      },
    });
    const [symbols, hover] = lspBatchResultSchema.parse(response);
    assert.ok(symbols?.ok && symbols.result.locations?.some((item) => item.name === "prop.title"));
    assert.ok(hover?.ok && hover.result.hover?.text.includes("42"));
    assert.deepEqual(seen.at(-1), [workspacePath, workspaceIdentity, remoteSessionId]);
  }
});
