import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

test(
  "real Electron pipes and V8 FatalError persist diagnostic evidence in the production file logger",
  {
    timeout: 60_000,
  },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "host-diagnostics-e2e-"));
    const logDirectory = join(directory, "logs");
    await mkdir(join(directory, "profile"));
    let electronApp;
    let processOutput = "";
    let completed = false;
    t.after(async () => {
      await electronApp?.close();
      if (!completed) {
        t.diagnostic(processOutput.slice(-4000));
        const files = await readdir(logDirectory).catch(() => []);
        for (const name of files.filter((name) => name.endsWith(".log")))
          t.diagnostic((await readFile(join(logDirectory, name), "utf8")).slice(-4000));
      }
      await cleanupFixtureDirectory(directory);
    });
    await writeFile(
      join(directory, "host.cjs"),
      `
    process.parentPort.on('message', ({data}) => {
      if (data === 'stderr') {
        const bytes = Buffer.from('原生诊断 native assertion\\n  native frame\\nunterminated tail');
        process.stderr.write(bytes.subarray(0,1));
        setImmediate(() => process.stderr.write(bytes.subarray(1)));
      } else if (data === 'exit-stderr') {
        process.exit(5);
      } else if (data === 'fatal') {
        process.stderr.write('before actual V8 fatal\\n', () => {
          // Electron 自带的 V8 FatalError 测试入口；不依赖 heap flag 或大内存分配。
          process._linkedBinding('electron_common_v8_util').triggerFatalErrorForTesting();
        });
      }
    });
    process.parentPort.postMessage({level:'info',source:'host',message:'structured ready'});
  `,
    );
    const source = (path) => JSON.stringify(resolve(desktopRoot, path).replaceAll("\\", "/"));
    await build({
      stdin: {
        contents: `
        import {app,BrowserWindow,utilityProcess} from 'electron';
        import {join} from 'node:path';
        import {bindHostProcessDiagnostics} from ${source("src/main/telemetry/hostProcessDiagnostics.ts")};
        import {logger} from ${source("src/main/telemetry/logger.ts")};
        const fail = error => {process.stderr.write(String(error?.stack||error));app.exit(1)};
        process.on('uncaughtException',fail);process.on('unhandledRejection',fail);
        app.setPath('userData', ${JSON.stringify(join(directory, "profile"))});
        app.disableHardwareAcceleration();
        let keepAlive;
        globalThis.diagnosticFixture = {run: async mode => {
          await app.whenReady();
          keepAlive ??= new BrowserWindow({show:false});
          const child = utilityProcess.fork(${JSON.stringify(join(directory, "host.cjs"))}, [], {
            serviceName:'Isolated Host diagnostic fixture',stdio:'pipe',
            env:{...process.env,LCODE_DIAGNOSTIC_FIXTURE_SECRET:'fixture-env-must-stay-private'}
          });
          const relay = bindHostProcessDiagnostics(child, 'fixture-'+mode, 'host-'+mode, logger);
          let output = '', acknowledged = false;
          child.stderr.on('data', chunk => {
            output += chunk.toString('utf8');
            if (mode==='stderr' && !acknowledged && output.includes('unterminated tail')) {
              acknowledged = true;
              child.postMessage('exit-stderr');
            }
          });
          child.on('message', message => {
            logger.info('fixture structured message received',mode);
            relay.onStructuredLog(message);
            child.postMessage(mode);
          });
          const exit = new Promise(resolve => child.once('exit',code => {logger.info('fixture child exit',mode,code);resolve(code)}));
          const code = await exit;
          await logger.flush();
          return {code,electronVersion:process.versions.electron};
        }};
      `,
        resolveDir: desktopRoot,
      },
      outfile: join(directory, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      // 与正式桌面构建一致，原生模块由 Electron 从已安装的包中加载。
      external: ["electron", "koffi"],
      logLevel: "silent",
      plugins: [
        {
          name: "isolate-application-paths",
          setup(builder) {
            builder.onResolve({ filter: /^@lcode\/services\/desktop-main$/ }, () => ({
              path: "fixture-services",
              namespace: "fixture",
            }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              // 日志保留策略也需要配置根目录；测试里的清理范围必须是隔离 profile。
              contents: `export const getAppConfigDir=()=>${JSON.stringify(join(directory, "profile"))};export const maybeThrowInjectedFsFault=()=>{};`,
              loader: "js",
            }));
          },
        },
      ],
    });
    electronApp = await _electron.launch({
      executablePath: require("electron"),
      args: [join(directory, "main.cjs")],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        LCODE_ENV: "test",
        LCODE_E2E_RUNTIME_LOG_DIR: logDirectory,
      },
    });
    electronApp.process().stderr.on("data", (chunk) => {
      processOutput = (processOutput + chunk).slice(-8000);
    });
    electronApp.process().stdout.on("data", (chunk) => {
      processOutput = (processOutput + chunk).slice(-8000);
    });
    const stderrResult = await electronApp.evaluate(() =>
      globalThis.diagnosticFixture.run("stderr"),
    );
    assert.equal(stderrResult.code, 5);
    const fatalResult = await electronApp.evaluate(() => globalThis.diagnosticFixture.run("fatal"));
    assert.notEqual(fatalResult.code, 0);
    const files = (await readdir(logDirectory)).filter((name) => name.endsWith(".log"));
    const log = (
      await Promise.all(files.map((name) => readFile(join(logDirectory, name), "utf8")))
    ).join("\n");
    assert.match(log, /原生诊断 native assertion/u);
    assert.match(log, /  native frame/u);
    assert.match(log, /unterminated tail/u);
    assert.match(log, /before actual V8 fatal/u);
    const fatalLine = log.split("\n").find((line) => line.includes("[host-fatal-error]"));
    assert.ok(fatalLine, "V8 fatal must reach the existing daily log, independently of stderr");
    const diagnostic = JSON.parse(fatalLine.slice(fatalLine.indexOf("{")));
    assert.equal(diagnostic.type, "FatalError");
    assert.equal(diagnostic.hostId, "host-fatal");
    assert.ok(diagnostic.pid > 0);
    assert.equal(diagnostic.reportStatus, "parsed");
    assert.ok(diagnostic.location);
    assert.ok(diagnostic.header.nodejsVersion);
    assert.ok(diagnostic.nativeStack.length > 0);
    assert.ok(diagnostic.javascriptHeap.usedMemory > 0);
    assert.ok(!log.includes("fixture-env-must-stay-private"));
    t.diagnostic(
      `Electron ${fatalResult.electronVersion}; real Utility stderr and fatal report retained in isolated daily log`,
    );
    completed = true;
  },
);
