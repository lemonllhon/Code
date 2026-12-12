import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { languageServerRequiredPaths } from "./language-server-assets.mjs";
import { dirname, resolve } from "node:path";
import {
  AGENT_CONTEXT_SOURCE_FILES,
  agentBuildMarker,
  agentBuildProvenance,
} from "./agent-build-provenance.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
export async function copyAgentProvenanceInputs(root) {
  if (resolve(root) === repoRoot) throw new Error("Build fixture must use an isolated directory");
  for (const file of languageServerRequiredPaths) {
    const target = resolve(root, "apps/lcode-cli/packages/cli/dist", file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, "fixture language server asset");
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
