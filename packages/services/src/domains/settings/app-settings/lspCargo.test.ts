import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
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
import { cargoManifestPath, listCargoManifests, prepareCargo } from "./lspCargo.js";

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
    await writeFile(join(dirname(file), "Cargo.lock"), "");
    return file;
  };
  return { home, root, tools, add };
}

test("Cargo discovery supports up to depth 3 and excludes links, hidden folders, dependencies and builds", async (t) => {
  const { root, tools, add } = await fixture(t);
  await add("");
  await add("rust app");
  await add("crates/lcode-execd");
  await add("apps/desktop/src-tauri");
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
    "too/deep/nested/app",
    "crates/target/app",
  ]) {
    await add(dir);
    assert.equal(await cargoManifestPath(root, `${dir}/Cargo.toml`), undefined);
  }
  await mkdir(join(root, "Cargo-dir", "Cargo.toml"), { recursive: true });
  await writeFile(join(root, "Cargo-dir", "Cargo.lock"), "");
  const other = join(tools, "Cargo.toml");
  await writeFile(other, "");
  await writeFile(join(tools, "Cargo.lock"), "");
  await symlink(tools, join(root, "outside"), "junction");
  await symlink(join(root, "rust app"), join(root, "inside"), "junction");
  await mkdir(join(root, "hard"));
  await writeFile(join(root, "hard", "Cargo.lock"), "");
  await link(other, join(root, "hard", "Cargo.toml"));
  if (process.platform !== "win32") {
    await writeFile(join(root, "deep", "Cargo.lock"), "");
    await symlink(other, join(root, "deep", "Cargo.toml"));
  }
  for (const path of [
    "../tools/Cargo.toml",
    String.raw`rust app\Cargo.toml`,
    "inside/Cargo.toml",
    "./Cargo.toml",
  ])
    assert.equal(await cargoManifestPath(root, path), undefined);
  assert.deepEqual(await listCargoManifests(root), [
    "Cargo.toml",
    "rust app/Cargo.toml",
    "crates/lcode-execd/Cargo.toml",
    "apps/desktop/src-tauri/Cargo.toml",
  ]);
  for (let i = 0; i < 36; i++) await add(`app${i}`);
  const limited = await listCargoManifests(root);
  assert.equal(limited.length, 32);
  assert.equal(limited[0], "Cargo.toml");
});

test("discovery and revalidation require a regular, unlinked lock next to each manifest", async (t) => {
  const { root, tools, add } = await fixture(t);
  const parent = await add("");
  const file = await add("app");
  const manifest = "app/Cargo.toml";
  const lock = join(root, "app", "Cargo.lock");
  const rejectLock = async () => {
    assert.equal(await cargoManifestPath(root, manifest), undefined);
    assert.deepEqual(await listCargoManifests(root), ["Cargo.toml"]);
  };
  assert.equal(await cargoManifestPath(root, "Cargo.toml"), parent);
  assert.equal(await cargoManifestPath(root, manifest), file);
  await rm(lock);
  await rejectLock();
  await mkdir(lock);
  await rejectLock();
  await rm(lock, { recursive: true });
  const other = join(tools, "Cargo.lock");
  await writeFile(other, "");
  await link(other, lock);
  await rejectLock();
  if (process.platform !== "win32") {
    await rm(lock);
    await symlink(other, lock);
    await rejectLock();
  }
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

test("fake Cargo receives fixed arguments, isolated offline mode and noninteractive settings", async (t) => {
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
  const env = {
    PATH: [".", root, tools].join(delimiter),
    SystemRoot: process.env.SystemRoot,
    RUSTUP_AUTO_INSTALL: "1",
    GIT_TERMINAL_PROMPT: "1",
    NODE_OPTIONS: "--unexpected",
    GIT_ASKPASS: "unexpected",
    CARGO_NET_OFFLINE: "false",
    CARGO_HOME: tools,
  };
  const run = await prepareCargo(root, env);
  assert.ok(run);
  const seen = async () => JSON.parse(await readFile(join(dirname(file), "seen"), "utf8"));
  const expected = (args: string[], offline: string) => [
    [...args, "--manifest-path", file],
    dirname(file),
    "0",
    "Never",
    "0",
    tools,
    null,
    null,
    offline,
    tools,
  ];
  const { signal } = new AbortController();
  assert.equal(await run(file, true, signal), "ok");
  assert.deepEqual(await seen(), expected(["--locked", "--offline"], "true"));
  assert.equal(await run(file, false, signal), "ok");
  assert.deepEqual(await seen(), expected(["--locked"], "false"));
  const restricted = await prepareCargo(root, { ...env, CARGO_NET_OFFLINE: "true" });
  assert.ok(restricted);
  assert.equal(await restricted(file, false), "ok");
  assert.deepEqual(await seen(), expected(["--locked"], "true"));
  await writeFile(join(dirname(file), "fetch"), `process.exit(17)`);
  assert.equal(await run(file, true, signal), "failed");
  assert.deepEqual(getEventListeners(signal, "abort"), []);
  if (process.platform !== "win32") {
    await writeFile(join(dirname(file), "fetch"), `process.kill(process.pid, "SIGKILL")`);
    assert.equal(await run(file, true), "aborted");
  }
});

test("pre-cancellation and launch errors abort without a retryable exit", async (t) => {
  const { root, tools, add } = await fixture(t);
  const file = await add("");
  const command = join(tools, binary);
  await copyFile(process.execPath, command);
  await writeFile(join(root, "fetch"), `require("node:fs").writeFileSync("started", "")`);
  const run = await prepareCargo(root, { PATH: tools, SystemRoot: process.env.SystemRoot });
  assert.ok(run);
  assert.equal(await run(file, true, AbortSignal.abort()), "aborted");
  await assert.rejects(readFile(join(root, "started")), { code: "ENOENT" });
  assert.equal(await run(`${file}\0`, true), "aborted");
  await rm(command);
  assert.equal(await run(file, true), "aborted");
});

for (const reason of ["cancelled", "timed out"]) {
  test(`${reason} fake Cargo is reaped before returning aborted`, { timeout: 15000 }, async (t) => {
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
    const run = await prepareCargo(
      root,
      { PATH: tools, SystemRoot: process.env.SystemRoot },
      reason === "timed out" ? 1500 : 30000,
    );
    assert.ok(run);
    const controller = new AbortController();
    const result = run(file, true, controller.signal);
    const pid = await t.waitFor(
      async () => {
        const value = Number(await readFile(join(root, "pid"), "utf8"));
        assert.ok(value > 0);
        return value;
      },
      { timeout: 5000 },
    );
    if (reason === "cancelled") controller.abort();
    assert.equal(await result, "aborted");
    assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
}
