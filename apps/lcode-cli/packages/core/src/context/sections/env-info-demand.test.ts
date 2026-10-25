import assert from "node:assert/strict";
import test from "node:test";
import { buildEnvInfoSection, buildGitSystemContextSection } from "./env-info.js";
import type { EnvInfo } from "@lcode/contracts";

test("unprobed Git environment remains unknown, distinct from an explicitly absent repository", () => {
  const env: EnvInfo = {
    cwd: "/fixture",
    platform: "fixture",
    shell: "fixture",
    osVersion: "fixture",
    nodeVersion: "fixture",
  };
  assert.match(buildEnvInfoSection(env).content, /Is a git repository: unknown/);
  assert.equal(buildGitSystemContextSection(env), null);
  assert.match(
    buildEnvInfoSection({ ...env, isGitRepository: false }).content,
    /Is a git repository: no/,
  );
  assert.match(
    buildEnvInfoSection({ ...env, isGitRepository: true }).content,
    /Is a git repository: yes/,
  );
});
