import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { InstalledLspServer } from "./index.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

export async function vueServer(root: string): Promise<InstalledLspServer | undefined> {
  const entry = join(root, "vue/lib/server.cjs");
  const files = [
    entry,
    join(root, "vue/types/template-helpers.d.ts"),
    join(root, "vue/types/props-fallback.d.ts"),
    join(root, "vue/types/vue-3.4-shims.d.ts"),
    join(root, "typescript/lib/typescript.js"),
    join(root, "typescript/lib/lib.es5.d.ts"),
  ];
  try {
    const stats = await Promise.all(files.map((file) => stat(file)));
    if (!stats.every((file) => file.isFile() && file.size > 0)) return;
  } catch {
    return;
  }
  const canWatch = supportsRecursiveWatch();
  const typescriptPath = join(root, "typescript/lib/typescript.js");
  return {
    id: "vue",
    command: process.execPath,
    args: [entry, "--stdio"],
    typescriptPath,
    extensions: { ".vue": "vue" },
    inferredExtensions: {
      ".vue": "vue",
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    watchedExtensions: [".vue", ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"],
    reuse: canWatch,
    ...(canWatch
      ? {
          watchMode: "didChangeWatchedFiles" as const,
          watchNodeModulesTypes: true,
        }
      : {}),
  };
}
