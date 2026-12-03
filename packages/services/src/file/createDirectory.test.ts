import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChannelClient, ChannelServer, ProxyChannel, createQueuePair } from "@lcode/rpc";
import { IFileService } from "./file.js";
import { createFileService } from "./fileService.js";
import { validateCreateDirectoryName } from "./createDirectory.js";

test("validateCreateDirectoryName enforces single-segment names across platforms", () => {
  assert.equal(validateCreateDirectoryName("  my-app  ", "linux"), "my-app");
  assert.equal(validateCreateDirectoryName(".workspace", "linux"), ".workspace");
  assert.equal(validateCreateDirectoryName("项目 目录", "linux"), "项目 目录");
  // Linux allows colon and trailing dot, while Windows rejects them.
  assert.equal(validateCreateDirectoryName("v1:2.", "linux"), "v1:2.");

  for (const invalid of ["", "   ", ".", "..", "a/b", "a\\b", "a\0b", "a\nb", "x".repeat(256)]) {
    assert.throws(() => validateCreateDirectoryName(invalid, "linux"));
    assert.throws(() => validateCreateDirectoryName(invalid, "win32"));
  }
  for (const windowsInvalid of [
    "a:b",
    "a*b",
    "a?b",
    'a"b',
    "a<b",
    "a>b",
    "a|b",
    "dir.",
    "CON",
    "nul.txt",
  ]) {
    assert.throws(() => validateCreateDirectoryName(windowsInvalid, "win32"), {
      code: "EINVAL",
    });
  }
});

test("fileService.createDirectory creates a child directory atomically and rejects duplicates or invalid parents", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-create-dir-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createFileService();

  const created = await service.createDirectory!({ parentPath: root, name: "  new-project  " });
  assert.equal(created.path, join(root, "new-project"));
  assert.equal((await stat(created.path)).isDirectory(), true);

  // Dotfile folder is allowed as a single segment.
  const hidden = await service.createDirectory!({ parentPath: root, name: ".hidden-dir" });
  assert.equal(hidden.path, join(root, ".hidden-dir"));
  assert.equal((await stat(hidden.path)).isDirectory(), true);

  // Duplicate directory must fail with EEXIST.
  await assert.rejects(service.createDirectory!({ parentPath: root, name: "new-project" }), {
    code: "EEXIST",
  });

  // Duplicate file name must also fail with EEXIST.
  const filePath = join(root, "README.md");
  await writeFile(filePath, "hello");
  await assert.rejects(service.createDirectory!({ parentPath: root, name: "README.md" }), {
    code: "EEXIST",
  });

  // Parent path pointing to a file must fail with ENOTDIR.
  await assert.rejects(service.createDirectory!({ parentPath: filePath, name: "child" }), {
    code: "ENOTDIR",
  });

  // Missing parent path must fail with ENOENT without creating intermediate folders.
  await assert.rejects(
    service.createDirectory!({ parentPath: join(root, "missing-parent"), name: "child" }),
    { code: "ENOENT" },
  );

  // Relative parent path must fail with EINVAL.
  await assert.rejects(service.createDirectory!({ parentPath: "relative/parent", name: "child" }), {
    code: "EINVAL",
  });
});

test("fileService.createDirectory works across real RPC ProxyChannel and preserves error codes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-create-dir-rpc-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const [clientTransport, serverTransport] = createQueuePair();
  const server = new ChannelServer(serverTransport, "file-service-fixture");
  server.registerChannel(IFileService.channelName, ProxyChannel.fromService(createFileService()));
  const client = new ChannelClient(clientTransport);
  t.after(() => {
    client.dispose();
    server.dispose();
  });

  const remoteFileService = ProxyChannel.toService<IFileService>(
    client.getChannel(IFileService.channelName),
  );

  const created = await remoteFileService.createDirectory!({
    parentPath: root,
    name: "remote-app",
  });
  assert.equal(created.path, join(root, "remote-app"));
  assert.equal((await stat(created.path)).isDirectory(), true);

  await assert.rejects(
    remoteFileService.createDirectory!({ parentPath: root, name: "remote-app" }),
    { code: "EEXIST" },
  );

  await assert.rejects(
    remoteFileService.createDirectory!({ parentPath: root, name: "../escape" }),
    { code: "EINVAL" },
  );
});

test("legacy remote FileService without createDirectory surfaces Method not found across RPC", async (t) => {
  const [clientTransport, serverTransport] = createQueuePair();
  const server = new ChannelServer(serverTransport, "legacy-file-service-fixture");
  server.registerChannel(
    IFileService.channelName,
    ProxyChannel.fromService({
      readdir: async () => [],
    }),
  );
  const client = new ChannelClient(clientTransport);
  t.after(() => {
    client.dispose();
    server.dispose();
  });

  const remoteFileService = ProxyChannel.toService<IFileService>(
    client.getChannel(IFileService.channelName),
  );
  await assert.rejects(
    remoteFileService.createDirectory!({ parentPath: "/root", name: "demo" }),
    /Method not found: createDirectory/,
  );
});
