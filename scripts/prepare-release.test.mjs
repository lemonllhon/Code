// Copyright 2026 Lemon (zcode-full). SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  diffDirectorySnapshots,
  parsePrepareReleaseArgs,
  prepareRelease,
  snapshotDirectoryDigests,
} from "./prepare-release.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const controls = [
  "LICENSE",
  "NOTICE.md",
  ".gitignore",
  ".gitattributes",
  ".github/workflows/desktop-release.yml",
  "scripts/verify-release-inputs.mjs",
  "scripts/third-party-notices.mjs",
  "scripts/verify-release-version.mjs",
];

async function createReleaseFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "zcode-prepare-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(root, "global-config"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (args) =>
    new Promise((done, reject) => {
      execFile("git", args, { cwd: root, env }, (error, stdout, stderr) =>
        error ? reject(error) : done({ stderr, stdout }),
      );
    });
  const put = async (file, contents) => {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), contents);
  };

  await git(["init", "--quiet"]);
  await git(["config", "user.name", "Release Fixture"]);
  await git(["config", "user.email", "release@example.invalid"]);
  await git(["config", "core.autocrlf", "false"]);
  for (const file of controls) {
    await put(file, file === ".gitignore" ? "global-*\n" : "control\n");
  }
  const pkgContent = `${JSON.stringify({ name: "lcode", version: "1.0.0" }, null, 2)}\n`;
  await put("package.json", pkgContent);
  await put("specs/github-actions-desktop-release.md", "# Release Spec\n");
  await put("unrelated-dirty.txt", "baseline\n");
  const noticesBytes = Buffer.from("Preserved notices\n", "utf8");
  const reviewRequired = [{ id: "gap-1", reason: "Recorded gap" }];
  await put("THIRD-PARTY-NOTICES.md", noticesBytes);
  await put(
    "third-party/release-review-baseline.json",
    `${JSON.stringify({ reviewRequired, schemaVersion: 1 }, null, 2)}\n`,
  );
  await put(
    "third-party/inventory.json",
    `${JSON.stringify(
      {
        inputs: {
          "package.json": sha256(pkgContent),
        },
        noticesSha256: sha256(noticesBytes),
        reviewRequired,
        schemaVersion: 1,
      },
      null,
      2,
    )}\n`,
  );
  await git(["add", "."]);
  await git(["commit", "--quiet", "-m", "initial release fixture"]);
  return { git, put, root };
}

test("parsePrepareReleaseArgs validates semver and repository-scoped paths", () => {
  const parsed = parsePrepareReleaseArgs([
    "--version=6.2.0",
    "--stage",
    "--no-freshness",
    "--files=package.json,third-party/inventory.json",
  ]);
  assert.equal(parsed.version, "6.2.0");
  assert.equal(parsed.stage, true);
  assert.equal(parsed.freshness, false);
  assert.deepEqual(parsed.files, ["package.json", "third-party/inventory.json"]);

  assert.throws(() => parsePrepareReleaseArgs(["--version=v6.2.0"]), /Invalid semantic version/);
  assert.throws(() => parsePrepareReleaseArgs(["--files=../outside.json"]), /inside repository/);
});

test("prepareRelease bumps version, incrementally updates inventory, verifies staged index, and preserves unrelated dirty files", async (t) => {
  const f = await createReleaseFixture(t);
  await f.put("unrelated-dirty.txt", "dirty parallel session edit\n");

  const report = await prepareRelease({
    checkFormat: false,
    freshness: false,
    root: f.root,
    stage: true,
    version: "1.0.1",
  });

  assert.equal(report.ok, true);
  assert.equal(report.previousVersion, "1.0.0");
  assert.equal(report.version, "1.0.1");
  assert.equal(report.inventorySyncMode, "incremental-package-manifest");
  assert.equal(report.verifyIndex?.source, "index");
  assert.equal(report.verifyIndex?.inputCount, 1);

  const updatedPkg = JSON.parse(await readFile(join(f.root, "package.json"), "utf8"));
  assert.equal(updatedPkg.version, "1.0.1");

  // Unrelated dirty worktree file must remain unstaged!
  const status = (await f.git(["status", "--porcelain=v1"])).stdout;
  assert.match(status, /^ M unrelated-dirty\.txt$/mu);
  assert.match(status, /^M  package\.json$/mu);
  assert.match(status, /^M  third-party\/inventory\.json$/mu);
});

test("prepareRelease detects deterministic mobile-web dual builds and rejects leaked sourcemaps or drift", async (t) => {
  const f = await createReleaseFixture(t);
  let buildPass = 0;

  const okReport = await prepareRelease({
    buildMobileWebCommand: async () => {
      buildPass += 1;
      await f.put("cfworker-remote/public/index.html", "<html>v1.0.1</html>\n");
      await f.put("cfworker-remote/public/assets/app.js", "console.log('deterministic');\n");
    },
    checkFormat: false,
    freshness: false,
    mobileWeb: true,
    root: f.root,
  });
  assert.equal(buildPass, 2);
  assert.equal(okReport.mobileWeb?.deterministic, true);
  assert.equal(okReport.mobileWeb?.fileCount, 2);
  assert.equal(okReport.mobileWeb?.sourcemapCount, 0);

  // Leaked .map file must fail immediately
  await assert.rejects(
    prepareRelease({
      buildMobileWebCommand: async () => {
        await f.put("cfworker-remote/public/assets/app.js.map", "{}\n");
      },
      checkFormat: false,
      freshness: false,
      mobileWeb: true,
      root: f.root,
    }),
    /sourcemap/,
  );

  // Non-deterministic output between pass 1 and pass 2 must fail immediately
  let driftCounter = 0;
  const cleanPublic = join(f.root, "cfworker-remote/public");
  await rm(cleanPublic, { force: true, recursive: true });
  await assert.rejects(
    prepareRelease({
      buildMobileWebCommand: async () => {
        driftCounter += 1;
        await f.put("cfworker-remote/public/assets/app.js", `build-${driftCounter}\n`);
      },
      checkFormat: false,
      freshness: false,
      mobileWeb: true,
      root: f.root,
    }),
    /non-deterministic/,
  );

  const snapA = await snapshotDirectoryDigests(cleanPublic);
  const snapB = await snapshotDirectoryDigests(cleanPublic);
  assert.equal(diffDirectorySnapshots(snapA, snapB).identical, true);
});
