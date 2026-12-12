#!/usr/bin/env node

import { execFile } from "node:child_process";
import { appendFile, mkdtemp, readFile, realpath, rename, rm, rmdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const hdiutil = "/usr/bin/hdiutil";
const detachBusy = /Unable to detach device cleanly:[^\r\n]*Resource busy/iu;

export function isDmgBuildFailure(output) {
  return output.includes("[dmg] failed:") || detachBusy.test(output);
}

export function dmgBuildEnvironment(os, env) {
  if (os !== "mac") return {};
  return {
    CUSTOM_DMGBUILD_PATH: import.meta.filename,
    LCODE_DMGBUILD_BINARY: env.CUSTOM_DMGBUILD_PATH?.trim() || "",
  };
}

// builder-util 成功时不转发 stderr，单独收集重试成功前的挂载诊断。
export async function withDmgDiagnostics(buildEnv, build) {
  if (buildEnv.LCODE_TARGET_OS !== "mac") return build(buildEnv);
  const directory = await mkdtemp(join(tmpdir(), "lcode-dmg-"));
  const log = join(directory, "recovery.log");
  try {
    return await build({
      ...buildEnv,
      ...dmgBuildEnvironment("mac", process.env),
      LCODE_DMG_LOG: log,
    });
  } finally {
    const report = await readFile(log, "utf8").catch(() => "");
    if (report) console.warn(report.trimEnd());
    await rm(directory, { recursive: true, force: true }).catch((error) =>
      console.warn(error.message),
    );
  }
}

// CUSTOM_DMGBUILD_PATH 会绕过 dmg-builder 的下载逻辑，须沿用它的校验值，并按宿主而非目标架构运行。
export function dmgToolset(arch) {
  return {
    releaseName: "dmg-builder@1.2.5",
    filenameWithExt: `dmgbuild-bundle-${arch === "arm64" ? "arm64" : "x86_64"}-75c8a6c.tar.gz`,
    checksums: {
      "dmgbuild-bundle-arm64-75c8a6c.tar.gz":
        "793404d0c96687e27d5ee40a668d498c92e36a64d6c2906df511031adb33cbeb",
      "dmgbuild-bundle-x86_64-75c8a6c.tar.gz":
        "1664972f9cc2d6e8fce3b63e42cd30078aff602669c5856939c4519921200433",
    },
  };
}

const require = createRequire(import.meta.url);
async function resolveTool() {
  const custom = process.env.LCODE_DMGBUILD_BINARY;
  if (custom) {
    if ((await realpath(custom)) === import.meta.filename)
      throw new Error("Recursive dmgbuild override");
    return resolve(custom);
  }
  const { downloadBuilderToolset } = require("app-builder-lib/out/util/electronGet.js");
  return join(await downloadBuilderToolset(dmgToolset(process.arch)), "dmgbuild");
}

async function listImages() {
  const { stdout } = await exec(hdiutil, ["info", "-plist"], {
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const plist = createRequire(require.resolve("app-builder-lib"))("plist");
  return plist.parse(stdout).images;
}

async function findMount(directory, images) {
  // diskN 会被复用，只认本次独占目录中的镜像，不从错误文本或卷名推断归属。
  const owned = (await images()).filter((image) => dirname(image["image-path"]) === directory);
  if (owned.length === 0) return null;
  const entities = owned[0]["system-entities"];
  const disks = entities.filter((item) => /^\/dev\/disk\d+$/u.test(item["dev-entry"]));
  if (owned.length !== 1 || disks.length !== 1) throw new Error("Ambiguous DMG mount");
  return {
    path: owned[0]["image-path"],
    device: disks[0]["dev-entry"],
    mount: entities.find((item) => item["mount-point"])?.["mount-point"],
  };
}

async function diagnose({ device, mount }, { run, log }) {
  log(`[dmg] device=${device} mount=${JSON.stringify(mount ?? null)}`);
  if (!mount) return;
  try {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", "-Fpc", "+f", "--", mount], {
      timeout: 5000,
    });
    const holders = stdout
      .split("\n")
      .filter((line) => /^(?:p\d+$|c.)/u.test(line))
      .slice(0, 20);
    log(`[dmg] holders=${JSON.stringify(holders)}`);
  } catch {
    log("[dmg] no visible holders or lsof unavailable");
  }
}

async function releaseMount(directory, options) {
  const { images, run, sleep, log } = options;
  const owner = await findMount(directory, images);
  if (!owner) {
    log("[dmg] no remaining mount for this attempt");
    return;
  }
  await diagnose(owner, options);
  for (const delay of [0, 1000, 2000]) {
    if (delay) await sleep(delay);
    const current = await findMount(directory, images);
    if (!current) return;
    if (current.path !== owner.path || current.device !== owner.device)
      throw new Error("DMG ownership changed");
    try {
      await run(hdiutil, ["detach", owner.device], { timeout: 30000 });
    } catch (error) {
      if (!/Resource busy/iu.test(error.message)) throw error;
      continue;
    }
    if (await findMount(directory, images)) throw new Error("DMG still attached");
    return;
  }
  if (await findMount(directory, images)) throw new Error("DMG detach exhausted: Resource busy");
}

export async function buildDmg(tool, args, overrides = {}) {
  const options = { run: exec, sleep, images: listImages, log: console.warn, ...overrides };
  const output = resolve(args.at(-1));
  const parent = await realpath(dirname(output));
  for (let attempt = 1; attempt <= 2; attempt++) {
    const directory = await mkdtemp(join(parent, ".lcode-dmg-"));
    const candidate = join(directory, basename(output));
    try {
      try {
        await options.run(tool, [...args.slice(0, -1), candidate]);
      } catch (error) {
        if (!detachBusy.test(error.stderr) && !detachBusy.test(error.message)) throw error;
        options.log(`[dmg] attempt=${attempt} detach: Resource busy`);
        try {
          await releaseMount(directory, options);
          // 只有确认本次卷已释放，才能清除尚未转换完成的镜像。
          await rm(candidate, { force: true });
        } catch (cleanup) {
          throw new Error(`${error.message}\n[dmg] cleanup: ${cleanup.message}`, { cause: error });
        }
        if (attempt === 2) throw error;
        // 卸载失败发生在转换前，即使卷已释放也必须重新制盘，不能复用残留文件。
        await options.sleep(5000);
        continue;
      }
      try {
        await options.run(hdiutil, ["verify", candidate]);
      } catch (error) {
        await rm(candidate, { force: true }).catch((cleanup) => options.log(cleanup.message));
        throw error;
      }
      await rename(candidate, output);
      return;
    } finally {
      await rmdir(directory).catch(() => options.log(`[dmg] retained attempt: ${directory}`));
    }
  }
}

if (import.meta.main) {
  const tool = await resolveTool();
  const lines = [];
  try {
    await buildDmg(tool, process.argv.slice(2), { log: (line) => lines.push(line) });
  } catch (error) {
    console.error("[dmg] failed:", error.message);
    process.exitCode = 1;
  } finally {
    if (lines.length && process.env.LCODE_DMG_LOG) {
      await appendFile(process.env.LCODE_DMG_LOG, `${lines.join("\n")}\n`).catch(() =>
        console.warn(lines.join("\n")),
      );
    }
  }
}
