import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  buildDmg,
  dmgBuildEnvironment,
  dmgToolset,
  withDmgDiagnostics,
} from "./macos-dmg-recovery.mjs";
import { shouldRetryElectronBuilderFailure } from "./bundle.mjs";

const busy = `dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn\x27t eject "disk2" - Resource busy`;
const mount = "/Volumes/LCode 6.2.7";
function image(path, disk = "disk2") {
  return {
    "image-path": path,
    "system-entities": [
      { "dev-entry": `/dev/${disk}` },
      { "dev-entry": `/dev/${disk}s1`, "mount-point": mount },
    ],
  };
}

async function fixture(t, failures = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dmg test-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "LCode test.dmg");
  await writeFile(file, "old");
  const builds = [],
    waits = [],
    commands = [],
    logs = [];
  const options = {
    sleep: async (ms) => waits.push(ms),
    log: (line) => logs.push(line),
    images: async () => [],
    run: async (cmd, args) => {
      if (cmd === "dmgbuild") {
        assert.deepEqual(args.slice(0, -1), ["-s", "4.json", "LCode 6.2.7"]);
        const output = args.at(-1);
        assert.notEqual(output, file);
        builds.push(output);
        await writeFile(output, `attempt ${builds.length}`);
        const error = failures.shift();
        if (error) throw error;
      } else {
        commands.push([cmd, ...args]);
        if (cmd.endsWith("lsof")) return { stdout: "p321\ncFinder\nn/private/secret\n" };
        if (args[0] === "verify") assert.equal(args[1], builds.at(-1));
      }
      return { stdout: "" };
    },
  };
  const run = () => buildDmg("dmgbuild", ["-s", "4.json", "LCode 6.2.7", file], options);
  const owned = () => image(join(dirname(builds.at(-1)), ".temp123LCode test.dmg"));
  return { file, builds, waits, commands, logs, options, run, owned };
}

test("Mac only: wrap the native tool and preserve an explicit override", () => {
  assert.deepEqual(dmgBuildEnvironment("linux", {}), {});
  assert.deepEqual(dmgBuildEnvironment("win", {}), {});
  const env = dmgBuildEnvironment("mac", { CUSTOM_DMGBUILD_PATH: "/tools/custom" });
  assert.match(env.CUSTOM_DMGBUILD_PATH, /macos-dmg-recovery\.mjs$/u);
  assert.equal(env.LCODE_DMGBUILD_BINARY, "/tools/custom");
  for (const arch of ["x64", "arm64"]) {
    const tool = dmgToolset(arch);
    assert.ok(tool.filenameWithExt.includes(arch === "x64" ? "x86_64" : arch));
    assert.match(tool.checksums[tool.filenameWithExt], /^[a-f0-9]{64}$/u);
  }
  assert.equal(
    shouldRetryElectronBuilderFailure(`ERR_ELECTRON_BUILDER_CANNOT_EXECUTE ${busy}`),
    false,
  );
  assert.equal(shouldRetryElectronBuilderFailure("[dmg] failed: timeout"), false);
  assert.equal(shouldRetryElectronBuilderFailure("download: connection reset by peer"), true);
});

test("CLI reports tool failure and forwards diagnostics even when builder captures stderr", async (t) => {
  const f = await fixture(t);
  const warn = t.mock.method(console, "warn", () => {});
  let report;
  await withDmgDiagnostics({ LCODE_TARGET_OS: "mac" }, async (env) => {
    report = env.LCODE_DMG_LOG;
    const script = `console.error("timeout during copy"); process.exitCode = 1;`;
    await assert.rejects(
      promisify(execFile)(process.execPath, [env.CUSTOM_DMGBUILD_PATH, "-e", script, f.file], {
        env: { ...process.env, ...env, LCODE_DMGBUILD_BINARY: process.execPath },
      }),
      (error) =>
        error.code === 1 &&
        error.stderr.includes("[dmg] failed:") &&
        !shouldRetryElectronBuilderFailure(error.stderr),
    );
    await writeFile(report, "[dmg] recovered\n");
  });
  assert.equal(warn.mock.calls.at(-1).arguments[0], "[dmg] recovered");
  await assert.rejects(access(report), { code: "ENOENT" });
  assert.equal(await readFile(f.file, "utf8"), "old");
});

test(
  "macOS: execute the wrapper directly and verify a native disk image",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const f = await fixture(t);
    const source = join(dirname(f.file), "source");
    await mkdir(source);
    await writeFile(join(source, "test.txt"), "LCode");
    const env = dmgBuildEnvironment("mac", { CUSTOM_DMGBUILD_PATH: "/usr/bin/hdiutil" });
    const exec = promisify(execFile);
    await exec(
      env.CUSTOM_DMGBUILD_PATH,
      ["create", "-srcfolder", source, "-format", "UDZO", f.file],
      {
        env: { ...process.env, ...env },
      },
    );
    await exec("/usr/bin/hdiutil", ["verify", f.file]);
  },
);

test("a fresh DMG must verify before replacing the destination", async (t) => {
  const f = await fixture(t);
  await f.run();
  assert.deepEqual(f.commands, [["/usr/bin/hdiutil", "verify", f.builds[0]]]);
  assert.deepEqual(f.waits, []);
  assert.equal(await readFile(f.file, "utf8"), "attempt 1");
});

test("busy: diagnose holders, recheck ownership and rebuild only the DMG", async (t) => {
  const f = await fixture(t, [Object.assign(new Error("exit 1"), { stderr: busy })]);
  let detached = false;
  f.options.images = async () => [
    image("/other/.temp123LCode test.dmg", "disk9"),
    ...(detached ? [] : [f.owned()]),
  ];
  const run = f.options.run;
  let count = 0;
  f.options.run = async (cmd, args) => {
    await run(cmd, args);
    if (args[0] === "detach") {
      assert.deepEqual(args, ["detach", "/dev/disk2"]);
      if (++count === 1) throw new Error("hdiutil: Resource busy");
      detached = true;
    }
    return { stdout: "p321\ncFinder\nn/private/secret\n" };
  };
  await f.run();
  assert.equal(count, 2);
  assert.deepEqual(f.waits, [1000, 5000]);
  assert.notEqual(f.builds[0], f.builds[1]);
  assert.equal(await readFile(f.file, "utf8"), "attempt 2");
  const log = f.logs.join(" ");
  for (const text of ["disk2", mount, "321", "Finder"]) assert.ok(log.includes(text), log);
  assert.doesNotMatch(log, /secret/u);
});

test("already released: rebuild once and clean up the failed candidate", async (t) => {
  const f = await fixture(t, [new Error(busy)]);
  await f.run();
  assert.deepEqual(f.waits, [5000]);
  assert.deepEqual(f.commands, [["/usr/bin/hdiutil", "verify", f.builds[1]]]);
  await assert.rejects(access(dirname(f.builds[0])), { code: "ENOENT" });
  assert.equal(await readFile(f.file, "utf8"), "attempt 2");
});

test("already released: never eject a same-name foreign disk; stop after two attempts", async (t) => {
  const f = await fixture(t, [new Error(busy), new Error(busy)]);
  f.options.images = async () => [image("/another/build.dmg")];
  await assert.rejects(f.run(), /Resource busy/u);
  assert.equal(f.builds.length, 2);
  assert.deepEqual(f.commands, []);
  assert.equal(await readFile(f.file, "utf8"), "old");
});

test("a changed device or unavailable inventory cannot authorize detach", async (t) => {
  for (const mode of ["changed", "unknown", "ambiguous"]) {
    const f = await fixture(t, [new Error(busy)]);
    let count = 0;
    f.options.images = async () => {
      if (mode === "unknown") throw new Error("info failed");
      const own = f.owned();
      if (mode === "ambiguous") return [own, own];
      return count++ ? [image(own["image-path"], "disk8")] : [own];
    };
    await assert.rejects(f.run());
    assert.equal(f.builds.length, 1);
    assert.equal(await readFile(f.builds[0], "utf8"), "attempt 1");
    assert.ok(!f.commands.some((cmd) => cmd.includes("detach")));
  }
});

test("persistent busy stops after bounded normal detaches even without lsof", async (t) => {
  const f = await fixture(t, [new Error(busy)]);
  f.options.images = async () => [f.owned()];
  const run = f.options.run;
  f.options.run = async (cmd, args) => {
    if (cmd.endsWith("lsof")) throw new Error("permission denied");
    await run(cmd, args);
    if (args[0] === "detach") throw new Error("Resource busy");
  };
  await assert.rejects(f.run(), /Resource busy/u);
  assert.deepEqual(f.waits, [1000, 2000]);
  assert.deepEqual(f.commands, Array(3).fill(["/usr/bin/hdiutil", "detach", "/dev/disk2"]));
  assert.equal(f.builds.length, 1);
});

test("other failures and invalid images never rebuild or publish", async (t) => {
  for (const failure of [
    "copy: Resource busy",
    "Unable to detach device cleanly: permission denied",
    "verify",
  ]) {
    const f = await fixture(t, failure === "verify" ? [] : [new Error(failure)]);
    const run = f.options.run;
    f.options.run = async (cmd, args) => {
      if (args[0] === "verify") throw new Error("bad checksum");
      return run(cmd, args);
    };
    await assert.rejects(f.run(), /copy|permission denied|bad checksum/u);
    assert.equal(f.builds.length, 1);
    assert.equal(await readFile(f.file, "utf8"), "old");
  }
});
