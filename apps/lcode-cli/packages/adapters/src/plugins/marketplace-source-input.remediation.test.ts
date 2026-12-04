import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseMarketplaceSourceInput } from "./marketplace-source-input.js";
import { findMarketplaceManifestPath } from "./marketplace-files.js";
import { parseConfigFileToRuntimePatchWithDiagnostics } from "../config/schema.js";
import { connectionKey } from "../mcp/pool-identity.js";

test("marketplace source input strips quotes and normalizes GitHub trailing slash / tree / blob URLs", async () => {
  assert.deepEqual(
    await parseMarketplaceSourceInput('"https://github.com/acme/plugins/"'),
    {
      source: "git",
      url: "https://github.com/acme/plugins.git",
    },
  );
  assert.deepEqual(
    await parseMarketplaceSourceInput("'https://github.com/acme/plugins/tree/main/catalog'"),
    {
      path: "catalog",
      ref: "main",
      repo: "acme/plugins",
      source: "github",
    },
  );
  assert.deepEqual(
    await parseMarketplaceSourceInput(
      "https://github.com/acme/plugins/blob/dev/.lcode-plugin/marketplace.json",
    ),
    {
      path: ".lcode-plugin/marketplace.json",
      ref: "dev",
      repo: "acme/plugins",
      source: "github",
    },
  );
});

test("findMarketplaceManifestPath discovers .lcode-plugin and .codex-plugin marketplace manifests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-mkt-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const lcodeDir = join(root, "lcode-repo");
  await mkdir(join(lcodeDir, ".lcode-plugin"), { recursive: true });
  const lcodeManifest = join(lcodeDir, ".lcode-plugin", "marketplace.json");
  await writeFile(lcodeManifest, "{}", "utf8");
  assert.equal(findMarketplaceManifestPath(lcodeDir), lcodeManifest);

  const codexDir = join(root, "codex-repo");
  await mkdir(join(codexDir, ".codex-plugin"), { recursive: true });
  const codexManifest = join(codexDir, ".codex-plugin", "marketplace.json");
  await writeFile(codexManifest, "{}", "utf8");
  assert.equal(findMarketplaceManifestPath(codexDir), codexManifest);
});

test("config schema normalizes streamableHttp MCP server type to http and pool-identity isolates stdio cwd", () => {
  const parsed = parseConfigFileToRuntimePatchWithDiagnostics({
    mcp: {
      servers: {
        remoteSrv: {
          type: "streamableHttp",
          url: "https://example.test/mcp",
        },
      },
    },
  });
  assert.equal(parsed.config.mcp?.servers?.remoteSrv?.type, "http");

  const keyA = connectionKey({
    config: { type: "stdio", command: "node", args: ["srv.js"] },
    connectOptions: { workingDirectory: "/workspace-a" },
    leaseId: "protocol-settings",
    serverName: "local-tool",
  });
  const keyB = connectionKey({
    config: { type: "stdio", command: "node", args: ["srv.js"] },
    connectOptions: { workingDirectory: "/workspace-b" },
    leaseId: "protocol-settings",
    serverName: "local-tool",
  });
  assert.notEqual(keyA, keyB);
});
