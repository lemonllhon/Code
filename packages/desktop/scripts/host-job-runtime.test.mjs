import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { build } from "esbuild";
import { stageKoffiIntoBundledAgents } from "./koffi-package-assets.mjs";

const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const repo = resolve(import.meta.dirname, "../../..");

test(
  "packaged Host resolves its own unpacked koffi without the source workspace",
  {
    skip: process.platform !== "win32",
    timeout: 20_000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "lcode-host-job-asar-"));
    const app = join(root, "app");
    try {
      await stageKoffiIntoBundledAgents({
        koffiPackageRoot: join(repo, "packages/shared"),
        glmDir: app,
        targetPlatform: { os: process.platform, arch: process.arch },
      });
      await build({
        stdin: {
          contents: `import {prepareWindowsJobObject} from '@lcode/shared/node';
(async()=>{const job=await prepareWindowsJobObject();if(job.activeCount()!==0)throw new Error('unexpected members');job.close();console.log('host-job-native-ok');})().catch(e=>{console.error(e);process.exitCode=1;});`,
          resolveDir: join(repo, "packages/desktop"),
          loader: "ts",
        },
        outfile: join(app, "index.cjs"),
        bundle: true,
        platform: "node",
        format: "cjs",
        external: ["koffi"],
        logLevel: "silent",
      });
      const archive = join(root, "app.asar");
      const { createPackageWithOptions } = require("@electron/asar");
      await createPackageWithOptions(app, archive, {
        unpackDir: `node_modules/koffi/build/koffi/${process.platform}_${process.arch}`,
      });
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      delete env.NODE_PATH;
      const { stdout } = await exec(require("electron"), [join(archive, "index.cjs")], {
        cwd: root,
        env,
        windowsHide: true,
        timeout: 10_000,
      });
      assert.match(stdout, /host-job-native-ok/);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
