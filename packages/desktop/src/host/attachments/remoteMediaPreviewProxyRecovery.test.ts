import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import type { IFileService } from "@lcode/services";
import { createRemoteMediaPreviewProxy } from "./remoteMediaPreviewProxy.js";

function createFakeFileService(payload: Uint8Array): IFileService {
  return {
    resolvePath: async ({ path }: { path: string }) => path,
    stat: async () => ({
      type: "file",
      size: payload.byteLength,
      mtimeMs: 1_000,
    }),
    readFileRange: async ({ offset, length }: { offset: number; length: number }) =>
      payload.slice(offset, offset + length),
  } as never;
}

test("RemoteMediaPreviewProxy unpins transient listen failure and recovers after unexpected server close", async (t) => {
  const bytes = new TextEncoder().encode("MP4DATA");
  const servers: Server[] = [];
  let failFirstListen = true;

  const proxy = createRemoteMediaPreviewProxy({
    fileService: createFakeFileService(bytes),
    scope: {
      kind: "remote",
      workspacePath: "/remote/workspace",
      workspaceIdentity: "ssh://host/remote/workspace",
      remoteSessionId: "remote-sess-1",
    },
    serverFactory() {
      const server = createServer();
      if (failFirstListen) {
        failFirstListen = false;
        const origListen = server.listen.bind(server);
        server.listen = (() => {
          queueMicrotask(() => {
            server.emit("error", Object.assign(new Error("bind EACCES"), { code: "EACCES" }));
          });
          return server;
        }) as typeof origListen;
      }
      servers.push(server);
      return server;
    },
  });
  t.after(async () => {
    await proxy.dispose();
  });

  // 1. 首次监听失败不应把 listeningPromise 永久钉死
  await assert.rejects(
    proxy.service.prepare({ path: "/remote/workspace/demo.mp4", expectedKind: "video" }),
    /EACCES/,
  );

  // 2. 下一次 prepare 应重新监听并正常提供流式预览
  const prep1 = await proxy.service.prepare({
    path: "/remote/workspace/demo.mp4",
    expectedKind: "video",
  });
  assert.equal(prep1.kind, "host-range-url");
  const res1 = await fetch(prep1.url);
  assert.equal(res1.status, 200);
  assert.equal(await res1.text(), "MP4DATA");

  // 3. 模拟运行期底层 Server 意外关闭，下一次 prepare 应自动重建新 Server 并重新监听
  const activeServer = servers.at(-1)!;
  await new Promise<void>((resolve) => activeServer.close(() => resolve()));
  assert.equal(activeServer.listening, false);

  const prep2 = await proxy.service.prepare({
    path: "/remote/workspace/demo.mp4",
    expectedKind: "video",
  });
  assert.equal(prep2.kind, "host-range-url");
  const res2 = await fetch(prep2.url);
  assert.equal(res2.status, 200);
  assert.equal(await res2.text(), "MP4DATA");
});
