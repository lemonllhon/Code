import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_UPDATE_SERVICE_ORIGIN } from "@lcode/shared";
import { resolveForceUpdateDownloadUrl } from "./forceUpdateGuard.js";

test("强制升级手动下载入口统一指向官网跨平台下载页 code.lemon.vin/download", () => {
  assert.equal(resolveForceUpdateDownloadUrl("zh-CN"), `${LCODE_UPDATE_SERVICE_ORIGIN}/download`);
  assert.equal(resolveForceUpdateDownloadUrl("en-US"), `${LCODE_UPDATE_SERVICE_ORIGIN}/download`);
  assert.equal(
    resolveForceUpdateDownloadUrl("zh-CN", "https://mirror.example.invalid/"),
    "https://mirror.example.invalid/download",
  );
});
