import { access, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import process from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCommand } from "../../../scripts/spawn-command.mjs";
import { withPinnedNodePath } from "../../../scripts/mise-toolchain-env.mjs";
import { resolveMiseTarget, validateMiseRuntimeAssets } from "./prepare-mise-runtime-assets.mjs";

export function resolveDesktopBuildCwd() {
  // tsup / vite 配置里的入口路径都是相对 desktop 包根目录声明的。
  // 之前默认 cwd 落在 scripts 子目录，Windows CI 上会把 src/main/index.ts 解析成 scripts/src/... 直接报找不到入口。
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function resolveDesktopProductionCleanPaths(cwd) {
  return [
    resolve(cwd, "out/main"),
    resolve(cwd, "out/host"),
    resolve(cwd, "out/preload"),
    resolve(cwd, "out/renderer"),
    resolve(cwd, "out/.main-build-ready"),
    resolve(cwd, "out/.host-build-ready"),
    resolve(cwd, "out/.preload-build-ready"),
  ];
}

export async function cleanDesktopProductionOutput({ cwd }) {
  if (process.env.LCODE_E2E_KEEP_BUILD_CACHE === "1") {
    console.log("[build] LCODE_E2E_KEEP_BUILD_CACHE=1, skipping clean");
    return;
  }
  // 生产构建之前如果已有开发态/旧生产态 out，tsup 不会主动删除过期 chunk。
  // 这些旧文件会继续被 electron-builder 的 out/**/* 打进 app.asar，重新暴露未压缩 JS 和 sourcemap 尾注。
  await Promise.all(
    resolveDesktopProductionCleanPaths(cwd).map((targetPath) =>
      rm(targetPath, { force: true, recursive: true }),
    ),
  );
}

export async function createDesktopProductionBuildPlan({ cwd, baseEnv = process.env }) {
  const env = withPinnedNodePath(
    {
      ...baseEnv,
      NODE_ENV: "production",
    },
    process.execPath,
  );
  const require = createRequire(resolve(cwd, "package.json"));
  const toolStep = async (name, args) => {
    const manifest = require.resolve(`${name}/package.json`);
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[name];
    if (typeof bin !== "string") throw new Error(`Missing build CLI for ${name}`);
    const entry = resolve(dirname(manifest), bin);
    await access(entry);
    // 根因：pnpm/Volta/包管理器版本切换会叠加多层进程；直接用当前 Node 执行包声明的真实入口。
    return { command: process.execPath, args: [entry, ...args], label: name, cwd, env };
  };

  return [
    {
      label: "desktop production bundles",
      parallel: await Promise.all([toolStep("tsup", []), toolStep("vite", ["build"])]),
    },
  ];
}

export function runDesktopProductionBuildStep(
  step,
  { spawn = spawnCommand, log = console.log } = {},
) {
  return new Promise((resolveRun, rejectRun) => {
    // 根因：spawn + shell:true 会把 argv 直接拼接给 CMD；统一编码保留参数边界并消除 DEP0190。
    const child = spawn(step.command, step.args, {
      cwd: step.cwd,
      env: step.env,
      stdio: "inherit",
    });
    const label = step.label ?? "build command";
    const startedAt = Date.now();
    let settled = false;
    log(`[build] ${label} started pid=${child.pid ?? "pending"}`);
    const heartbeat = setInterval(() => {
      log(
        `[build][heartbeat] ${label} pid=${child.pid ?? "pending"} elapsed_ms=${Date.now() - startedAt}`,
      );
    }, 30_000);
    heartbeat.unref?.();
    const finish = () => {
      if (settled) return false;
      settled = true;
      clearInterval(heartbeat);
      return true;
    };
    child.once("error", (error) => {
      if (!finish()) return;
      log(`[build] ${label} failed to start: ${error.message}`);
      rejectRun(error);
    });
    child.once("exit", (code, signal) => {
      if (!finish()) return;
      log(
        `[build] ${label} exited code=${code} signal=${signal ?? "none"} duration_ms=${Date.now() - startedAt}`,
      );
      if (code === 0) {
        resolveRun();
        return;
      }

      const reason = signal ? `signal ${signal}` : `code ${code}`;
      rejectRun(new Error(`${step.command} ${step.args.join(" ")} failed with ${reason}`));
    });
  });
}

export async function runDesktopProductionBuild({ cwd = resolveDesktopBuildCwd() } = {}) {
  await validateMiseRuntimeAssets({
    desktopRoot: cwd,
    target: resolveMiseTarget(),
  });
  const plan = await createDesktopProductionBuildPlan({ cwd });
  await cleanDesktopProductionOutput({ cwd });
  for (const step of plan) {
    if (step.parallel) {
      // 之前串行跑 tsup 和 vite，但两者分别写 main/preload/host 与 renderer 目录。
      // 这里并行执行平台无关构建，缩短 CI 关键路径，同时保持各自 cwd/env 一致以兼容 macOS/Windows/Linux runner。
      await Promise.all(step.parallel.map((command) => runDesktopProductionBuildStep(command)));
      continue;
    }

    await runDesktopProductionBuildStep(step);
  }
}

const isEntrypoint = process.argv[1] === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  await runDesktopProductionBuild();
}
