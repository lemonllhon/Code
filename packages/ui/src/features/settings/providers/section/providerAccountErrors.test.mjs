import assert from "node:assert/strict";
import test from "node:test";
import { getProviderAccountDependencyError } from "@/features/settings/providers/model/providerAccountErrors.ts";

test("Quick desktop dependencies are actionable and never inferred from provider prose", () => {
  assert.equal(
    getProviderAccountDependencyError("OAUTH_AWS_QUICK_DESKTOP_REQUIRED"),
    "awsQuickDesktopRequired",
  );
  assert.equal(
    getProviderAccountDependencyError("OAUTH_AWS_QUICK_KEYRING_REQUIRED"),
    "awsQuickKeyringRequired",
  );
  assert.equal(
    getProviderAccountDependencyError("AWS says OAUTH_AWS_QUICK_DESKTOP_REQUIRED"),
    null,
  );
});

test("agy preparation failures retain their actionable dependency categories", () => {
  for (const [code, key] of [
    ["OAUTH_AGY_DOWNLOAD_FAILED", "agyDownloadFailed"],
    ["OAUTH_AGY_CHECKSUM_FAILED", "agyChecksumFailed"],
    ["OAUTH_AGY_INSTALL_FAILED", "agyInstallFailed"],
    ["OAUTH_AGY_PLATFORM_UNSUPPORTED", "agyPlatformUnsupported"],
  ]) {
    assert.equal(getProviderAccountDependencyError(code), key);
    assert.equal(getProviderAccountDependencyError(new Error(code)), key);
    assert.equal(getProviderAccountDependencyError(key), key);
  }
});

test("dependency detection never interprets vendor response text or private download URLs", () => {
  for (const cause of [
    "Download failed: https://example.test/private?token=fixture",
    "Google rejected OAUTH_AGY_DOWNLOAD_FAILED",
    new Error("OAUTH_AGY_CHECKSUM_FAILED: private diagnostics"),
    { code: "OAUTH_AGY_INSTALL_FAILED", message: "vendor response" },
    null,
  ])
    assert.equal(getProviderAccountDependencyError(cause), null);
});
