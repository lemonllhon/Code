import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBackupNetworkTransport } from "./backupNetworkTransport.js";
import { createGitBackupService } from "./gitBackupService.js";
import type { BackupProxyPolicy } from "#src/domains/settings/backup/contract.js";

test("backup policy persists and validates independent proxy modes (default / direct / custom)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-x06-backup-policy-"));
  const service = createGitBackupService(dir, { schedulerPollMs: 60_000 });
  try {
    assert.ok(service.getBackupState && service.configureBackupPolicy);
    const getBackupState = service.getBackupState;
    const configureBackupPolicy = service.configureBackupPolicy;
    const initial = await getBackupState();
    assert.equal(initial.policy.proxy, undefined);
    const { revision: r0, ...basePolicy } = initial.policy;

    const updated = await configureBackupPolicy(
      {
        ...basePolicy,
        proxy: { mode: "custom", httpProxy: "http://127.0.0.1:7890" },
      },
      r0,
    );
    assert.deepEqual(updated.proxy, {
      mode: "custom",
      httpProxy: "http://127.0.0.1:7890",
    });

    const { revision: r1, ...updatedPolicy } = updated;
    await assert.rejects(
      async () =>
        await configureBackupPolicy(
          {
            ...updatedPolicy,
            proxy: { mode: "custom", httpProxy: "ftp://127.0.0.1:21" },
          },
          r1,
        ),
      /http, https, or socks/i,
    );

    const direct = await configureBackupPolicy(
      {
        ...updatedPolicy,
        proxy: { mode: "direct" },
      },
      r1,
    );
    assert.deepEqual(direct.proxy, { mode: "direct" });
    const reloaded = await getBackupState();
    assert.deepEqual(reloaded.policy.proxy, { mode: "direct" });
  } finally {
    service.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("createBackupNetworkTransport routes custom mode via loopback HTTP proxy and default via baseFetch", async () => {
  let proxyReceivedUrl = "";
  const proxyServer = createServer((req, res) => {
    proxyReceivedUrl = req.url ?? "";
    res.statusCode = 200;
    res.setHeader("content-type", "text/plain");
    res.end("via-backup-proxy");
  });
  await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const address = proxyServer.address();
  assert.ok(address && typeof address !== "string");
  const proxyUrl = `http://127.0.0.1:${address.port}`;

  let currentProxy: BackupProxyPolicy | undefined = { mode: "default" };
  let baseFetchCalls = 0;
  const transport = createBackupNetworkTransport({
    readProxy: async () => currentProxy,
    baseFetch: async () => {
      baseFetchCalls += 1;
      return new Response("via-base-fetch", { status: 200 });
    },
  });

  try {
    const defaultRes = await transport.fetch("http://example.invalid/backup");
    assert.equal(await defaultRes.text(), "via-base-fetch");
    assert.equal(baseFetchCalls, 1);

    currentProxy = { mode: "custom", httpProxy: proxyUrl };
    const customRes = await transport.fetch("http://backup.example.test/object-key");
    assert.equal(await customRes.text(), "via-backup-proxy");
    assert.ok(proxyReceivedUrl.includes("backup.example.test/object-key"));
    assert.equal(baseFetchCalls, 1);
  } finally {
    transport.dispose();
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
  }
});
