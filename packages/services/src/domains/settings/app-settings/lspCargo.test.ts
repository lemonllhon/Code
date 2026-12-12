import assert from "node:assert/strict";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { listCargoManifests, prepareCargo } from "./lspCargo.js";

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "lcode cargo ")));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(home, "project");
  const tools = join(home, "tools");
  await mkdir(root);
  await mkdir(tools);
  const add = async (folder: string) => {
    const file = join(root, folder, "Cargo.toml");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "[workspace]");
    return file;
  };
  return { home, root, tools, add };
}

test("Cargo discovery is shallow, bounded and excludes links, hidden folders, dependencies and builds", async (t) => {
  const { root, tools, add } = await fixture(t);
  await add("");
  await add("rust app");
  for (const dir of [
    ".hidden",
    "target",
    "build",
    "node_modules",
    "dist",
    "vendor",
    "out",
    "third-party",
    "obj",
    "deep/app",
  ])
    await add(dir);
  await mkdir(join(root, "Cargo-dir", "Cargo.toml"), { recursive: true });
  const other = join(tools, "Cargo.toml");
  await writeFile(other, "");
  await symlink(tools, join(root, "outside"), "junction");
  await symlink(join(root, "rust app"), join(root, "inside"), "junction");
  await mkdir(join(root, "hard"));
  await link(other, join(root, "hard", "Cargo.toml"));
  if (process.platform !== "win32") await symlink(other, join(root, "deep", "Cargo.toml"));
  assert.deepEqual(await listCargoManifests(root), ["Cargo.toml", "rust app/Cargo.toml"]);
  for (let i = 0; i < 36; i++) await add(`app${i}`);
  const limited = await listCargoManifests(root);
  assert.equal(limited.length, 32);
  assert.equal(limited[0], "Cargo.toml");
});

const binary = process.platform === "win32" ? "cargo.exe" : "cargo";

test("Cargo resolution ignores relative PATH entries, the workspace and aliases to it", async (t) => {
  const { home, root, add } = await fixture(t);
  const alias = join(home, "alias");
  await symlink(root, alias, "junction");
  await writeFile(join(root, binary), "", { mode: 0o755 });
  const env = { PATH: ["", ".", root, alias].join(delimiter) };
  assert.equal(await prepareCargo(root, env), undefined);
  await add("crate");
  assert.deepEqual(await listCargoManifests(alias), []);
});

test("fake Cargo receives only the locked manifest command, its project cwd and noninteractive settings", async (t) => {
  const { root, tools, add } = await fixture(t);
  const file = await add("app & space");
  // Node as cargo runs the file named fetch, without a shell or a real toolchain.
  await copyFile(process.execPath, join(tools, binary));
  await writeFile(
    join(dirname(file), "fetch"),
    `
    const { writeFileSync } = require("node:fs");
    const { GIT_TERMINAL_PROMPT, GCM_INTERACTIVE, RUSTUP_AUTO_INSTALL, PATH, NODE_OPTIONS, GIT_ASKPASS, CARGO_NET_OFFLINE, CARGO_HOME } = process.env;
    writeFileSync("seen", JSON.stringify([process.argv.slice(2), process.cwd(), GIT_TERMINAL_PROMPT, GCM_INTERACTIVE, RUSTUP_AUTO_INSTALL, PATH, NODE_OPTIONS, GIT_ASKPASS, CARGO_NET_OFFLINE, CARGO_HOME]));
  `,
  );
  const run = await prepareCargo(root, {
    PATH: [".", root, tools].join(delimiter),
    SystemRoot: process.env.SystemRoot,
    RUSTUP_AUTO_INSTALL: "1",
    GIT_TERMINAL_PROMPT: "1",
    NODE_OPTIONS: "--unexpected",
    GIT_ASKPASS: "unexpected",
    CARGO_NET_OFFLINE: "true",
    CARGO_HOME: tools,
  });
  assert.ok(run);
  assert.equal(await run(file), true);
  assert.deepEqual(JSON.parse(await readFile(join(dirname(file), "seen"), "utf8")), [
    ["--locked", "--manifest-path", file],
    dirname(file),
    "0",
    "Never",
    "0",
    tools,
    null,
    null,
    "true",
    tools,
  ]);
  await writeFile(join(dirname(file), "fetch"), `process.exit(17)`);
  assert.equal(await run(file), false);
});

test(
  "timed out fake Cargo is reaped before the operation returns",
  { timeout: 15000 },
  async (t) => {
    const { root, tools, add } = await fixture(t);
    const file = await add("");
    await copyFile(process.execPath, join(tools, binary));
    await writeFile(
      join(root, "fetch"),
      `
    require("node:fs").writeFileSync("pid", String(process.pid));
    setTimeout(() => process.exit(0), 20000);
  `,
    );
    const run = await prepareCargo(root, { PATH: tools, SystemRoot: process.env.SystemRoot }, 1500);
    assert.ok(run);
    assert.equal(await run(file), false);
    const pid = Number(await readFile(join(root, "pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);
