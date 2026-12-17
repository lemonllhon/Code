import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { signPackagedLanguageServerAssets } from "./sign-lsp-runtime-assets.mjs";

test("signPackagedLanguageServerAssets signs all 4 native Mach-O LSP binaries and refreshes manifest sha256", async (t) => {
  const resourcesDir = await mkdtemp(join(tmpdir(), "lcode-sign-lsp-"));
  t.after(() => rm(resourcesDir, { recursive: true, force: true }));
  const lspRoot = join(resourcesDir, "glm", "packages", "language-servers");
  const bins = [
    ["phpantom", "phpantom/phpantom_lsp"],
    ["gopls", "gopls/gopls"],
    ["rust-analyzer", "rust-analyzer/rust-analyzer"],
    ["clangd", "clangd/bin/clangd"],
  ];
  for (const [, rel] of bins) {
    const file = join(lspRoot, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "unsigned-macho");
  }
  await writeFile(
    join(lspRoot, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      target: "darwin-arm64",
      servers: [
        ...bins.map(([id]) => ({ id, version: "1", sha256: "0".repeat(64) })),
        { id: "typescript", version: "1", sha256: "f".repeat(64) },
      ],
    }),
  );

  const calls = [];
  const signed = await signPackagedLanguageServerAssets({
    resourcesDir,
    identity: "Developer ID Fixture (ABC)",
    hardenedRuntime: true,
    secureTimestamp: true,
    run: async (command, args) => {
      calls.push([command, args]);
      if (args.includes("--force")) {
        await writeFile(args[args.length - 1], "signed-macho-payload");
      }
    },
  });

  assert.equal(signed.length, 4);
  assert.equal(calls.length, 8);
  for (let i = 0; i < 4; i++) {
    const signArgs = calls[i * 2][1];
    assert.ok(signArgs.includes("--timestamp"));
    assert.ok(!signArgs.includes("--timestamp=none"));
    assert.ok(signArgs.includes("runtime"));
    assert.ok(calls[i * 2 + 1][1].includes("--verify"));
  }
  const manifest = JSON.parse(await readFile(join(lspRoot, "manifest.json"), "utf8"));
  const expectedHash = createHash("sha256").update("signed-macho-payload").digest("hex");
  for (const [id] of bins) {
    assert.equal(manifest.servers.find((s) => s.id === id)?.sha256, expectedHash);
  }
  assert.equal(manifest.servers.find((s) => s.id === "typescript")?.sha256, "f".repeat(64));
});
