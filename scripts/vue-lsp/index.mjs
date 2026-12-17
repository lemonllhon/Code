import { withVueDependencies } from "./dependencies.mjs";
import { createHash } from "node:crypto";
import { access, cp, readFile, readdir, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { bundleVueStyles } from "../offline-lsp/index.mjs";

const entry = "vue/lib/server.cjs";
const notices = "vue/LICENSES.txt";
const sdk = "../../typescript/lib/typescript.js";
const types = ["props-fallback.d.ts", "template-helpers.d.ts", "vue-3.4-shims.d.ts"];
export const vueRequiredFiles = [entry, notices, ...types.map((file) => `vue/types/${file}`)];

async function licenses(directory, packages) {
  const sections = ["LCode Vue bridge: bundled for offline use, project plugin loading disabled."];
  for (const [name, pkg] of Object.entries(packages)) {
    const path = join(directory, name);
    const files = (await readdir(path))
      .filter((file) => /^(?:license|thirdpartynotices)(?:\.|$)/iu.test(file))
      .sort();
    if (!files.length) throw new Error(`Missing Vue dependency license: ${name}`);
    sections.push(
      `${name.split("node_modules/").at(-1)}@${pkg.version} (${pkg.license})\n${pkg.resolved}`,
    );
    for (const file of files) sections.push(await readFile(join(path, file), "utf8"));
  }
  return sections.join("\n\n");
}

export async function stageVueServer(root, cliRoot, installed) {
  const { dependencies } = JSON.parse(await readFile(join(cliRoot, "package.json"), "utf8"));
  const ts = JSON.parse(await readFile(join(root, "typescript/package.json"), "utf8"));
  if (
    ts.name !== "typescript" ||
    dependencies["lcode-typescript-sdk"] !== `npm:typescript@${ts.version}`
  )
    throw new Error("Vue requires the TypeScript SDK pinned by the CLI");
  await access(join(dirname(join(root, entry)), sdk));
  const stage = (deps) => bundleVue(root, deps);
  return installed ? stage(installed) : withVueDependencies(stage);
}

async function bundleVue(root, { directory, packages }) {
  const styleLicenses = await bundleVueStyles(join(directory, "vue-styles.cjs"));
  for (const module of [
    "path-utils.cjs",
    "handlers.cjs",
    "component-contracts.cjs",
    "component-candidates.cjs",
    "vue-source.cjs",
    "class-bindings.cjs",
    "finite-classes.cjs",
  ])
    await cp(join(import.meta.dirname, module), join(directory, module));
  // esbuild 工作目录是临时依赖目录，输出必须锚定调用方提供的资源根。
  const file = resolve(root, entry);
  const result = await build({
    absWorkingDir: directory,
    stdin: {
      contents: await readFile(join(import.meta.dirname, "server.cjs"), "utf8"),
      resolveDir: directory,
    },
    outfile: file,
    platform: "node",
    format: "cjs",
    bundle: true,
    minify: true,
    metafile: true,
    // Vue compilerOptions uses require?.resolve to load workspace-provided JS plugins.
    define: { "require.resolve": "undefined", "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "bundled-typescript",
        setup(build) {
          build.onResolve({ filter: /^typescript$/ }, () => ({ path: sdk, external: true }));
        },
      },
    ],
  });
  for (const { imports } of Object.values(result.metafile.outputs)) {
    for (const { path } of imports) {
      if (!isBuiltin(path) && path !== sdk) throw new Error(`Unbundled Vue dependency: ${path}`);
    }
  }
  for (const name of types) {
    await cp(
      join(directory, "node_modules/@vue/language-core/types", name),
      join(root, "vue/types", name),
    );
  }
  await writeFile(
    join(root, notices),
    (await licenses(directory, packages)) + "\n\n" + styleLicenses,
  );
  const plugin = packages["node_modules/@vue/typescript-plugin"];
  return {
    id: "vue",
    version: plugin.version,
    source: plugin.resolved,
    license: plugin.license,
    sha256: createHash("sha256")
      .update(await readFile(file))
      .digest("hex"),
  };
}
