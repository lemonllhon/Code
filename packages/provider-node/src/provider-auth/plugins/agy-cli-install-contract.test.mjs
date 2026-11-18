import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.ts";
import { workerFailure } from "./worker-error.mjs";
import { readAuthorizationDiagnostic } from "../authorization-diagnostics.ts";
import { managedAgyPath } from "./agy-cli-install.mjs";

test("agy managed path belongs to LCode on every platform and user installations stay first", async () => {
  const { ownAgyPath, agyCandidates } = await loadPatchedVendor("agy-cli/platform.mjs");
  for (const [platform, home, env, expected] of [
    [
      "win32",
      "C:\\fixture\\home",
      {
        LOCALAPPDATA: "C:\\fixture\\data",
        PATH: "C:\\fixture\\bin",
        AGY_PATH: "C:\\fixture\\own.exe",
      },
      "C:\\fixture\\data\\lcode-antigravity-cli\\agy.exe",
    ],
    [
      "darwin",
      "/fixture/home",
      { PATH: "/fixture/bin" },
      "/fixture/home/.local/share/lcode-antigravity-cli/agy",
    ],
    [
      "linux",
      "/fixture/home",
      { XDG_DATA_HOME: "/fixture/data", PATH: "/fixture/bin" },
      "/fixture/data/lcode-antigravity-cli/agy",
    ],
    [
      "linux",
      "/fixture/home",
      { XDG_DATA_HOME: "relative", PATH: "/fixture/bin" },
      "/fixture/home/.local/share/lcode-antigravity-cli/agy",
    ],
  ]) {
    assert.equal(ownAgyPath(env, home, platform), expected);
    assert.equal(managedAgyPath(env, home, platform), expected);
    const candidates = agyCandidates(env, home, platform);
    assert.equal(candidates.at(-1), expected);
    assert.equal(candidates[0], env.AGY_PATH ?? "/fixture/bin/agy");
    assert.ok(candidates.every((file) => !file.includes("magpie-agy-cli")));
  }
});

test("agy installation failure overrides its download HTTP diagnostic with a safe dependency fact", () => {
  for (const code of [
    "OAUTH_AGY_DOWNLOAD_FAILED",
    "OAUTH_AGY_CHECKSUM_FAILED",
    "OAUTH_AGY_INSTALL_FAILED",
    "OAUTH_AGY_PLATFORM_UNSUPPORTED",
  ]) {
    const error = Object.assign(new Error(code), { code });
    const expected = {
      phase: "preparing",
      code: "dependency",
      credentialsSaved: false,
      retryable: false,
    };
    assert.deepEqual(readAuthorizationDiagnostic(error, "exchange"), expected);
    assert.deepEqual(
      workerFailure(error, {
        authorization: true,
        authorizationDiagnostic: {
          phase: "waiting",
          code: "rejected",
          status: 503,
          credentialsSaved: false,
        },
      }).diagnostic,
      expected,
    );
  }
  const cancelled = new DOMException("cancelled", "AbortError");
  assert.equal(
    workerFailure(cancelled, {
      authorization: true,
      authorizationDiagnostic: { phase: "preparing", code: "network", credentialsSaved: false },
    }).diagnostic.code,
    "cancelled",
  );
});
