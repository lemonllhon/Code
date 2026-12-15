import { execFile } from "node:child_process";
import { access, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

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

export async function withVueDependencies(stage) {
  const directory = await mkdtemp(join(tmpdir(), "lcode-volar-"));
  try {
    const packages = await install(directory);
    return await stage({ directory, packages });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
