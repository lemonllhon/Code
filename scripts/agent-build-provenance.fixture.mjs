import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { languageServerFilesFor } from "./language-server-assets.mjs";
import { offlineEntries } from "./offline-lsp/index.mjs";
import { dirname, resolve } from "node:path";
import {
  AGENT_CONTEXT_SOURCE_FILES,
  agentBuildMarker,
  agentBuildProvenance,
} from "./agent-build-provenance.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
export async function copyAgentProvenanceInputs(root, platformKey = "win32-x64") {
  if (resolve(root) === repoRoot) throw new Error("Build fixture must use an isolated directory");
  const payload = "fixture language server asset";
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const servers = [
    // 构建夹具必须与发布清单等长，否则在核验被测插件之前就因缺失语言服务退出。
    ...Object.keys(offlineEntries),
    "yaml",
    "xml",
    "typescript",
    "basedpyright",
    "vue",
    "phpantom",
    "rust-analyzer",
    "gopls",
    "clangd",
  ].map((id) => ({ id, sha256, version: "1", license: "MIT", source: "fixture" }));
  for (const file of languageServerFilesFor(platformKey)) {
    const target = resolve(root, "apps/lcode-cli/packages/cli/dist", file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(
      target,
      file === "packages/language-servers/manifest.json"
        ? JSON.stringify({ schemaVersion: 1, target: platformKey, servers })
        : payload,
    );
  }
  for (const path of AGENT_CONTEXT_SOURCE_FILES) {
    const target = resolve(root, path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(resolve(repoRoot, path), target);
  }
}

/** Only synthetic fixture bundles are stamped here; actual bundles must carry their own marker. */
export async function stampFixtureAgentBundle(root, bundlePath) {
  if (resolve(root) === repoRoot) throw new Error("Cannot stamp a real Agent bundle as a fixture");
  const contents = await readFile(bundlePath, "utf8");
  await writeFile(bundlePath, `${agentBuildMarker(await agentBuildProvenance(root))}\n${contents}`);
}
