import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";

const entry = "vue/lib/server.cjs";
const notices = "vue/LICENSES.txt";
const sdk = "../../typescript/lib/typescript.js";
const types = ["props-fallback.d.ts", "template-helpers.d.ts", "vue-3.4-shims.d.ts"];
export const vueRequiredFiles = [entry, notices, ...types.map((file) => `vue/types/${file}`)];

async function install(directory) {
  for (const file of ["package.json", "npm-shrinkwrap.json"])
    await cp(join(import.meta.dirname, file), join(directory, file));
  const { packages } = JSON.parse(await readFile(join(directory, "npm-shrinkwrap.json"), "utf8"));
  delete packages[""];
  for (const [name, pkg] of Object.entries(packages)) {
    if (
      !pkg.resolved.startsWith("https://registry.npmjs.org/") ||
      !pkg.integrity.startsWith("sha512-")
    )
      throw new Error(`Unexpected Vue dependency source or integrity: ${name}`);
  }
  const args = [
    "ci",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--omit=peer",
    "--prefer-offline",
    "--registry=https://registry.npmjs.org",
  ];
  // Windows npm.cmd needs a shell; prefer sibling npm-cli.js or native npm.exe (e.g. Volta).
  const windows = process.platform === "win32";
  let command = windows ? process.execPath : "npm";
  if (windows) {
    const npmCli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
    const npmExe = join(dirname(process.execPath), "npm.exe");
    const hasCli = await access(npmCli).then(
      () => true,
      () => false,
    );
    if (hasCli) {
      args.unshift(npmCli);
    } else if (
      await access(npmExe).then(
        () => true,
        () => false,
      )
    ) {
      command = npmExe;
    } else {
      command = "npm";
    }
  }
  await promisify(execFile)(command, args, {
    cwd: directory,
    windowsHide: true,
    timeout: 120000,
  });
  return packages;
}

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

export async function stageVueServer(root, cliRoot) {
  const { dependencies } = JSON.parse(await readFile(join(cliRoot, "package.json"), "utf8"));
  const ts = JSON.parse(await readFile(join(root, "typescript/package.json"), "utf8"));
  if (
    ts.name !== "typescript" ||
    dependencies["lcode-typescript-sdk"] !== `npm:typescript@${ts.version}`
  )
    throw new Error("Vue requires the TypeScript SDK pinned by the CLI");
  await access(join(dirname(join(root, entry)), sdk));
  const directory = await mkdtemp(join(tmpdir(), "lcode-volar-"));
  try {
    const packages = await install(directory);
    for (const module of ["handlers.cjs", "component-contracts.cjs"])
      await cp(join(import.meta.dirname, module), join(directory, module));
    const file = join(root, entry);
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
    await writeFile(join(root, notices), await licenses(directory, packages));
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
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
