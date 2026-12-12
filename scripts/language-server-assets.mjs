import { cp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

const directory = "packages/language-servers";
const packageFiles = {
  "typescript-language-server": ["lib/cli.mjs", "LICENSE"],
  typescript: ["lib", "LICENSE.txt", "ThirdPartyNoticeText.txt"],
  pyright: ["langserver.index.js", "dist", "LICENSE.txt"],
};

export const languageServerRequiredPaths = [
  "typescript-language-server/lib/cli.mjs",
  "typescript/lib/tsserver.js",
  "typescript/lib/_tsserver.js",
  "typescript/lib/typescript.js",
  "typescript/lib/lib.es5.d.ts",
  "pyright/langserver.index.js",
  "pyright/dist/pyright-langserver.js",
  "pyright/dist/pyright-internal.js",
  "pyright/dist/vendor.js",
  "pyright/dist/typeshed-fallback/stdlib/builtins.pyi",
].map((file) => `${directory}/${file}`);

async function verifyLanguageServers(dist) {
  for (const file of languageServerRequiredPaths) {
    if (!(await stat(join(dist, file))).isFile())
      throw new Error(`Missing language server file ${file}`);
  }
}

export async function buildLanguageServers(cliRoot, dist) {
  const manifest = join(cliRoot, "package.json");
  const require = createRequire(manifest);
  const { dependencies } = JSON.parse(await readFile(manifest, "utf8"));
  await rm(join(dist, directory), { recursive: true, force: true });
  for (const [name, files] of Object.entries(packageFiles)) {
    // CLI 编译器由父工作区提供 5.x；使用独立别名锁定随包分析器的 SDK。
    const dependency = name === "typescript" ? "lcode-typescript-sdk" : name;
    const version = dependencies[dependency].replace(/^npm:typescript@/u, "");
    const source = dirname(require.resolve(`${dependency}/package.json`));
    const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    if (metadata.name !== name || metadata.version !== version) {
      throw new Error(`Expected ${name}@${version} in the CLI installation`);
    }
    for (const file of ["package.json", ...files]) {
      await cp(join(source, file), join(dist, directory, name, file), {
        recursive: true,
        filter: (path) => basename(path) !== "node_modules" && !path.endsWith(".map"),
      });
    }
  }
  await verifyLanguageServers(dist);
}

// CLI 是唯一构建入口。桌面、独立发行包与远端制品只接收已验证的相同资源。
export async function copyLanguageServers(dist, target) {
  await verifyLanguageServers(dist);
  await cp(join(dist, directory), join(target, directory), { recursive: true });
}
