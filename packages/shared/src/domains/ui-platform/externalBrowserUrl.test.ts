import assert from "node:assert/strict";
import test from "node:test";
import { isSystemBrowserUrl } from "./platform.js";
import {
  getCommunityUrlFromConfigs,
  getFeedbackUrlFromConfig,
} from "../runtime-environment/remoteAppConfig.js";

test("system browser accepts network links and leaves local files to explicit file operations", () => {
  for (const url of ["https://example.test/help", "http://localhost:5174"]) {
    assert.equal(isSystemBrowserUrl(url), true);
  }
  for (const url of [
    "file:///tmp/report.html",
    "about:blank",
    "/tmp/report.html",
    "mailto:help@example.test",
  ]) {
    assert.equal(isSystemBrowserUrl(url), false);
  }
});

test("remote help settings cannot send a file URL to the system handler", () => {
  assert.equal(getFeedbackUrlFromConfig({ feedback_url: "file:///tmp/help" }), undefined);
  const config = (value: string) => ({ community_urls: { "zh-CN": value } });
  assert.equal(
    getCommunityUrlFromConfigs(
      config("file:///tmp/help"),
      config("https://example.test/"),
      "zh-CN",
    ),
    "https://example.test/",
  );
});
