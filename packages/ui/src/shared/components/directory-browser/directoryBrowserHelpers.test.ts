import assert from "node:assert/strict";
import test from "node:test";
import {
  isWindowsDirectoryPath,
  resolveCreateDirectoryErrorKind,
  validateNewDirectoryName,
} from "./directoryBrowserHelpers.js";

test("validateNewDirectoryName validates POSIX and Windows targets by parent path", () => {
  assert.deepEqual(validateNewDirectoryName("  demo-app  ", "/root"), {
    ok: true,
    name: "demo-app",
  });
  assert.deepEqual(validateNewDirectoryName(".workspace", "/root"), {
    ok: true,
    name: ".workspace",
  });
  assert.deepEqual(validateNewDirectoryName("v1:2.", "/root"), {
    ok: true,
    name: "v1:2.",
  });

  assert.deepEqual(validateNewDirectoryName("   ", "/root"), { ok: false, reason: "empty" });
  for (const bad of [".", "..", "a/b", "a\\b", "bad\0name", "x".repeat(256)]) {
    assert.deepEqual(validateNewDirectoryName(bad, "/root"), { ok: false, reason: "invalid" });
  }

  assert.equal(isWindowsDirectoryPath("C:\\Users\\dev"), true);
  assert.equal(isWindowsDirectoryPath("\\\\server\\share\\projects"), true);
  assert.equal(isWindowsDirectoryPath("/root"), false);

  for (const winBad of ["a:b", "a*b", "dir.", "CON", "nul.txt"]) {
    assert.deepEqual(validateNewDirectoryName(winBad, "C:\\Users\\dev"), {
      ok: false,
      reason: "invalid",
    });
    assert.deepEqual(validateNewDirectoryName(winBad, "\\\\server\\share"), {
      ok: false,
      reason: "invalid",
    });
  }
});

test("resolveCreateDirectoryErrorKind maps RPC and filesystem error codes cleanly", () => {
  assert.equal(
    resolveCreateDirectoryErrorKind(new Error("Method not found: createDirectory")),
    "unsupported",
  );
  assert.equal(
    resolveCreateDirectoryErrorKind(Object.assign(new Error("exists"), { code: "EEXIST" })),
    "exists",
  );
  assert.equal(
    resolveCreateDirectoryErrorKind(Object.assign(new Error("denied"), { code: "EACCES" })),
    "permission",
  );
  assert.equal(
    resolveCreateDirectoryErrorKind(Object.assign(new Error("readonly"), { code: "EROFS" })),
    "permission",
  );
  assert.equal(
    resolveCreateDirectoryErrorKind(Object.assign(new Error("missing"), { code: "ENOENT" })),
    "parentMissing",
  );
  assert.equal(
    resolveCreateDirectoryErrorKind(Object.assign(new Error("invalid"), { code: "EINVAL" })),
    "invalidName",
  );
  assert.equal(resolveCreateDirectoryErrorKind(new Error("unexpected")), "generic");
});
